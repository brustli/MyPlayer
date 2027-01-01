package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"myplayer-server/internal/config"
	"myplayer-server/internal/library"
	"myplayer-server/internal/netutil"
	"myplayer-server/internal/qr"
	"myplayer-server/internal/sprite"
	"myplayer-server/internal/transcode"
)

const Version = "0.1.2-m1"

type Server struct {
	cfg       *config.Config
	lib       *library.Reader
	transcode *transcode.Manager
	sprites   *sprite.Generator
	logger    *log.Logger
	mux       *http.ServeMux
}

func New(cfg *config.Config, lib *library.Reader, tc *transcode.Manager, sp *sprite.Generator, logger *log.Logger) *Server {
	if logger == nil {
		logger = log.Default()
	}
	s := &Server{
		cfg:       cfg,
		lib:       lib,
		transcode: tc,
		sprites:   sp,
		logger:    logger,
		mux:       http.NewServeMux(),
	}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	// Localhost-only pairing dashboard (QR code + status).
	s.mux.HandleFunc("/", s.handleDashboard)

	// Authenticated REST & Media APIs.
	s.mux.HandleFunc("/api/health", s.requireAuth(s.handleHealth))
	s.mux.HandleFunc("/api/library/refresh", s.requireAuth(s.handleLibraryRefresh))
	s.mux.HandleFunc("/api/sources", s.requireAuth(s.handleSources))
	s.mux.HandleFunc("/api/tags", s.requireAuth(s.handleTags))
	s.mux.HandleFunc("/api/videos", s.requireAuth(s.handleVideos))
	s.mux.HandleFunc("/api/videos/", s.requireAuth(s.handleVideoSubroutes))
	s.mux.HandleFunc("/api/assets/", s.requireAuth(s.handleAsset))
	s.mux.HandleFunc("/api/hls/", s.requireAuth(s.handleHLS))
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if !s.authorized(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized: invalid or missing bearer token"})
			return
		}
		next(w, r)
	}
}

