package library

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Match desktop MyPlayer's VIDEO_EXTENSIONS (src/electron/state-store.ts).
var supportedVideoExts = map[string]struct{}{
	".mp4": {}, ".m4v": {}, ".mkv": {}, ".mov": {}, ".avi": {},
	".webm": {}, ".flv": {}, ".f4v": {}, ".wmv": {}, ".asf": {},
	".mpg": {}, ".mpeg": {}, ".ts": {}, ".mts": {}, ".m2ts": {},
	".vob": {}, ".3gp": {}, ".3g2": {}, ".rm": {}, ".rmvb": {}, ".ogv": {},
}

// RefreshResult summarizes a read-only disk discovery pass across registered sources.
type RefreshResult struct {
	TotalVideos     int   `json:"totalVideos"`
	DBVideos        int   `json:"dbVideos"`
	DiskExtraVideos int   `json:"diskExtraVideos"`
	AddedSinceLast  int   `json:"addedSinceLast"`
	SourcesScanned  int   `json:"sourcesScanned"`
	ElapsedMs       int64 `json:"elapsedMs"`
}

type probeCacheEntry struct {
	Size       int64   `json:"size"`
	ModifiedMs float64 `json:"modifiedMs"`
	Duration   float64 `json:"duration"`
	Width      int     `json:"width"`
	Height     int     `json:"height"`
}

type coverInflight struct {
	done chan struct{}
	path string
	err  error
}

type sourceRecord struct {
	ID     string
	Name   string
	Path   string
	Status string
}

type discoveredDiskFile struct {
	source       sourceRecord
	fullPath     string
	pathKey      string
	name         string
	ext          string
	relativePath string
	folder       string
	size         int64
	modifiedMs   float64
	addedAt      string
}

func normalizePathKey(p string) string {
	cleaned := filepath.Clean(p)
	if runtime.GOOS == "windows" {
		return strings.ToLower(cleaned)
	}
	return cleaned
}

func overlayVideoID(pathKey string) string {
	sum := sha256.Sum256([]byte(pathKey))
	return "fs-" + hex.EncodeToString(sum[:8])
}

func isSupportedVideoExt(ext string) bool {
	_, ok := supportedVideoExts[strings.ToLower(ext)]
	return ok
}

// SetMediaTools configures optional ffmpeg/ffprobe binaries for live disk discovery metadata & covers.
func (r *Reader) SetMediaTools(ffmpegPath, ffprobePath string, logger *log.Logger) {
	r.overlayMu.Lock()
	r.ffmpegPath = strings.TrimSpace(ffmpegPath)
	r.ffprobePath = strings.TrimSpace(ffprobePath)
	if logger != nil {
		r.logger = logger
	}
	r.overlayMu.Unlock()
}

