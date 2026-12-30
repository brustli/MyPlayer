package sprite

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	Cols           = 4
	Rows           = 3
	FrameCount     = Cols * Rows // 12 frames
	TileWidth      = 320
	TileHeight     = 180
	DefaultMaxSize = 256 * 1024 * 1024 // 256 MiB disk cache cap
)

var (
	ErrFFmpegMissing = errors.New("ffmpeg binary not found")
	safeIDRe         = regexp.MustCompile(`^[a-zA-Z0-9-]{1,100}$`)
)

type inflight struct {
	done chan struct{}
	path string
	err  error
}

// Generator builds and caches 4x3 (12-frame) JPEG scrub sprite sheets on disk without touching SQLite.
type Generator struct {
	ffmpegPath string
	cacheDir   string
	maxBytes   int64
	logger     *log.Logger

	mu      sync.Mutex
	pending map[string]*inflight
}

func NewGenerator(ffmpegPath, dataDir string, maxBytes int64, logger *log.Logger) *Generator {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxSize
	}
	if logger == nil {
		logger = log.Default()
	}
	cacheDir := filepath.Join(dataDir, "mobile-sprites")
	_ = os.MkdirAll(cacheDir, 0o755)
	return &Generator{
		ffmpegPath: ffmpegPath,
		cacheDir:   cacheDir,
		maxBytes:   maxBytes,
		logger:     logger,
		pending:    map[string]*inflight{},
	}
}

// GetOrGenerate returns the cached 4x3 JPEG sprite sheet path, generating it via fast seeks if missing.
func (g *Generator) GetOrGenerate(ctx context.Context, videoID string, revision int, inputPath string, duration float64) (string, string, error) {
	if !safeIDRe.MatchString(videoID) {
		return "", "", errors.New("invalid video id")
	}
	if revision < 1 {
		revision = 1
	}
	key := fmt.Sprintf("%s_r%d", videoID, revision)
	outPath := filepath.Join(g.cacheDir, key+".jpg")
	etag := fmt.Sprintf(`"sp-%s"`, key)

	if info, err := os.Stat(outPath); err == nil && !info.IsDir() && info.Size() > 0 {
		now := time.Now()
		_ = os.Chtimes(outPath, now, now)
		return outPath, etag, nil
	}

	if g.ffmpegPath == "" {
		return "", "", ErrFFmpegMissing
	}
	if info, err := os.Stat(g.ffmpegPath); err != nil || info.IsDir() {
		return "", "", ErrFFmpegMissing
	}

	// Deduplicate concurrent requests for the same video sprite.
	g.mu.Lock()
	if call, ok := g.pending[key]; ok {
		g.mu.Unlock()
		select {
		case <-call.done:
			return call.path, etag, call.err
		case <-ctx.Done():
			return "", "", ctx.Err()
		}
	}
	call := &inflight{done: make(chan struct{})}
	g.pending[key] = call
	g.mu.Unlock()

	genCtx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	err := g.buildSprite(genCtx, inputPath, duration, outPath)
	cancel()

	call.path = outPath
	call.err = err
	close(call.done)

	g.mu.Lock()
	delete(g.pending, key)
	g.mu.Unlock()

	if err != nil {
		return "", "", err
	}
	go g.evictIfNeeded()
	return outPath, etag, nil
}

