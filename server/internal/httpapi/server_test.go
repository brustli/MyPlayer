package httpapi

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"myplayer-server/internal/config"
	"myplayer-server/internal/library"
	"myplayer-server/internal/sprite"
	"myplayer-server/internal/transcode"
)

func setupTestEnv(t *testing.T, withRealVideo bool) (*Server, *config.Config, *transcode.Manager, string) {
	t.Helper()
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, ".p0-data")
	mediaDir := filepath.Join(tmp, "media")
	_ = os.MkdirAll(filepath.Join(dataDir, "covers"), 0o755)
	_ = os.MkdirAll(filepath.Join(dataDir, "user-covers"), 0o755)
	_ = os.MkdirAll(filepath.Join(dataDir, "previews"), 0o755)
	_ = os.MkdirAll(mediaDir, 0o755)

	ffmpegPath := filepath.Clean(filepath.Join("..", "..", "..", ".tools", "ffmpeg", "bin", "ffmpeg.exe"))
	ffprobePath := filepath.Clean(filepath.Join("..", "..", "..", ".tools", "ffmpeg", "bin", "ffprobe.exe"))
	hasFFmpeg := false
	if info, err := os.Stat(ffmpegPath); err == nil && !info.IsDir() {
		hasFFmpeg = true
	}

	tsPath := filepath.Join(mediaDir, "sample.ts")
	mp4Path := filepath.Join(mediaDir, "movie.mp4")

	if withRealVideo && hasFFmpeg {
		cmd := exec.Command(ffmpegPath,
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate=25",
			"-f", "lavfi", "-i", "sine=frequency=440:duration=2",
			"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
			"-c:a", "aac", "-f", "mpegts", tsPath,
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("failed to generate test ts video: %v (%s)", err, string(out))
		}
	} else {
		if err := os.WriteFile(tsPath, bytes.Repeat([]byte("0123456789ABCDEF"), 128), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(mp4Path, bytes.Repeat([]byte("MP4TESTDATA!"), 64), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "covers", "v1.1.jpg"), []byte("AUTO_COVER_JPEG"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "user-covers", "custom1.jpg"), []byte("CUSTOM_COVER_JPEG"), 0o644); err != nil {
		t.Fatal(err)
	}

	tsInfo, _ := os.Stat(tsPath)
	mp4Info, _ := os.Stat(mp4Path)

	dbPath := filepath.Join(dataDir, "library.sqlite")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	schema := `
		PRAGMA journal_mode=WAL;
		CREATE TABLE sources(id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE, volume TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'online', scan_status TEXT NOT NULL DEFAULT 'idle', scanned INTEGER NOT NULL DEFAULT 0, last_scan TEXT, error TEXT);
		CREATE TABLE videos(id TEXT PRIMARY KEY, path TEXT NOT NULL, path_key TEXT UNIQUE, name TEXT NOT NULL, source_id TEXT, relative_path TEXT NOT NULL DEFAULT '', added_at TEXT NOT NULL, size INTEGER NOT NULL, modified_ms REAL NOT NULL, identity TEXT, fingerprint TEXT, revision INTEGER NOT NULL DEFAULT 1, availability TEXT NOT NULL DEFAULT 'available', seen_run TEXT, duration REAL NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0, media_status TEXT NOT NULL DEFAULT 'ready', media_error TEXT, archived INTEGER NOT NULL DEFAULT 0, archive_reason TEXT);
		CREATE TABLE assets(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, revision INTEGER NOT NULL, filename TEXT NOT NULL, sample_time REAL NOT NULL, parameters INTEGER NOT NULL DEFAULT 1, protected INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, last_used TEXT);
		CREATE TABLE preview_assets(id TEXT PRIMARY KEY, video_id TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL, requested_time REAL NOT NULL, sample_time REAL NOT NULL, duration REAL NOT NULL DEFAULT 0, filename TEXT NOT NULL UNIQUE, size INTEGER NOT NULL, parameters INTEGER NOT NULL DEFAULT 1, protected INTEGER NOT NULL DEFAULT 0, last_used TEXT NOT NULL, available INTEGER NOT NULL DEFAULT 1);
		CREATE TABLE cover_choices(video_id TEXT NOT NULL, revision INTEGER NOT NULL, asset_id TEXT NOT NULL, PRIMARY KEY(video_id, revision));
		CREATE TABLE tags(id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE);
		CREATE TABLE video_tags(video_id TEXT NOT NULL, tag_id TEXT NOT NULL, PRIMARY KEY(video_id, tag_id));
		CREATE TABLE video_organization(video_id TEXT PRIMARY KEY, favorite INTEGER NOT NULL DEFAULT 0, candidate INTEGER NOT NULL DEFAULT 0);
		PRAGMA user_version=5;
	`
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO sources(id,name,path,path_key,volume,status) VALUES('src1','ClipSource',?,?,'vol1','online')`, mediaDir, strings.ToLower(mediaDir))
	if err != nil {
		t.Fatal(err)
	}
	tsDur := 120.0
	if withRealVideo && hasFFmpeg {
		tsDur = 2.0
	}
	_, err = db.Exec(`INSERT INTO videos(id,path,path_key,name,source_id,relative_path,added_at,size,modified_ms,duration,width,height,archived) VALUES
		('v1',?,?,'sample.ts','src1','subA/sample.ts','2026-10-12T10:00:00Z',?,1700000000000,?,1280,720,0),
		('v2',?,?,'movie.mp4','src1','subB/movie.mp4','2026-10-12T11:00:00Z',?,1700000001000,600,1920,1080,0),
		('v3',?,?,'hidden.mp4','src1','hidden.mp4','2026-10-12T12:00:00Z',100,1700000002000,30,640,360,1)`,
		tsPath, strings.ToLower(tsPath), tsInfo.Size(), tsDur,
		mp4Path, strings.ToLower(mp4Path), mp4Info.Size(),
		mp4Path+"_archived", strings.ToLower(mp4Path+"_archived"),
	)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = db.Exec(`INSERT INTO assets(id,video_id,revision,filename,sample_time) VALUES('a1','v1',1,'v1.1.jpg',1.0)`)
	_, _ = db.Exec(`INSERT INTO preview_assets(id,video_id,revision,kind,requested_time,sample_time,filename,size,protected,last_used,available) VALUES('p1','v1',1,'still',5.0,5.0,'custom1.jpg',17,1,'2026-10-12T10:00:00Z',1)`)
	_, _ = db.Exec(`INSERT INTO cover_choices(video_id,revision,asset_id) VALUES('v1',1,'p1')`)
	_, _ = db.Exec(`INSERT INTO tags(id,name,name_key) VALUES('t1','FavoritesTag','favoritestag')`)
	_, _ = db.Exec(`INSERT INTO video_tags(video_id,tag_id) VALUES('v1','t1')`)
	_, _ = db.Exec(`INSERT INTO video_organization(video_id,favorite,candidate) VALUES('v1',1,0)`)
	_ = db.Close()

	cfg := &config.Config{
		Port:             9765,
		AuthToken:        "mp-TEST-TOKEN-12345",
		DataDir:          dataDir,
		FFmpegPath:       ffmpegPath,
		FFprobePath:      ffprobePath,
		MaxTranscodes:    2,
		TranscodeIdleSec: 30,
	}
	lib, err := library.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	lib.SetMediaTools(ffmpegPath, ffprobePath, log.New(io.Discard, "", 0))
	t.Cleanup(func() { _ = lib.Close() })

	var tc *transcode.Manager
	var sp *sprite.Generator
	if withRealVideo && hasFFmpeg {
		tc = transcode.NewManager(ffmpegPath, 2, 30*time.Second, false, log.New(io.Discard, "", 0))
		t.Cleanup(tc.Close)
		sp = sprite.NewGenerator(ffmpegPath, dataDir, sprite.DefaultMaxSize, log.New(io.Discard, "", 0))
	}
	srv := New(cfg, lib, tc, sp, log.New(io.Discard, "", 0))
	return srv, cfg, tc, ffmpegPath
}

func TestAPIAuthVideosCoverRangeAndDashboard(t *testing.T) {
	srv, cfg, _, _ := setupTestEnv(t, false)
	h := srv.Handler()

	// 1. Unauthorized request must fail with 401.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// 2. Authorized /api/health succeeds with 2 non-archived videos.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 health, got %d: %s", rec.Code, rec.Body.String())
	}
	var health map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &health)
	if int(health["videoCount"].(float64)) != 2 {
		t.Fatalf("expected videoCount=2 (excluding archived), got %v", health["videoCount"])
	}

	// 3. List videos with favorite=1 and verify no local filesystem path leaks.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos?favorite=1&tagId=t1", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 list videos, got %d", rec.Code)
	}
	bodyStr := rec.Body.String()
	if strings.Contains(bodyStr, "LocalPath") || strings.Contains(bodyStr, `:\`) {
		t.Fatalf("raw PC path leaked in /api/videos JSON: %s", bodyStr)
	}
	var listRes library.ListResult
	_ = json.Unmarshal(rec.Body.Bytes(), &listRes)
	if listRes.Total != 1 || len(listRes.Items) != 1 || listRes.Items[0].ID != "v1" {
		t.Fatalf("unexpected filtered video list: %+v", listRes)
	}

	// 4. Custom cover takes precedence over auto cover + ETag 304.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v1/cover", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != "CUSTOM_COVER_JPEG" {
		t.Fatalf("expected custom cover, got status=%d body=%q", rec.Code, rec.Body.String())
	}
	etag := rec.Header().Get("ETag")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v1/cover", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	req.Header.Set("If-None-Match", etag)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching ETag, got %d", rec.Code)
	}

	// 5. Direct Play HTTP 206 Byte Range for .ts with correct video/mp2t MIME.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v1/stream", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	req.Header.Set("Range", "bytes=0-15")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "video/mp2t" {
		t.Fatalf("expected video/mp2t, got %q", ct)
	}
	if rec.Body.String() != "0123456789ABCDEF" {
		t.Fatalf("unexpected byte range payload: %q", rec.Body.String())
	}

	// 6. Archived video v3 must return 404.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v3/stream", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for archived video, got %d", rec.Code)
	}

	// 7. Pairing dashboard allowed from 127.0.0.1, forbidden from remote LAN IP.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "127.0.0.1:50000"
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<svg") {
		t.Fatalf("expected 200 dashboard with QR svg on localhost, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "192.168.0.50:50000"
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 dashboard from non-loopback remote, got %d", rec.Code)
	}
}

func TestOnDemandHLSTranscodeAndCleanup(t *testing.T) {
	srv, cfg, tc, ffmpegPath := setupTestEnv(t, true)
	if tc == nil {
		t.Skipf("ffmpeg not present at %s", ffmpegPath)
	}
	h := srv.Handler()

	// Start 480p HLS session (uses RTX NVENC if available, else libx264).
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/videos/v1/hls", strings.NewReader(`{"profile":"480p","startSec":0}`))
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	req.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /hls failed: %d %s", rec.Code, rec.Body.String())
	}
	var info transcode.SessionInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	t.Logf("HLS session started: id=%s encoder=%s nvenc=%v", info.SessionID, info.Encoder, tc.NVENCEngineAvailable())

	// Fetch index.m3u8 (waits until first segment is ready).
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, info.PlaylistURL, nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "seg_00000.ts") {
		t.Fatalf("GET index.m3u8 failed: %d %s", rec.Code, rec.Body.String())
	}

	// Fetch first segment.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/hls/"+info.SessionID+"/seg_00000.ts", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.Len() < 1000 {
		t.Fatalf("GET seg_00000.ts failed: status=%d bytes=%d", rec.Code, rec.Body.Len())
	}

	// Invalid segment name must be rejected with 404.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/hls/"+info.SessionID+"/secret.ts", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on invalid segment name, got %d", rec.Code)
	}

	// Path traversal segment must never return 200 (ServeMux redirects or rejects).
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/hls/"+info.SessionID+"/../secret.ts", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code == http.StatusOK {
		t.Fatalf("expected traversal segment to be rejected, got 200")
	}

	// Delete session and verify active count returns to 0.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodDelete, "/api/hls/"+info.SessionID, nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || tc.ActiveCount() != 0 {
		t.Fatalf("DELETE hls session failed: status=%d active=%d", rec.Code, tc.ActiveCount())
	}

	// On-demand 4x3 (12-frame) JPEG scrub sprite sheet generation & ETag cache hit.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v1/sprite", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Sprite-Count") != "12" || rec.Body.Len() < 2000 {
		t.Fatalf("GET /sprite failed: status=%d count=%q bytes=%d body=%q", rec.Code, rec.Header().Get("X-Sprite-Count"), rec.Body.Len(), rec.Body.String())
	}
	etag := rec.Header().Get("ETag")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/v1/sprite", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	req.Header.Set("If-None-Match", etag)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 on cached sprite ETag, got %d", rec.Code)
	}
}

func TestLiveDiskRefreshDiscoveryCoverStreamAndDedup(t *testing.T) {
	srv, cfg, tc, ffmpegPath := setupTestEnv(t, true)
	if tc == nil {
		t.Skipf("ffmpeg not present at %s", ffmpegPath)
	}
	h := srv.Handler()

	// Find the registered source directory on disk via the test temp dir.
	mediaDir := filepath.Join(filepath.Dir(cfg.DataDir), "media")
	extraSub := filepath.Join(mediaDir, "newsub")
	if err := os.MkdirAll(extraSub, 0o755); err != nil {
		t.Fatal(err)
	}
	newTsPath := filepath.Join(extraSub, "fresh_clip.ts")
	cmd := exec.Command(ffmpegPath,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=1.5:size=320x180:rate=25",
		"-f", "lavfi", "-i", "sine=frequency=520:duration=1.5",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-c:a", "aac", "-f", "mpegts", newTsPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate fresh_clip.ts failed: %v (%s)", err, string(out))
	}

	// 1. POST /api/library/refresh must discover the 1 unindexed .ts file without writing SQLite.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/library/refresh", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/library/refresh failed: %d %s", rec.Code, rec.Body.String())
	}
	var refreshRes library.RefreshResult
	if err := json.Unmarshal(rec.Body.Bytes(), &refreshRes); err != nil {
		t.Fatal(err)
	}
	if refreshRes.DBVideos != 2 || refreshRes.DiskExtraVideos != 1 || refreshRes.TotalVideos != 3 || refreshRes.AddedSinceLast != 1 {
		t.Fatalf("unexpected refresh summary: %+v", refreshRes)
	}

	// 2. /api/videos returns 3 total items with fresh_clip.ts sorted first (newest addedAt) & probed duration > 0.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos?sort=added&limit=10", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/videos failed: %d", rec.Code)
	}
	var listRes library.ListResult
	_ = json.Unmarshal(rec.Body.Bytes(), &listRes)
	if listRes.Total != 3 || len(listRes.Items) != 3 {
		t.Fatalf("expected 3 videos after refresh, got total=%d len=%d", listRes.Total, len(listRes.Items))
	}
	fresh := listRes.Items[0]
	if !strings.HasPrefix(fresh.ID, "fs-") || fresh.Name != "fresh_clip.ts" || fresh.Folder != "newsub" || fresh.Duration < 1.0 || fresh.Width != 320 {
		t.Fatalf("unexpected discovered video metadata: %+v", fresh)
	}

	// 3. /api/sources reflects updated videoCount=3 and newsub folder.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/sources", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"videoCount":3`) || !strings.Contains(rec.Body.String(), `"newsub"`) {
		t.Fatalf("unexpected /api/sources after refresh: %d %s", rec.Code, rec.Body.String())
	}

	// 4. On-demand cover & HTTP 206 byte range stream work for the fs- discovered video!
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/"+fresh.ID+"/cover", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.Len() < 1000 {
		t.Fatalf("GET cover for overlay video failed: status=%d bytes=%d", rec.Code, rec.Body.Len())
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos/"+fresh.ID+"/stream", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	req.Header.Set("Range", "bytes=0-187")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.Len() != 188 {
		t.Fatalf("GET stream for overlay video failed: status=%d bytes=%d", rec.Code, rec.Body.Len())
	}

	// 5. Simulate desktop Electron app indexing fresh_clip.ts into SQLite -> live dedup drops fs- duplicate immediately!
	db, err := sql.Open("sqlite", filepath.Join(cfg.DataDir, "library.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(newTsPath)
	_, err = db.Exec(`INSERT INTO videos(id,path,path_key,name,source_id,relative_path,added_at,size,modified_ms,duration,width,height,archived)
		VALUES('v-indexed',?,?,'fresh_clip.ts','src1','newsub/fresh_clip.ts','2027-01-01T00:00:00Z',?,1799000000000,1.5,320,180,0)`,
		newTsPath, strings.ToLower(newTsPath), info.Size())
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/videos?limit=10", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.AuthToken)
	h.ServeHTTP(rec, req)
	var dedupRes library.ListResult
	_ = json.Unmarshal(rec.Body.Bytes(), &dedupRes)
	if dedupRes.Total != 3 {
		t.Fatalf("expected deduplicated total=3 after desktop indexing, got %d (%+v)", dedupRes.Total, dedupRes.Items)
	}
	for _, it := range dedupRes.Items {
		if strings.HasPrefix(it.ID, "fs-") {
			t.Fatalf("expected fs- overlay entry to be deduplicated once in SQLite, still saw %+v", it)
		}
	}
}
