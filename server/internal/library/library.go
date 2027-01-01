package library

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound     = errors.New("not found")
	ErrUnavailable  = errors.New("video file unavailable on disk")
	coverFileRe     = regexp.MustCompile(`^[a-zA-Z0-9-]{1,100}\.\d+\.jpg$`)
	previewFileRe   = regexp.MustCompile(`^[a-zA-Z0-9-]{1,100}\.(jpg|webm)$`)
)

// Reader provides 100% read-only access to MyPlayer's SQLite WAL database and cover caches,
// plus an optional read-only disk discovery overlay for newly added unindexed files.
type Reader struct {
	db      *sql.DB
	dataDir string

	refreshMu   sync.Mutex
	overlayMu   sync.RWMutex
	ffmpegPath  string
	ffprobePath string
	logger      *log.Logger
	overlayList []VideoFile
	overlayByID map[string]VideoFile

	coverMu      sync.Mutex
	coverPending map[string]*coverInflight
}

type Tag struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count,omitempty"`
}

type Source struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Status     string   `json:"status"`
	VideoCount int      `json:"videoCount"`
	Folders    []string `json:"folders"`
}

type Video struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Ext          string  `json:"ext"`
	Size         int64   `json:"size"`
	ModifiedMs   float64 `json:"modifiedMs"`
	AddedAt      string  `json:"addedAt"`
	Duration     float64 `json:"duration"`
	Width        int     `json:"width"`
	Height       int     `json:"height"`
	BitrateMbps  float64 `json:"bitrateMbps"`
	SourceID     string  `json:"sourceId,omitempty"`
	SourceName   string  `json:"sourceName,omitempty"`
	RelativePath string  `json:"relativePath,omitempty"`
	Folder       string  `json:"folder,omitempty"`
	Revision     int     `json:"revision"`
	Availability string  `json:"availability"`
	Favorite     bool    `json:"favorite"`
	Candidate    bool    `json:"candidate"`
	Tags         []Tag   `json:"tags"`
	HasCover     bool    `json:"hasCover"`
	CoverVersion string  `json:"coverVersion,omitempty"`
}

// VideoFile is internal-only and includes the resolved PC filesystem path (never serialized to JSON).
type VideoFile struct {
	Video
	LocalPath string
}

type PreviewStill struct {
	ID   string  `json:"id"`
	Time float64 `json:"time"`
}

type ListFilter struct {
	SourceID  string
	Folder    string
	TagID     string
	Favorite  bool
	Candidate bool
	Query     string
	Sort      string // added, name, modified, duration, size
	Order     string // asc, desc
	Offset    int
	Limit     int
}

type ListResult struct {
	Total  int     `json:"total"`
	Offset int     `json:"offset"`
	Limit  int     `json:"limit"`
	Items  []Video `json:"items"`
}

type Summary struct {
	VideoCount  int `json:"videoCount"`
	SourceCount int `json:"sourceCount"`
	TagCount    int `json:"tagCount"`
}

// Open opens MyPlayer's library.sqlite strictly read-only with WAL busy timeout.
func Open(dataDir string) (*Reader, error) {
	dbPath := filepath.Join(dataDir, "library.sqlite")
	if _, err := os.Stat(dbPath); err != nil {
		return nil, fmt.Errorf("library database not found at %s: %w", dbPath, err)
	}
	dsn := fmt.Sprintf("file:%s?mode=ro&_pragma=busy_timeout(5000)&_pragma=query_only(1)", url.PathEscape(filepath.ToSlash(dbPath)))
	// Restore path separators for Windows drive paths in SQLite URI syntax.
	dsn = strings.ReplaceAll(dsn, "%2F", "/")
	dsn = strings.ReplaceAll(dsn, "%3A", ":")

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// Limit concurrent connections to keep read footprint light and friendly to WAL checkpoints.
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)

	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("verify sqlite schema: %w", err)
	}
	if version < 1 {
		_ = db.Close()
		return nil, fmt.Errorf("unexpected library.sqlite user_version=%d", version)
	}
	return &Reader{
		db:           db,
		dataDir:      dataDir,
		overlayByID:  map[string]VideoFile{},
		coverPending: map[string]*coverInflight{},
	}, nil
}

func (r *Reader) Close() error {
	if r == nil || r.db == nil {
		return nil
	}
	return r.db.Close()
}