func (g *Generator) buildSprite(ctx context.Context, inputPath string, duration float64, outPath string) error {
	if err := os.MkdirAll(g.cacheDir, 0o755); err != nil {
		return err
	}
	timestamps := sampleTimestamps(duration, FrameCount)
	frames := make([]image.Image, FrameCount)

	// Extract up to 4 frames concurrently via fast keyframe seeks.
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for i, ts := range timestamps {
		wg.Add(1)
		go func(idx int, sec float64) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			img, err := g.grabFrame(ctx, inputPath, sec)
			if err == nil && img != nil {
				frames[idx] = img
			}
		}(i, ts)
	}
	wg.Wait()

	// Ensure at least one valid frame (fallback to t=0 if all timed seeks missed sparse keyframes).
	var firstValid image.Image
	for _, f := range frames {
		if f != nil {
			firstValid = f
			break
		}
	}
	if firstValid == nil {
		img, err := g.grabFrame(ctx, inputPath, 0)
		if err != nil || img == nil {
			return fmt.Errorf("unable to extract any preview frame: %w", err)
		}
		firstValid = img
		frames[0] = img
	}

	// Fill any sparse-GOP missing slots with nearest previous (or first) valid frame.
	last := firstValid
	for i := range frames {
		if frames[i] != nil {
			last = frames[i]
		} else {
			frames[i] = last
		}
	}

	sheet := image.NewRGBA(image.Rect(0, 0, Cols*TileWidth, Rows*TileHeight))
	draw.Draw(sheet, sheet.Bounds(), &image.Uniform{C: color.Black}, image.Point{}, draw.Src)
	for i, f := range frames {
		col := i % Cols
		row := i / Cols
		dstRect := image.Rect(col*TileWidth, row*TileHeight, (col+1)*TileWidth, (row+1)*TileHeight)
		draw.Draw(sheet, dstRect, f, f.Bounds().Min, draw.Src)
	}

	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, sheet, &jpeg.Options{Quality: 80}); err != nil {
		return fmt.Errorf("encode sprite jpeg: %w", err)
	}

	tmpPath := outPath + ".tmp"
	if err := os.WriteFile(tmpPath, encoded.Bytes(), 0o644); err != nil {
		return fmt.Errorf("write temp sprite: %w", err)
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("commit sprite file: %w", err)
	}
	return nil
}

func (g *Generator) grabFrame(ctx context.Context, inputPath string, sec float64) (image.Image, error) {
	vf := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:black,format=yuvj420p",
		TileWidth, TileHeight, TileWidth, TileHeight)
	args := []string{"-hide_banner", "-loglevel", "error", "-nostdin"}
	if sec > 0 {
		args = append(args, "-ss", fmt.Sprintf("%.3f", sec))
	}
	args = append(args,
		"-i", inputPath,
		"-frames:v", "1",
		"-vf", vf,
		"-strict", "unofficial",
		"-f", "image2pipe",
		"-vcodec", "mjpeg",
		"-q:v", "6",
		"pipe:1",
	)
	cmd := exec.CommandContext(ctx, g.ffmpegPath, args...)
	hideWindow(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("%w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	if stdout.Len() == 0 {
		return nil, errors.New("empty frame output")
	}
	img, err := jpeg.Decode(bytes.NewReader(stdout.Bytes()))
	if err != nil {
		return nil, err
	}
	return img, nil
}

func sampleTimestamps(duration float64, count int) []float64 {
	if count <= 1 {
		return []float64{0}
	}
	if duration <= 1.0 {
		out := make([]float64, count)
		return out
	}
	end := duration - 0.5
	if end < 0.2 {
		end = duration * 0.8
	}
	start := duration * 0.03
	if start > 2.0 {
		start = 2.0
	}
	if start >= end {
		start = 0
	}
	out := make([]float64, count)
	step := (end - start) / float64(count-1)
	for i := 0; i < count; i++ {
		out[i] = start + step*float64(i)
	}
	return out
}

func (g *Generator) evictIfNeeded() {
	entries, err := os.ReadDir(g.cacheDir)
	if err != nil {
		return
	}
	type fileEntry struct {
		path    string
		size    int64
		modTime time.Time
	}
	var files []fileEntry
	var total int64
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".jpg") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		total += info.Size()
		files = append(files, fileEntry{
			path:    filepath.Join(g.cacheDir, e.Name()),
			size:    info.Size(),
			modTime: info.ModTime(),
		})
	}
	if total <= g.maxBytes {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		return files[i].modTime.Before(files[j].modTime)
	})
	for _, f := range files {
		if total <= g.maxBytes {
			break
		}
		if err := os.Remove(f.path); err == nil {
			total -= f.size
		}
	}
}