func (s *Server) authorized(r *http.Request) bool {
	expected := s.cfg.AuthToken
	if expected == "" {
		return true
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		got := strings.TrimSpace(auth[7:])
		if subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1 {
			return true
		}
	}
	// Fallback query parameter solely for debugging or players unable to inject headers.
	if qtok := strings.TrimSpace(r.URL.Query().Get("token")); qtok != "" {
		if subtle.ConstantTimeCompare([]byte(qtok), []byte(expected)) == 1 {
			return true
		}
	}
	return false
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	summary, err := s.lib.Summary(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	lan := netutil.DetectPhysicalLANAddresses(s.cfg.Port)
	ts := netutil.DetectTailscaleAddresses(s.cfg.Port)
	writeJSON(w, http.StatusOK, map[string]any{
		"version":            Version,
		"status":             "ok",
		"videoCount":         summary.VideoCount,
		"sourceCount":        summary.SourceCount,
		"tagCount":           summary.TagCount,
		"hwEncoder":          hwEncoderName(s.transcode),
		"nvencAvailable":     s.transcode != nil && s.transcode.NVENCEngineAvailable(),
		"activeTranscodes":   activeCount(s.transcode),
		"lanEndpoints":       lan,
		"tailscaleEndpoints": ts,
		"serverTime":         time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleLibraryRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	res, err := s.lib.RefreshDisk(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSources(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	sources, err := s.lib.Sources(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": sources})
}

func (s *Server) handleTags(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	tags, err := s.lib.Tags(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tags": tags})
}

func (s *Server) handleVideos(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	q := r.URL.Query()
	offset, _ := strconv.Atoi(q.Get("offset"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	filter := library.ListFilter{
		SourceID:  q.Get("sourceId"),
		Folder:    q.Get("folder"),
		TagID:     q.Get("tagId"),
		Favorite:  q.Get("favorite") == "1" || strings.EqualFold(q.Get("favorite"), "true"),
		Candidate: q.Get("candidate") == "1" || strings.EqualFold(q.Get("candidate"), "true"),
		Query:     q.Get("q"),
		Sort:      q.Get("sort"),
		Order:     q.Get("order"),
		Offset:    offset,
		Limit:     limit,
	}
	res, err := s.lib.ListVideos(r.Context(), filter)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleVideoSubroutes(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/videos/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not found"})
		return
	}
	videoID := parts[0]
	if len(parts) == 1 {
		s.handleVideoDetail(w, r, videoID)
		return
	}
	if len(parts) == 2 {
		switch parts[1] {
		case "cover":
			s.handleVideoCover(w, r, videoID)
			return
		case "sprite":
			s.handleVideoSprite(w, r, videoID)
			return
		case "stream":
			s.handleVideoStream(w, r, videoID)
			return
		case "hls":
			s.handleVideoStartHLS(w, r, videoID)
			return
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"error": "not found"})
}

func (s *Server) handleVideoDetail(w http.ResponseWriter, r *http.Request, videoID string) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	vf, err := s.lib.GetVideoFile(r.Context(), videoID)
	if errors.Is(err, library.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	stills, _ := s.lib.ListCachedStills(r.Context(), vf.ID, vf.Revision)
	fileAccessible := false
	if info, statErr := os.Stat(vf.LocalPath); statErr == nil && !info.IsDir() {
		fileAccessible = true
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"video":          vf.Video,
		"fileAccessible": fileAccessible,
		"streamUrl":      fmt.Sprintf("/api/videos/%s/stream", vf.ID),
		"profiles":       []string{"direct", "remux", "720p", "480p"},
		"nvencAvailable": s.transcode != nil && s.transcode.NVENCEngineAvailable(),
		"stills":         stills,
	})
}

func (s *Server) handleVideoCover(w http.ResponseWriter, r *http.Request, videoID string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	coverPath, etag, err := s.lib.ResolveCoverPath(r.Context(), videoID)
	if errors.Is(err, library.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to resolve cover", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	if etag != "" {
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	http.ServeFile(w, r, coverPath)
}

func (s *Server) handleVideoSprite(w http.ResponseWriter, r *http.Request, videoID string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if s.sprites == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "sprite generator unavailable"})
		return
	}
	vf, err := s.lib.GetVideoFile(r.Context(), videoID)
	if errors.Is(err, library.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if info, statErr := os.Stat(vf.LocalPath); statErr != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video file unavailable on PC disk"})
		return
	}

	spritePath, etag, err := s.sprites.GetOrGenerate(r.Context(), vf.ID, vf.Revision, vf.LocalPath, vf.Duration)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=604800")
	w.Header().Set("X-Sprite-Cols", strconv.Itoa(sprite.Cols))
	w.Header().Set("X-Sprite-Rows", strconv.Itoa(sprite.Rows))
	w.Header().Set("X-Sprite-Count", strconv.Itoa(sprite.FrameCount))
	if etag != "" {
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	http.ServeFile(w, r, spritePath)
}

func (s *Server) handleAsset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	assetID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/assets/"), "/")
	p, err := s.lib.ResolvePreviewAsset(r.Context(), assetID)
	if errors.Is(err, library.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to resolve asset", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeFile(w, r, p)
}

func (s *Server) handleVideoStream(w http.ResponseWriter, r *http.Request, videoID string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	vf, err := s.lib.GetVideoFile(r.Context(), videoID)
	if errors.Is(err, library.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	f, err := os.Open(vf.LocalPath)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video file unavailable on PC disk"})
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video file unavailable"})
		return
	}

	w.Header().Set("Content-Type", videoMIME(vf.Ext))
	w.Header().Set("Cache-Control", "no-store")
	// http.ServeContent natively handles RFC 7233 Byte Ranges (206 Partial Content), HEAD, and streaming cleanup.
	http.ServeContent(w, r, filepath.Base(vf.LocalPath), info.ModTime(), f)
}

func (s *Server) handleVideoStartHLS(w http.ResponseWriter, r *http.Request, videoID string) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if s.transcode == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "transcoder not configured"})
		return
	}
	var req struct {
		Profile  string  `json:"profile"`
		StartSec float64 `json:"startSec"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req)
	}
	if req.Profile == "" {
		req.Profile = "720p"
	}
	profile, ok := transcode.ParseProfile(req.Profile)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "unsupported profile (use remux, 720p, or 480p)"})
		return
	}
	vf, err := s.lib.GetVideoFile(r.Context(), videoID)
	if errors.Is(err, library.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if info, statErr := os.Stat(vf.LocalPath); statErr != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "video file unavailable on PC disk"})
		return
	}

	sessInfo, err := s.transcode.Start(vf.ID, vf.LocalPath, profile, req.StartSec, vf.Duration)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, sessInfo)
}

func (s *Server) handleHLS(w http.ResponseWriter, r *http.Request) {
	if s.transcode == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "transcoder unavailable"})
		return
	}
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/hls/"), "/")
	parts := strings.Split(rest, "/")
	if len(parts) == 0 || parts[0] == "" {
		http.NotFound(w, r)
		return
	}
	sessionID := parts[0]

	if r.Method == http.MethodDelete && len(parts) == 1 {
		stopped := s.transcode.Stop(sessionID)
		writeJSON(w, http.StatusOK, map[string]any{"stopped": stopped})
		return
	}

	if (r.Method != http.MethodGet && r.Method != http.MethodHead) || len(parts) != 2 {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "invalid hls request"})
		return
	}

	name := parts[1]
	if name == "index.m3u8" {
		p, err := s.transcode.WaitPlaylist(r.Context(), sessionID)
		if errors.Is(err, transcode.ErrSessionNotFound) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		http.ServeFile(w, r, p)
		return
	}

	p, err := s.transcode.SegmentPath(sessionID, name)
	if errors.Is(err, transcode.ErrSessionNotFound) || errors.Is(err, transcode.ErrInvalidSegment) || errors.Is(err, os.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "segment error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "video/mp2t")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	http.ServeFile(w, r, p)
}

func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	// Pairing dashboard displays the raw auth_token & QR code — restrict strictly to localhost on the PC.
	if !netutil.IsLoopbackRemote(r.RemoteAddr) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error": "pairing dashboard is only accessible locally on the PC (http://127.0.0.1)",
		})
		return
	}

	summary, _ := s.lib.Summary(r.Context())
	lan := netutil.DetectPhysicalLANAddresses(s.cfg.Port)
	ts := netutil.DetectTailscaleAddresses(s.cfg.Port)

	lanHostPort := ""
	lanURL := ""
	if len(lan) > 0 {
		lanHostPort = fmt.Sprintf("%s:%d", lan[0].IP, s.cfg.Port)
		lanURL = lan[0].URL
	}
	tsHostPort := ""
	tsURL := ""
	if len(ts) > 0 {
		tsHostPort = fmt.Sprintf("%s:%d", ts[0].IP, s.cfg.Port)
		tsURL = ts[0].URL
	}

	pairURI := netutil.BuildPairingURI(lanHostPort, tsHostPort, s.cfg.AuthToken)
	qrSVG, qrErr := qr.GenerateSVG(pairURI)
	if qrErr != nil {
		s.logger.Printf("[http] qr generation warning: %v", qrErr)
	}

	data := struct {
		Version          string
		Port             int
		LANURL           string
		TailscaleURL     string
		Token            string
		PairURI          string
		QRSVG            template.HTML
		VideoCount       int
		SourceCount      int
		HWEncoder        string
		ActiveTranscodes int
	}{
		Version:          Version,
		Port:             s.cfg.Port,
		LANURL:           lanURL,
		TailscaleURL:     tsURL,
		Token:            s.cfg.AuthToken,
		PairURI:          pairURI,
		QRSVG:            template.HTML(qrSVG),
		VideoCount:       summary.VideoCount,
		SourceCount:      summary.SourceCount,
		HWEncoder:        hwEncoderName(s.transcode),
		ActiveTranscodes: activeCount(s.transcode),
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = dashboardTmpl.Execute(w, data)
}

func activeCount(tc *transcode.Manager) int {
	if tc == nil {
		return 0
	}
	return tc.ActiveCount()
}

func hwEncoderName(tc *transcode.Manager) string {
	if tc == nil {
		return ""
	}
	return tc.HardwareEncoder()
}

func videoMIME(ext string) string {
	switch strings.ToLower(ext) {
	case ".ts", ".m2ts", ".mts":
		return "video/mp2t"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mkv":
		return "video/x-matroska"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	case ".avi":
		return "video/x-msvideo"
	case ".flv":
		return "video/x-flv"
	case ".wmv":
		return "video/x-ms-wmv"
	default:
		return "application/octet-stream"
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

var dashboardTmpl = template.Must(template.New("dashboard").Parse(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MyPlayer 移动端共享服务</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font-family:"Segoe UI","Microsoft YaHei",sans-serif; background:#0d1117; color:#e6edf3; display:flex; justify-content:center; padding:32px 16px; }
  .card { width:100%; max-width:760px; background:#161b22; border:1px solid #30363d; border-radius:16px; padding:28px; box-shadow:0 16px 40px rgba(0,0,0,.45); }
  .top { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:20px; }
  h1 { margin:0; font-size:22px; font-weight:600; }
  .badge { font-size:12px; padding:4px 10px; border-radius:999px; background:#1f2937; border:1px solid #374151; color:#93c5fd; }
  .badge.ok { background:rgba(16,185,129,.14); border-color:rgba(16,185,129,.4); color:#34d399; }
  .grid { display:grid; grid-template-columns:230px 1fr; gap:24px; align-items:start; }
  @media (max-width:640px) { .grid { grid-template-columns:1fr; } }
  .qr-box { background:#fff; padding:12px; border-radius:12px; text-align:center; }
  .qr-box svg { width:100%; height:auto; display:block; }
  .qr-hint { font-size:12px; color:#8b949e; text-align:center; margin-top:8px; }
  .row { margin-bottom:14px; }
  .label { font-size:12px; color:#8b949e; margin-bottom:4px; }
  .val { display:flex; align-items:center; gap:8px; background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:8px 12px; font-family:Consolas,monospace; font-size:13px; word-break:break-all; }
  .val span { flex:1; }
  button { background:#238636; color:#fff; border:none; border-radius:6px; padding:5px 10px; font-size:12px; cursor:pointer; }
  button:hover { background:#2ea043; }
  .stats { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin-top:18px; }
  .stat { background:#0d1117; border:1px solid #30363d; border-radius:10px; padding:12px; }
  .stat .num { font-size:20px; font-weight:600; color:#f0f6fc; }
  .stat .k { font-size:12px; color:#8b949e; margin-top:2px; }
  .foot { margin-top:18px; font-size:12px; color:#8b949e; line-height:1.6; border-top:1px solid #21262d; padding-top:14px; }
</style>
</head>
<body>
<div class="card">
  <div class="top">
    <h1>MyPlayer 移动端共享服务</h1>
    <div style="display:flex;gap:8px;">
      <span class="badge ok">运行中 · 端口 {{.Port}}</span>
      {{if .HWEncoder}}<span class="badge ok">GPU 硬编就绪 · {{.HWEncoder}}</span>{{else}}<span class="badge">x264 软编兜底</span>{{end}}
    </div>
  </div>

  <div class="grid">
    <div>
      <div class="qr-box">{{.QRSVG}}</div>
      <div class="qr-hint">打开 Android 端 MyPlayer 扫描此二维码<br>一次自动配齐局域网 / Tailscale / 密钥</div>
    </div>
    <div>
      <div class="row">
        <div class="label">局域网直连地址（在家不开 Tailscale 优先使用）</div>
        <div class="val"><span id="lan">{{if .LANURL}}{{.LANURL}}{{else}}未检测到物理局域网 IP{{end}}</span>{{if .LANURL}}<button onclick="cp('lan')">复制</button>{{end}}</div>
      </div>
      <div class="row">
        <div class="label">Tailscale 外网地址（出门开启 Tailscale 自动切换）</div>
        <div class="val"><span id="ts">{{if .TailscaleURL}}{{.TailscaleURL}}{{else}}未检测到 Tailscale（请确认 PC 端已登录）{{end}}</span>{{if .TailscaleURL}}<button onclick="cp('ts')">复制</button>{{end}}</div>
      </div>
      <div class="row">
        <div class="label">访问密钥（Auth Token，已强制开启 Bearer 鉴权）</div>
        <div class="val"><span id="tok">{{.Token}}</span><button onclick="cp('tok')">复制</button></div>
      </div>
    </div>
  </div>

  <div class="stats">
    <div class="stat"><div class="num">{{.VideoCount}}</div><div class="k">可读视频（只读 WAL）</div></div>
    <div class="stat"><div class="num">{{.SourceCount}}</div><div class="k">视频来源目录</div></div>
    <div class="stat"><div class="num">{{.ActiveTranscodes}}</div><div class="k">当前活跃转码</div></div>
  </div>

  <div class="foot">
    安全提示：此配对页仅限本机 <code>127.0.0.1</code> 访问；所有手机端 API 与媒体流均严格只读，不修改 PC 视频库或观看进度。<br>
    版本：{{.Version}}
  </div>
</div>
<script>
function cp(id){
  const t = document.getElementById(id).textContent.trim();
  navigator.clipboard.writeText(t);
}
</script>
</body>
</html>`))