func (r *Reader) Summary(ctx context.Context) (Summary, error) {
	var s Summary
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM videos WHERE archived=0`).Scan(&s.VideoCount); err != nil {
		return s, err
	}
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM sources`).Scan(&s.SourceCount); err != nil {
		return s, err
	}
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM tags`).Scan(&s.TagCount); err != nil {
		return s, err
	}
	s.VideoCount += len(r.activeOverlay(ctx))
	return s, nil
}

func (r *Reader) Sources(ctx context.Context) ([]Source, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT s.id, s.name, s.status,
		       (SELECT count(*) FROM videos v WHERE v.source_id = s.id AND v.archived = 0) AS video_count
		FROM sources s
		ORDER BY s.name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var sources []Source
	sourceIdx := map[string]int{}
	for rows.Next() {
		var src Source
		if err := rows.Scan(&src.ID, &src.Name, &src.Status, &src.VideoCount); err != nil {
			return nil, err
		}
		src.Folders = []string{}
		sourceIdx[src.ID] = len(sources)
		sources = append(sources, src)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Collect unique subfolders per source from videos.relative_path.
	fRows, err := r.db.QueryContext(ctx, `
		SELECT DISTINCT source_id, relative_path
		FROM videos
		WHERE archived = 0 AND source_id IS NOT NULL AND relative_path <> ''`)
	if err != nil {
		return sources, nil
	}
	defer fRows.Close()

	folderSets := map[string]map[string]struct{}{}
	for fRows.Next() {
		var sid, rel string
		if err := fRows.Scan(&sid, &rel); err != nil {
			continue
		}
		folder := extractFolder(rel)
		if folder == "" {
			continue
		}
		if folderSets[sid] == nil {
			folderSets[sid] = map[string]struct{}{}
		}
		folderSets[sid][folder] = struct{}{}
	}
	for sid, set := range folderSets {
		idx, ok := sourceIdx[sid]
		if !ok {
			continue
		}
		list := make([]string, 0, len(set))
		for f := range set {
			list = append(list, f)
		}
		sort.Strings(list)
		sources[idx].Folders = list
	}

	// Merge live disk-discovered overlay video counts & folders into their registered sources.
	for _, vf := range r.activeOverlay(ctx) {
		idx, ok := sourceIdx[vf.SourceID]
		if !ok {
			continue
		}
		sources[idx].VideoCount++
		if vf.Folder != "" {
			if folderSets[vf.SourceID] == nil {
				folderSets[vf.SourceID] = map[string]struct{}{}
			}
			if _, exists := folderSets[vf.SourceID][vf.Folder]; !exists {
				folderSets[vf.SourceID][vf.Folder] = struct{}{}
				sources[idx].Folders = append(sources[idx].Folders, vf.Folder)
				sort.Strings(sources[idx].Folders)
			}
		}
	}

	if sources == nil {
		sources = []Source{}
	}
	return sources, nil
}

func (r *Reader) Tags(ctx context.Context) ([]Tag, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT t.id, t.name,
		       (SELECT count(*) FROM video_tags vt JOIN videos v ON v.id = vt.video_id WHERE vt.tag_id = t.id AND v.archived = 0) AS n
		FROM tags t
		ORDER BY t.name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tags := []Tag{}
	for rows.Next() {
		var t Tag
		if err := rows.Scan(&t.ID, &t.Name, &t.Count); err != nil {
			return nil, err
		}
		tags = append(tags, t)
	}
	return tags, rows.Err()
}

func (r *Reader) ListVideos(ctx context.Context, f ListFilter) (ListResult, error) {
	if f.Limit <= 0 {
		f.Limit = 60
	}
	if f.Limit > 500 {
		f.Limit = 500
	}
	if f.Offset < 0 {
		f.Offset = 0
	}

	where := []string{"v.archived = 0"}
	args := []any{}

	if f.SourceID != "" {
		where = append(where, "v.source_id = ?")
		args = append(args, f.SourceID)
	}
	if f.Folder != "" {
		normFolder := strings.Trim(strings.ReplaceAll(f.Folder, `\`, "/"), "/")
		where = append(where, "(replace(v.relative_path, '\\', '/') LIKE ? OR replace(v.relative_path, '\\', '/') LIKE ?)")
		args = append(args, normFolder+"/%", normFolder)
	}
	if f.TagID != "" {
		where = append(where, "EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id AND vt.tag_id = ?)")
		args = append(args, f.TagID)
	}
	if f.Favorite {
		where = append(where, "COALESCE(o.favorite, 0) = 1")
	}
	if f.Candidate {
		where = append(where, "COALESCE(o.candidate, 0) = 1")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		where = append(where, "lower(v.name) LIKE ?")
		args = append(args, "%"+strings.ToLower(q)+"%")
	}

	whereClause := "WHERE " + strings.Join(where, " AND ")
	matchingOverlay := filterOverlayVideos(r.activeOverlay(ctx), f)

	var total int
	countSQL := `SELECT count(*) FROM videos v LEFT JOIN video_organization o ON o.video_id = v.id ` + whereClause
	if err := r.db.QueryRowContext(ctx, countSQL, args...).Scan(&total); err != nil {
		return ListResult{}, err
	}

	orderDir := "DESC"
	if strings.EqualFold(f.Order, "asc") {
		orderDir = "ASC"
	}
	var orderBy string
	switch strings.ToLower(f.Sort) {
	case "name":
		if f.Order == "" {
			orderDir = "ASC"
		}
		orderBy = fmt.Sprintf("v.name COLLATE NOCASE %s, v.added_at DESC", orderDir)
	case "modified":
		orderBy = fmt.Sprintf("v.modified_ms %s, v.name COLLATE NOCASE ASC", orderDir)
	case "duration":
		orderBy = fmt.Sprintf("v.duration %s, v.name COLLATE NOCASE ASC", orderDir)
	case "size":
		orderBy = fmt.Sprintf("v.size %s, v.name COLLATE NOCASE ASC", orderDir)
	default:
		orderBy = fmt.Sprintf("v.added_at %s, v.name COLLATE NOCASE ASC", orderDir)
	}

	querySQL := `
		SELECT v.id, v.name, v.size, v.modified_ms, v.added_at, v.duration, v.width, v.height,
		       COALESCE(v.source_id, ''), COALESCE(s.name, ''), COALESCE(v.relative_path, ''),
		       v.revision, v.availability, COALESCE(s.status, ''),
		       COALESCE(o.favorite, 0), COALESCE(o.candidate, 0),
		       COALESCE(a.filename, ''), COALESCE(u.id, '')
		FROM videos v
		LEFT JOIN sources s ON s.id = v.source_id
		LEFT JOIN video_organization o ON o.video_id = v.id
		LEFT JOIN assets a ON a.video_id = v.id AND a.revision = v.revision
		LEFT JOIN cover_choices c ON c.video_id = v.id AND c.revision = v.revision
		LEFT JOIN preview_assets u ON u.id = c.asset_id AND u.available = 1
		` + whereClause + `
		ORDER BY ` + orderBy

	var queryArgs []any
	if len(matchingOverlay) == 0 {
		querySQL += ` LIMIT ? OFFSET ?`
		queryArgs = append(append([]any{}, args...), f.Limit, f.Offset)
	} else {
		queryArgs = append([]any{}, args...)
	}

	rows, err := r.db.QueryContext(ctx, querySQL, queryArgs...)
	if err != nil {
		return ListResult{}, err
	}
	defer rows.Close()

	items := []Video{}
	videoIDs := []string{}
	for rows.Next() {
		var (
			v                       Video
			sourceStatus            string
			favInt, candInt         int
			coverFile, chosenCover  string
		)
		if err := rows.Scan(
			&v.ID, &v.Name, &v.Size, &v.ModifiedMs, &v.AddedAt, &v.Duration, &v.Width, &v.Height,
			&v.SourceID, &v.SourceName, &v.RelativePath,
			&v.Revision, &v.Availability, &sourceStatus,
			&favInt, &candInt,
			&coverFile, &chosenCover,
		); err != nil {
			return ListResult{}, err
		}
		v.Ext = strings.ToLower(filepath.Ext(v.Name))
		v.Folder = extractFolder(v.RelativePath)
		v.Availability = effectiveAvailability(v.Availability, sourceStatus)
		v.Favorite = favInt != 0
		v.Candidate = candInt != 0
		v.BitrateMbps = calcBitrateMbps(v.Size, v.Duration)
		v.Tags = []Tag{}
		if chosenCover != "" {
			v.HasCover = true
			v.CoverVersion = "u-" + chosenCover
		} else if coverFile != "" {
			v.HasCover = true
			v.CoverVersion = fmt.Sprintf("r-%d", v.Revision)
		}
		items = append(items, v)
		videoIDs = append(videoIDs, v.ID)
	}
	if err := rows.Err(); err != nil {
		return ListResult{}, err
	}

	if len(matchingOverlay) > 0 {
		items = append(items, matchingOverlay...)
		sortVideosInPlace(items, f.Sort, f.Order)
		total = len(items)
		if f.Offset >= total {
			items = []Video{}
		} else {
			end := f.Offset + f.Limit
			if end > total {
				end = total
			}
			items = items[f.Offset:end]
		}
		videoIDs = videoIDs[:0]
		for _, it := range items {
			if !strings.HasPrefix(it.ID, "fs-") {
				videoIDs = append(videoIDs, it.ID)
			}
		}
	}

	if len(videoIDs) > 0 {
		tagMap, err := r.loadTagsForVideos(ctx, videoIDs)
		if err == nil {
			for i := range items {
				if ts, ok := tagMap[items[i].ID]; ok {
					items[i].Tags = ts
				}
			}
		}
	}

	return ListResult{
		Total:  total,
		Offset: f.Offset,
		Limit:  f.Limit,
		Items:  items,
	}, nil
}

func (r *Reader) GetVideoFile(ctx context.Context, id string) (*VideoFile, error) {
	if strings.TrimSpace(id) == "" || len(id) > 100 {
		return nil, ErrNotFound
	}
	if strings.HasPrefix(id, "fs-") {
		if vf, ok := r.lookupOverlayByID(ctx, id); ok {
			return vf, nil
		}
		return nil, ErrNotFound
	}
	var (
		vf                     VideoFile
		sourceStatus           string
		favInt, candInt        int
		coverFile, chosenCover string
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT v.id, v.path, v.name, v.size, v.modified_ms, v.added_at, v.duration, v.width, v.height,
		       COALESCE(v.source_id, ''), COALESCE(s.name, ''), COALESCE(v.relative_path, ''),
		       v.revision, v.availability, COALESCE(s.status, ''),
		       COALESCE(o.favorite, 0), COALESCE(o.candidate, 0),
		       COALESCE(a.filename, ''), COALESCE(u.id, '')
		FROM videos v
		LEFT JOIN sources s ON s.id = v.source_id
		LEFT JOIN video_organization o ON o.video_id = v.id
		LEFT JOIN assets a ON a.video_id = v.id AND a.revision = v.revision
		LEFT JOIN cover_choices c ON c.video_id = v.id AND c.revision = v.revision
		LEFT JOIN preview_assets u ON u.id = c.asset_id AND u.available = 1
		WHERE v.id = ? AND v.archived = 0`, id).Scan(
		&vf.ID, &vf.LocalPath, &vf.Name, &vf.Size, &vf.ModifiedMs, &vf.AddedAt, &vf.Duration, &vf.Width, &vf.Height,
		&vf.SourceID, &vf.SourceName, &vf.RelativePath,
		&vf.Revision, &vf.Availability, &sourceStatus,
		&favInt, &candInt,
		&coverFile, &chosenCover,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	vf.Ext = strings.ToLower(filepath.Ext(vf.Name))
	vf.Folder = extractFolder(vf.RelativePath)
	vf.Availability = effectiveAvailability(vf.Availability, sourceStatus)
	vf.Favorite = favInt != 0
	vf.Candidate = candInt != 0
	vf.BitrateMbps = calcBitrateMbps(vf.Size, vf.Duration)
	vf.Tags = []Tag{}
	if chosenCover != "" {
		vf.HasCover = true
		vf.CoverVersion = "u-" + chosenCover
	} else if coverFile != "" {
		vf.HasCover = true
		vf.CoverVersion = fmt.Sprintf("r-%d", vf.Revision)
	}
	if tagMap, err := r.loadTagsForVideos(ctx, []string{vf.ID}); err == nil {
		if ts, ok := tagMap[vf.ID]; ok {
			vf.Tags = ts
		}
	}
	return &vf, nil
}