// RefreshDisk performs a strictly read-only scan of all registered SQLite source directories
// to discover newly added video files that the desktop app has not yet indexed into library.sqlite.
func (r *Reader) RefreshDisk(ctx context.Context) (RefreshResult, error) {
	r.refreshMu.Lock()
	defer r.refreshMu.Unlock()

	start := time.Now()
	sources, err := r.listSourceRecords(ctx)
	if err != nil {
		return RefreshResult{}, err
	}
	knownPaths, dbActiveCount, err := r.loadKnownDBPathKeys(ctx)
	if err != nil {
		return RefreshResult{}, err
	}

	probeCache := r.loadProbeCache()
	discovered := make([]discoveredDiskFile, 0, 32)
	seenThisScan := make(map[string]struct{}, 64)
	sourcesScanned := 0

	for _, src := range sources {
		if ctx.Err() != nil {
			return RefreshResult{}, ctx.Err()
		}
		if strings.TrimSpace(src.Path) == "" {
			continue
		}
		st, err := os.Stat(src.Path)
		if err != nil || !st.IsDir() {
			continue
		}
		sourcesScanned++

		_ = filepath.WalkDir(src.Path, func(p string, d fs.DirEntry, walkErr error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if walkErr != nil {
				return nil
			}
			// Skip symlinks/junctions to match desktop MyPlayer scope rules.
			if d.Type()&os.ModeSymlink != 0 {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.IsDir() {
				return nil
			}
			ext := strings.ToLower(filepath.Ext(d.Name()))
			if !isSupportedVideoExt(ext) {
				return nil
			}
			key := normalizePathKey(p)
			if _, inDB := knownPaths[key]; inDB {
				return nil
			}
			if _, dup := seenThisScan[key]; dup {
				return nil
			}
			info, err := d.Info()
			if err != nil || info.Size() <= 0 {
				return nil
			}
			seenThisScan[key] = struct{}{}

			rel, relErr := filepath.Rel(src.Path, p)
			if relErr != nil {
				rel = d.Name()
			}
			rel = filepath.ToSlash(rel)
			modTime := info.ModTime()
			discovered = append(discovered, discoveredDiskFile{
				source:       src,
				fullPath:     filepath.Clean(p),
				pathKey:      key,
				name:         info.Name(),
				ext:          ext,
				relativePath: rel,
				folder:       extractFolder(rel),
				size:         info.Size(),
				modifiedMs:   float64(modTime.UnixMilli()),
				addedAt:      modTime.UTC().Format(time.RFC3339Nano),
			})
			return nil
		})
	}

	r.overlayMu.RLock()
	ffprobePath := r.ffprobePath
	ffmpegPath := r.ffmpegPath
	logger := r.logger
	prevByID := make(map[string]struct{}, len(r.overlayByID))
	for id := range r.overlayByID {
		prevByID[id] = struct{}{}
	}
	r.overlayMu.RUnlock()

	hasFFprobe := isRegularFile(ffprobePath)
	hasFFmpeg := isRegularFile(ffmpegPath)

	// Probe uncached newly discovered files concurrently (max 4 workers).
	type probeJob struct {
		idx  int
		item discoveredDiskFile
	}
	jobs := make([]probeJob, 0)
	meta := make([]probeCacheEntry, len(discovered))
	cacheDirty := false

	for i, item := range discovered {
		if cached, ok := probeCache[item.pathKey]; ok &&
			cached.Size == item.size &&
			math.Abs(cached.ModifiedMs-item.modifiedMs) < 1.0 {
			meta[i] = cached
			continue
		}
		meta[i] = probeCacheEntry{
			Size:       item.size,
			ModifiedMs: item.modifiedMs,
		}
		if hasFFprobe {
			jobs = append(jobs, probeJob{idx: i, item: item})
		}
	}

	if len(jobs) > 0 {
		workers := 4
		if len(jobs) < workers {
			workers = len(jobs)
		}
		jobCh := make(chan probeJob, len(jobs))
		for _, j := range jobs {
			jobCh <- j
		}
		close(jobCh)

		var (
			wg      sync.WaitGroup
			cacheMu sync.Mutex
		)
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for j := range jobCh {
					if ctx.Err() != nil {
						return
					}
					dur, width, height, probeErr := probeVideoFile(ctx, ffprobePath, j.item.fullPath)
					entry := probeCacheEntry{
						Size:       j.item.size,
						ModifiedMs: j.item.modifiedMs,
						Duration:   dur,
						Width:      width,
						Height:     height,
					}
					meta[j.idx] = entry
					if probeErr == nil {
						cacheMu.Lock()
						probeCache[j.item.pathKey] = entry
						cacheDirty = true
						cacheMu.Unlock()
					}
				}
			}()
		}
		wg.Wait()
	}

	// Prune stale cache entries that are now in SQLite or deleted from disk.
	for k := range probeCache {
		if _, inDB := knownPaths[k]; inDB {
			delete(probeCache, k)
			cacheDirty = true
			continue
		}
		if _, stillOnDisk := seenThisScan[k]; !stillOnDisk {
			delete(probeCache, k)
			cacheDirty = true
		}
	}
	if cacheDirty {
		r.saveProbeCache(probeCache)
	}

	nextList := make([]VideoFile, 0, len(discovered))
	nextByID := make(map[string]VideoFile, len(discovered))
	addedSinceLast := 0

	for i, item := range discovered {
		id := overlayVideoID(item.pathKey)
		if _, existed := prevByID[id]; !existed {
			addedSinceLast++
		}
		m := meta[i]
		vf := VideoFile{
			Video: Video{
				ID:           id,
				Name:         item.name,
				Ext:          item.ext,
				Size:         item.size,
				ModifiedMs:   item.modifiedMs,
				AddedAt:      item.addedAt,
				Duration:     m.Duration,
				Width:        m.Width,
				Height:       m.Height,
				BitrateMbps:  calcBitrateMbps(item.size, m.Duration),
				SourceID:     item.source.ID,
				SourceName:   item.source.Name,
				RelativePath: item.relativePath,
				Folder:       item.folder,
				Revision:     1,
				Availability: "available",
				Favorite:     false,
				Candidate:    false,
				Tags:         []Tag{},
				HasCover:     hasFFmpeg,
				CoverVersion: fmt.Sprintf("fs-%x", item.size^int64(item.modifiedMs)),
			},
			LocalPath: item.fullPath,
		}
		nextList = append(nextList, vf)
		nextByID[id] = vf
	}

	r.overlayMu.Lock()
	r.overlayList = nextList
	r.overlayByID = nextByID
	r.overlayMu.Unlock()

	if hasFFmpeg && len(nextList) > 0 {
		go r.warmOverlayCovers(nextList)
	}

	res := RefreshResult{
		TotalVideos:     dbActiveCount + len(nextList),
		DBVideos:        dbActiveCount,
		DiskExtraVideos: len(nextList),
		AddedSinceLast:  addedSinceLast,
		SourcesScanned:  sourcesScanned,
		ElapsedMs:       time.Since(start).Milliseconds(),
	}
	if logger != nil {
		logger.Printf("[library] disk refresh complete: sources=%d db=%d diskExtra=%d added=%d elapsed=%dms",
			res.SourcesScanned, res.DBVideos, res.DiskExtraVideos, res.AddedSinceLast, res.ElapsedMs)
	}
	return res, nil
}