// ResolveCoverPath resolves the cover image path for videoID honoring custom cover_choices first.
func (r *Reader) ResolveCoverPath(ctx context.Context, videoID string) (string, string, error) {
	if strings.TrimSpace(videoID) == "" || len(videoID) > 100 {
		return "", "", ErrNotFound
	}
	if strings.HasPrefix(videoID, "fs-") {
		vf, ok := r.lookupOverlayByID(ctx, videoID)
		if !ok {
			return "", "", ErrNotFound
		}
		return r.ensureOverlayCover(ctx, *vf)
	}
	var (
		revision        int
		autoFile        string
		chosenID        string
		chosenFile      string
		chosenProtected int
	)
	err := r.db.QueryRowContext(ctx, `
		SELECT v.revision,
		       COALESCE(a.filename, ''),
		       COALESCE(u.id, ''),
		       COALESCE(u.filename, ''),
		       COALESCE(u.protected, 0)
		FROM videos v
		LEFT JOIN assets a ON a.video_id = v.id AND a.revision = v.revision
		LEFT JOIN cover_choices c ON c.video_id = v.id AND c.revision = v.revision
		LEFT JOIN preview_assets u ON u.id = c.asset_id AND u.available = 1
		WHERE v.id = ? AND v.archived = 0`, videoID).Scan(&revision, &autoFile, &chosenID, &chosenFile, &chosenProtected)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}

	if chosenFile != "" && previewFileRe.MatchString(chosenFile) {
		subDir := "previews"
		if chosenProtected != 0 {
			subDir = "user-covers"
		}
		p := filepath.Join(r.dataDir, subDir, chosenFile)
		if info, statErr := os.Stat(p); statErr == nil && !info.IsDir() {
			return p, fmt.Sprintf(`"u-%s"`, chosenID), nil
		}
	}

	if autoFile != "" && coverFileRe.MatchString(autoFile) {
		p := filepath.Join(r.dataDir, "covers", autoFile)
		if info, statErr := os.Stat(p); statErr == nil && !info.IsDir() {
			return p, fmt.Sprintf(`"r-%s-%d"`, videoID, revision), nil
		}
	}
	return "", "", ErrNotFound
}

// ListCachedStills returns already-generated preview stills for a video (read-only).
func (r *Reader) ListCachedStills(ctx context.Context, videoID string, revision int) ([]PreviewStill, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, sample_time
		FROM preview_assets
		WHERE video_id = ? AND revision = ? AND kind = 'still' AND available = 1
		ORDER BY sample_time ASC`, videoID, revision)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PreviewStill{}
	for rows.Next() {
		var s PreviewStill
		if err := rows.Scan(&s.ID, &s.Time); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// ResolvePreviewAsset resolves a cached preview still image path by asset ID.
func (r *Reader) ResolvePreviewAsset(ctx context.Context, assetID string) (string, error) {
	if strings.TrimSpace(assetID) == "" || len(assetID) > 100 {
		return "", ErrNotFound
	}
	var filename string
	var protected int
	err := r.db.QueryRowContext(ctx, `
		SELECT filename, protected FROM preview_assets
		WHERE id = ? AND kind = 'still' AND available = 1`, assetID).Scan(&filename, &protected)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if !previewFileRe.MatchString(filename) {
		return "", ErrNotFound
	}
	subDir := "previews"
	if protected != 0 {
		subDir = "user-covers"
	}
	p := filepath.Join(r.dataDir, subDir, filename)
	if info, err := os.Stat(p); err != nil || info.IsDir() {
		return "", ErrNotFound
	}
	return p, nil
}

func (r *Reader) loadTagsForVideos(ctx context.Context, ids []string) (map[string][]Tag, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	out := map[string][]Tag{}
	const batchSize = 400
	for start := 0; start < len(ids); start += batchSize {
		end := start + batchSize
		if end > len(ids) {
			end = len(ids)
		}
		chunk := ids[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		q := `SELECT vt.video_id, t.id, t.name
		      FROM video_tags vt
		      JOIN tags t ON t.id = vt.tag_id
		      WHERE vt.video_id IN (` + strings.Join(placeholders, ",") + `)
		      ORDER BY t.name COLLATE NOCASE`
		rows, err := r.db.QueryContext(ctx, q, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var vid string
			var t Tag
			if err := rows.Scan(&vid, &t.ID, &t.Name); err != nil {
				_ = rows.Close()
				return nil, err
			}
			out[vid] = append(out[vid], t)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
	return out, nil
}

func effectiveAvailability(avail, sourceStatus string) string {
	switch sourceStatus {
	case "offline":
		return "offline"
	case "error", "unverified":
		return "unverified"
	default:
		if avail == "" {
			return "available"
		}
		return avail
	}
}

func extractFolder(rel string) string {
	norm := strings.ReplaceAll(rel, `\`, "/")
	dir := filepath.ToSlash(filepath.Dir(norm))
	if dir == "." || dir == "/" {
		return ""
	}
	return strings.Trim(dir, "/")
}

func calcBitrateMbps(size int64, duration float64) float64 {
	if size <= 0 || duration <= 0.5 {
		return 0
	}
	mbps := (float64(size) * 8.0) / duration / 1_000_000.0
	return math.Round(mbps*100) / 100
}