// activeOverlay returns live disk-discovered videos, filtering out any file that has since been indexed into SQLite.
func (r *Reader) activeOverlay(ctx context.Context) []VideoFile {
	r.overlayMu.RLock()
	if len(r.overlayList) == 0 {
		r.overlayMu.RUnlock()
		return nil
	}
	snapshot := make([]VideoFile, len(r.overlayList))
	copy(snapshot, r.overlayList)
	r.overlayMu.RUnlock()

	knownPaths, _, err := r.loadKnownDBPathKeys(ctx)
	if err != nil {
		return snapshot
	}
	out := make([]VideoFile, 0, len(snapshot))
	for _, vf := range snapshot {
		if _, inDB := knownPaths[normalizePathKey(vf.LocalPath)]; inDB {
			continue
		}
		out = append(out, vf)
	}
	return out
}

func (r *Reader) lookupOverlayByID(ctx context.Context, id string) (*VideoFile, bool) {
	r.overlayMu.RLock()
	vf, ok := r.overlayByID[id]
	r.overlayMu.RUnlock()
	if !ok {
		return nil, false
	}
	// If desktop app already indexed this file, still allow playback/cover seamlessly.
	vfCopy := vf
	return &vfCopy, true
}

func (r *Reader) listSourceRecords(ctx context.Context) ([]sourceRecord, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, name, path, status FROM sources ORDER BY name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []sourceRecord{}
	for rows.Next() {
		var s sourceRecord
		if err := rows.Scan(&s.ID, &s.Name, &s.Path, &s.Status); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r *Reader) loadKnownDBPathKeys(ctx context.Context) (map[string]struct{}, int, error) {
	known := make(map[string]struct{}, 512)
	activeCount := 0

	rows, err := r.db.QueryContext(ctx, `SELECT COALESCE(path_key, ''), COALESCE(path, ''), archived FROM videos`)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var pathKey, rawPath string
		var archived int
		if err := rows.Scan(&pathKey, &rawPath, &archived); err != nil {
			return nil, 0, err
		}
		if archived == 0 {
			activeCount++
		}
		if pathKey != "" {
			known[normalizePathKey(pathKey)] = struct{}{}
		}
		if rawPath != "" {
			known[normalizePathKey(rawPath)] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	// Respect desktop MyPlayer exclusions table if present in schema v5.
	exRows, exErr := r.db.QueryContext(ctx, `SELECT COALESCE(path_key, '') FROM exclusions`)
	if exErr == nil {
		defer exRows.Close()
		for exRows.Next() {
			var pk string
			if err := exRows.Scan(&pk); err == nil && pk != "" {
				known[normalizePathKey(pk)] = struct{}{}
			}
		}
	}
	return known, activeCount, nil
}

func (r *Reader) probeCachePath() string {
	return filepath.Join(r.dataDir, "mobile-scan-cache.json")
}

func (r *Reader) loadProbeCache() map[string]probeCacheEntry {
	out := map[string]probeCacheEntry{}
	raw, err := os.ReadFile(r.probeCachePath())
	if err != nil {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func (r *Reader) saveProbeCache(cache map[string]probeCacheEntry) {
	raw, err := json.Marshal(cache)
	if err != nil {
		return
	}
	target := r.probeCachePath()
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return
	}
	_ = os.Rename(tmp, target)
}

func probeVideoFile(ctx context.Context, ffprobePath, filePath string) (duration float64, width int, height int, err error) {
	probeCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	cmd := exec.CommandContext(probeCtx, ffprobePath,
		"-v", "error",
		"-protocol_whitelist", "file,pipe",
		"-show_format",
		"-show_streams",
		"-of", "json",
		filePath,
	)
	hideWindow(cmd)

	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if runErr := cmd.Run(); runErr != nil {
		return 0, 0, 0, runErr
	}

	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			CodecType    string            `json:"codec_type"`
			Width        int               `json:"width"`
			Height       int               `json:"height"`
			Duration     string            `json:"duration"`
			Tags         map[string]string `json:"tags"`
			SideDataList []struct {
				Rotation float64 `json:"rotation"`
			} `json:"side_data_list"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		return 0, 0, 0, err
	}

	if d, err := strconv.ParseFloat(strings.TrimSpace(parsed.Format.Duration), 64); err == nil && d > 0 {
		duration = d
	}
	for _, s := range parsed.Streams {
		if s.CodecType != "video" {
			continue
		}
		width = s.Width
		height = s.Height
		if duration <= 0 {
			if d, err := strconv.ParseFloat(strings.TrimSpace(s.Duration), 64); err == nil && d > 0 {
				duration = d
			}
		}
		rot := 0.0
		if rawRot, ok := s.Tags["rotate"]; ok {
			if v, err := strconv.ParseFloat(strings.TrimSpace(rawRot), 64); err == nil {
				rot = v
			}
		}
		if rot == 0 {
			for _, sd := range s.SideDataList {
				if sd.Rotation != 0 {
					rot = sd.Rotation
					break
				}
			}
		}
		if math.Abs(math.Mod(rot, 180)) > 45 {
			width, height = height, width
		}
		break
	}
	return duration, width, height, nil
}

func (r *Reader) warmOverlayCovers(list []VideoFile) {
	maxWarm := len(list)
	if maxWarm > 30 {
		maxWarm = 30
	}
	sem := make(chan struct{}, 2)
	for i := 0; i < maxWarm; i++ {
		vf := list[i]
		sem <- struct{}{}
		go func(v VideoFile) {
			defer func() { <-sem }()
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_, _, _ = r.ensureOverlayCover(ctx, v)
		}(vf)
	}
}

func (r *Reader) ensureOverlayCover(ctx context.Context, vf VideoFile) (string, string, error) {
	r.overlayMu.RLock()
	ffmpegPath := r.ffmpegPath
	r.overlayMu.RUnlock()

	if !isRegularFile(ffmpegPath) {
		return "", "", ErrNotFound
	}
	coverDir := filepath.Join(r.dataDir, "mobile-covers")
	_ = os.MkdirAll(coverDir, 0o755)
	outPath := filepath.Join(coverDir, vf.ID+".jpg")
	etag := fmt.Sprintf(`"%s"`, vf.CoverVersion)

	if info, err := os.Stat(outPath); err == nil && !info.IsDir() && info.Size() > 500 {
		return outPath, etag, nil
	}

	r.coverMu.Lock()
	if call, ok := r.coverPending[vf.ID]; ok {
		r.coverMu.Unlock()
		select {
		case <-call.done:
			return call.path, etag, call.err
		case <-ctx.Done():
			return "", "", ctx.Err()
		}
	}
	call := &coverInflight{done: make(chan struct{})}
	r.coverPending[vf.ID] = call
	r.coverMu.Unlock()

	genCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	err := extractOverlayCoverJPEG(genCtx, ffmpegPath, vf.LocalPath, vf.Duration, outPath)
	cancel()

	call.path = outPath
	call.err = err
	close(call.done)

	r.coverMu.Lock()
	delete(r.coverPending, vf.ID)
	r.coverMu.Unlock()

	if err != nil {
		return "", "", err
	}
	return outPath, etag, nil
}

func extractOverlayCoverJPEG(ctx context.Context, ffmpegPath, inputPath string, duration float64, outPath string) error {
	positions := []float64{}
	if duration > 1.0 {
		p1 := math.Min(duration*0.15, 60.0)
		p1 = math.Max(0, math.Min(p1, duration-0.15))
		positions = append(positions, p1)
	}
	positions = append(positions, 0)

	tmpPath := fmt.Sprintf("%s.%d.tmp.jpg", outPath, time.Now().UnixNano())
	defer os.Remove(tmpPath)

	vfFilter := "scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=960:540:(ow-iw)/2:(oh-ih)/2:black,format=yuvj420p"

	var lastErr error
	for _, pos := range positions {
		args := []string{"-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file,pipe"}
		if pos > 0.05 {
			args = append(args, "-ss", fmt.Sprintf("%.2f", pos))
		}
		args = append(args,
			"-i", inputPath,
			"-frames:v", "1",
			"-an",
			"-vf", vfFilter,
			"-strict", "unofficial",
			"-threads", "1",
			"-q:v", "3",
			tmpPath,
		)
		cmd := exec.CommandContext(ctx, ffmpegPath, args...)
		hideWindow(cmd)
		if err := cmd.Run(); err != nil {
			lastErr = err
			continue
		}
		if info, statErr := os.Stat(tmpPath); statErr == nil && info.Size() > 500 {
			if err := os.Rename(tmpPath, outPath); err != nil {
				return err
			}
			return nil
		}
	}
	if lastErr != nil {
		return lastErr
	}
	return errors.New("cover extraction produced empty image")
}

func filterOverlayVideos(overlay []VideoFile, f ListFilter) []Video {
	if len(overlay) == 0 || f.TagID != "" || f.Favorite || f.Candidate {
		return nil
	}
	normFolder := strings.Trim(strings.ReplaceAll(f.Folder, `\`, "/"), "/")
	normQuery := strings.ToLower(strings.TrimSpace(f.Query))

	out := make([]Video, 0, len(overlay))
	for _, vf := range overlay {
		v := vf.Video
		if f.SourceID != "" && v.SourceID != f.SourceID {
			continue
		}
		if normFolder != "" {
			rel := strings.ReplaceAll(v.RelativePath, `\`, "/")
			if !strings.HasPrefix(strings.ToLower(rel), strings.ToLower(normFolder)+"/") &&
				!strings.EqualFold(rel, normFolder) {
				continue
			}
		}
		if normQuery != "" && !strings.Contains(strings.ToLower(v.Name), normQuery) {
			continue
		}
		out = append(out, v)
	}
	return out
}

func sortVideosInPlace(items []Video, sortBy, order string) {
	asc := strings.EqualFold(order, "asc")
	key := strings.ToLower(sortBy)
	if key == "name" && order == "" {
		asc = true
	}

	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		var cmp int
		switch key {
		case "name":
			cmp = strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
			if cmp == 0 {
				// Secondary tie-breaker: added_at DESC
				return a.AddedAt > b.AddedAt
			}
		case "modified":
			switch {
			case a.ModifiedMs < b.ModifiedMs:
				cmp = -1
			case a.ModifiedMs > b.ModifiedMs:
				cmp = 1
			default:
				return strings.ToLower(a.Name) < strings.ToLower(b.Name)
			}
		case "duration":
			switch {
			case a.Duration < b.Duration:
				cmp = -1
			case a.Duration > b.Duration:
				cmp = 1
			default:
				return strings.ToLower(a.Name) < strings.ToLower(b.Name)
			}
		case "size":
			switch {
			case a.Size < b.Size:
				cmp = -1
			case a.Size > b.Size:
				cmp = 1
			default:
				return strings.ToLower(a.Name) < strings.ToLower(b.Name)
			}
		default: // added
			cmp = strings.Compare(a.AddedAt, b.AddedAt)
			if cmp == 0 {
				return strings.ToLower(a.Name) < strings.ToLower(b.Name)
			}
		}
		if asc {
			return cmp < 0
		}
		return cmp > 0
	})
}

func isRegularFile(p string) bool {
	if strings.TrimSpace(p) == "" {
		return false
	}
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}
