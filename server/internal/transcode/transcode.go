package transcode

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	ErrInvalidProfile  = errors.New("invalid transcode profile")
	ErrSessionNotFound = errors.New("hls session not found")
	ErrInvalidSegment  = errors.New("invalid segment filename")
	ErrFFmpegMissing   = errors.New("ffmpeg binary not found")
	segmentNameRe      = regexp.MustCompile(`^seg_\d{5}\.ts$`)
)

// Profile describes a supported HLS output profile.
type Profile string

const (
	ProfileRemux Profile = "remux"
	Profile720p  Profile = "720p"
	Profile480p  Profile = "480p"
)

func ParseProfile(s string) (Profile, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "remux":
		return ProfileRemux, true
	case "720p":
		return Profile720p, true
	case "480p":
		return Profile480p, true
	default:
		return "", false
	}
}

type SessionInfo struct {
	SessionID   string  `json:"sessionId"`
	VideoID     string  `json:"videoId"`
	Profile     Profile `json:"profile"`
	Encoder     string  `json:"encoder"`
	StartSec    float64 `json:"startSec"`
	Duration    float64 `json:"duration"`
	PlaylistURL string  `json:"playlistUrl"`
}

type session struct {
	id         string
	videoID    string
	profile    Profile
	encoder    string
	startSec   float64
	duration   float64
	dir        string
	cmd        *exec.Cmd
	cancel     context.CancelFunc
	done       chan struct{}
	errMu      sync.Mutex
	exitErr    error
	stderrTail string
	lastAccess time.Time
	createdAt  time.Time
}

// Manager supervises on-demand FFmpeg HLS transcode/remux sessions with GPU hardware encoding and idle cleanup.
type Manager struct {
	ffmpegPath  string
	baseTempDir string
	maxSessions int
	idleTimeout time.Duration
	hwEncoder   string // "h264_nvenc", "h264_amf", "h264_qsv", or "" (libx264 fallback)
	logger      *log.Logger

	mu       sync.Mutex
	sessions map[string]*session
	stopCh   chan struct{}
	closed   bool
}

func NewManager(ffmpegPath string, maxSessions int, idleTimeout time.Duration, disableHW bool, logger *log.Logger) *Manager {
	if maxSessions <= 0 {
		maxSessions = 2
	}
	if idleTimeout <= 0 {
		idleTimeout = 45 * time.Second
	}
	if logger == nil {
		logger = log.Default()
	}
	baseTemp := filepath.Join(os.TempDir(), "myplayer-hls")
	_ = os.MkdirAll(baseTemp, 0o755)
	// Clean any stale directories left behind by a previous crashed run.
	cleanStaleTempDirs(baseTemp)

	m := &Manager{
		ffmpegPath:  ffmpegPath,
		baseTempDir: baseTemp,
		maxSessions: maxSessions,
		idleTimeout: idleTimeout,
		logger:      logger,
		sessions:    map[string]*session{},
		stopCh:      make(chan struct{}),
	}

	if !disableHW && m.ffmpegAvailable() {
		m.hwEncoder = m.probeHardwareEncoder()
	}

	go m.reaperLoop()
	return m
}

func (m *Manager) ffmpegAvailable() bool {
	if m.ffmpegPath == "" {
		return false
	}
	info, err := os.Stat(m.ffmpegPath)
	return err == nil && !info.IsDir()
}

func (m *Manager) HardwareEncoder() string {
	return m.hwEncoder
}

func (m *Manager) NVENCEngineAvailable() bool {
	return m.hwEncoder != ""
}

func (m *Manager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sessions)
}

func (m *Manager) probeHardwareEncoder() string {
	candidates := []string{"h264_nvenc", "h264_amf", "h264_qsv"}
	for _, enc := range candidates {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		cmd := exec.CommandContext(ctx, m.ffmpegPath,
			"-hide_banner", "-loglevel", "error",
			"-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.1",
			"-frames:v", "1",
			"-c:v", enc,
			"-f", "null", "-",
		)
		hideWindow(cmd)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		err := cmd.Run()
		cancel()
		if err == nil {
			m.logger.Printf("[transcode] hardware encoder probe succeeded: %s", enc)
			return enc
		}
		m.logger.Printf("[transcode] probe %s unavailable: %s", enc, firstLine(stderr.String()))
	}
	m.logger.Printf("[transcode] no GPU hardware encoder available, using libx264")
	return ""
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if idx := strings.IndexAny(s, "\r\n"); idx >= 0 {
		return strings.TrimSpace(s[:idx])
	}
	return s
}

// Start creates (or reuses an identical) HLS transcode/remux session for the given local video file.
func (m *Manager) Start(videoID, inputPath string, profile Profile, startSec, duration float64) (SessionInfo, error) {
	if !m.ffmpegAvailable() {
		return SessionInfo{}, ErrFFmpegMissing
	}
	if _, ok := ParseProfile(string(profile)); !ok {
		return SessionInfo{}, ErrInvalidProfile
	}
	if startSec < 0 || math.IsNaN(startSec) || math.IsInf(startSec, 0) {
		startSec = 0
	}
	startSec = math.Floor(startSec)

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return SessionInfo{}, errors.New("transcode manager closed")
	}

	// Reuse an existing healthy session for the same video/profile/startSec.
	for _, s := range m.sessions {
		if s.videoID == videoID && s.profile == profile && math.Abs(s.startSec-startSec) < 1.0 && !s.hasFailed() {
			s.lastAccess = time.Now()
			info := s.info()
			m.mu.Unlock()
			return info, nil
		}
	}

	// Evict oldest session if we hit max concurrency.
	for len(m.sessions) >= m.maxSessions {
		var oldest *session
		for _, s := range m.sessions {
			if oldest == nil || s.lastAccess.Before(oldest.lastAccess) {
				oldest = s
			}
		}
		if oldest == nil {
			break
		}
		delete(m.sessions, oldest.id)
		go m.teardownSession(oldest)
	}

	sid := newSessionID()
	sessDir := filepath.Join(m.baseTempDir, sid)
	if err := os.MkdirAll(sessDir, 0o755); err != nil {
		m.mu.Unlock()
		return SessionInfo{}, fmt.Errorf("create hls temp dir: %w", err)
	}

	encoder := "copy"
	if profile != ProfileRemux {
		if m.hwEncoder != "" {
			encoder = m.hwEncoder
		} else {
			encoder = "libx264"
		}
	}

	args := buildFFmpegArgs(inputPath, sessDir, profile, encoder, startSec)
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, m.ffmpegPath, args...)
	hideWindow(cmd)
	var stderrBuf limitedBuffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		cancel()
		_ = os.RemoveAll(sessDir)
		m.mu.Unlock()
		return SessionInfo{}, fmt.Errorf("start ffmpeg: %w", err)
	}

	now := time.Now()
	s := &session{
		id:         sid,
		videoID:    videoID,
		profile:    profile,
		encoder:    encoder,
		startSec:   startSec,
		duration:   duration,
		dir:        sessDir,
		cmd:        cmd,
		cancel:     cancel,
		done:       make(chan struct{}),
		lastAccess: now,
		createdAt:  now,
	}
	m.sessions[sid] = s
	m.mu.Unlock()

	m.logger.Printf("[transcode] started session=%s video=%s profile=%s encoder=%s start=%.0fs", sid, videoID, profile, encoder, startSec)

	go func() {
		err := cmd.Wait()
		s.errMu.Lock()
		if err != nil && ctx.Err() == nil {
			s.exitErr = err
			s.stderrTail = stderrBuf.String()
			m.logger.Printf("[transcode] session=%s exited with error: %v (%s)", sid, err, strings.TrimSpace(s.stderrTail))
		}
		s.errMu.Unlock()
		close(s.done)
	}()

	return s.info(), nil
}

// WaitPlaylist waits briefly until index.m3u8 contains at least one playable segment, then returns its path.
func (m *Manager) WaitPlaylist(ctx context.Context, sessionID string) (string, error) {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	if ok {
		s.lastAccess = time.Now()
	}
	m.mu.Unlock()
	if !ok {
		return "", ErrSessionNotFound
	}

	playlistPath := filepath.Join(s.dir, "index.m3u8")
	deadline := time.NewTimer(12 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(120 * time.Millisecond)
	defer ticker.Stop()

	for {
		if data, err := os.ReadFile(playlistPath); err == nil && bytes.Contains(data, []byte("#EXTINF:")) {
			m.touch(sessionID)
			return playlistPath, nil
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-s.done:
			if data, err := os.ReadFile(playlistPath); err == nil && bytes.Contains(data, []byte("#EXTINF:")) {
				return playlistPath, nil
			}
			s.errMu.Lock()
			err := s.exitErr
			tail := s.stderrTail
			s.errMu.Unlock()
			if err != nil {
				return "", fmt.Errorf("transcode failed: %w (%s)", err, strings.TrimSpace(tail))
			}
			return "", errors.New("transcode exited without generating segments")
		case <-deadline.C:
			return "", errors.New("timed out waiting for first HLS segment")
		case <-ticker.C:
		}
	}
}

// SegmentPath validates segmentName and returns its filesystem path while refreshing lastAccess.
func (m *Manager) SegmentPath(sessionID, segmentName string) (string, error) {
	if !segmentNameRe.MatchString(segmentName) {
		return "", ErrInvalidSegment
	}
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	if ok {
		s.lastAccess = time.Now()
	}
	m.mu.Unlock()
	if !ok {
		return "", ErrSessionNotFound
	}
	p := filepath.Join(s.dir, segmentName)
	if info, err := os.Stat(p); err != nil || info.IsDir() {
		return "", os.ErrNotExist
	}
	return p, nil
}

// Stop terminates a single session and removes its temp folder.
func (m *Manager) Stop(sessionID string) bool {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()
	if !ok {
		return false
	}
	m.teardownSession(s)
	return true
}

// Close terminates all active FFmpeg sessions and cleans up temporary HLS files.
func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	close(m.stopCh)
	active := make([]*session, 0, len(m.sessions))
	for _, s := range m.sessions {
		active = append(active, s)
	}
	m.sessions = map[string]*session{}
	m.mu.Unlock()

	for _, s := range active {
		m.teardownSession(s)
	}
}

func (m *Manager) touch(sessionID string) {
	m.mu.Lock()
	if s, ok := m.sessions[sessionID]; ok {
		s.lastAccess = time.Now()
	}
	m.mu.Unlock()
}

func (m *Manager) reaperLoop() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			cutoff := time.Now().Add(-m.idleTimeout)
			var expired []*session
			m.mu.Lock()
			for id, s := range m.sessions {
				if s.lastAccess.Before(cutoff) {
					expired = append(expired, s)
					delete(m.sessions, id)
				}
			}
			m.mu.Unlock()
			for _, s := range expired {
				m.logger.Printf("[transcode] reaping idle session=%s", s.id)
				m.teardownSession(s)
			}
		}
	}
}

func (m *Manager) teardownSession(s *session) {
	s.cancel()
	select {
	case <-s.done:
	case <-time.After(3 * time.Second):
		if s.cmd != nil && s.cmd.Process != nil {
			_ = s.cmd.Process.Kill()
		}
		<-s.done
	}
	_ = os.RemoveAll(s.dir)
}

func (s *session) hasFailed() bool {
	s.errMu.Lock()
	defer s.errMu.Unlock()
	return s.exitErr != nil
}

func (s *session) info() SessionInfo {
	return SessionInfo{
		SessionID:   s.id,
		VideoID:     s.videoID,
		Profile:     s.profile,
		Encoder:     s.encoder,
		StartSec:    s.startSec,
		Duration:    s.duration,
		PlaylistURL: fmt.Sprintf("/api/hls/%s/index.m3u8", s.id),
	}
}

func buildFFmpegArgs(inputPath, outDir string, profile Profile, encoder string, startSec float64) []string {
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-nostdin",
	}
	if startSec > 0 {
		args = append(args, "-ss", fmt.Sprintf("%.3f", startSec))
	}
	args = append(args, "-i", inputPath, "-map", "0:v:0", "-map", "0:a:0?")

	switch profile {
	case ProfileRemux:
		args = append(args,
			"-c:v", "copy",
			"-c:a", "aac", "-b:a", "128k", "-ac", "2",
		)
	case Profile720p:
		args = append(args, "-vf", "scale=-2:'min(720,ih)':force_divisible_by=2")
		switch encoder {
		case "h264_nvenc":
			args = append(args,
				"-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "24",
				"-b:v", "2500k", "-maxrate", "3500k", "-bufsize", "5000k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		case "h264_amf":
			args = append(args,
				"-c:v", "h264_amf", "-quality", "balanced", "-rc", "vbr_peak",
				"-b:v", "2500k", "-maxrate", "3500k", "-bufsize", "5000k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		case "h264_qsv":
			args = append(args,
				"-c:v", "h264_qsv", "-preset", "faster",
				"-b:v", "2500k", "-maxrate", "3500k", "-bufsize", "5000k",
				"-pix_fmt", "nv12", "-g", "96",
			)
		default:
			args = append(args,
				"-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
				"-maxrate", "3000k", "-bufsize", "5000k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		}
		args = append(args, "-c:a", "aac", "-b:a", "128k", "-ac", "2")
	case Profile480p:
		args = append(args, "-vf", "scale=-2:'min(480,ih)':force_divisible_by=2")
		switch encoder {
		case "h264_nvenc":
			args = append(args,
				"-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "26",
				"-b:v", "1000k", "-maxrate", "1400k", "-bufsize", "2200k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		case "h264_amf":
			args = append(args,
				"-c:v", "h264_amf", "-quality", "balanced", "-rc", "vbr_peak",
				"-b:v", "1000k", "-maxrate", "1400k", "-bufsize", "2200k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		case "h264_qsv":
			args = append(args,
				"-c:v", "h264_qsv", "-preset", "faster",
				"-b:v", "1000k", "-maxrate", "1400k", "-bufsize", "2200k",
				"-pix_fmt", "nv12", "-g", "96",
			)
		default:
			args = append(args,
				"-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
				"-maxrate", "1200k", "-bufsize", "2000k",
				"-pix_fmt", "yuv420p", "-g", "96",
			)
		}
		args = append(args, "-c:a", "aac", "-b:a", "96k", "-ac", "2")
	}

	segPattern := filepath.Join(outDir, "seg_%05d.ts")
	playlistPath := filepath.Join(outDir, "index.m3u8")
	args = append(args,
		"-f", "hls",
		"-hls_time", "4",
		"-hls_list_size", "0",
		"-hls_playlist_type", "event",
		"-hls_flags", "independent_segments+temp_file",
		"-hls_segment_filename", segPattern,
		playlistPath,
	)
	return args
}

func newSessionID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func cleanStaleTempDirs(base string) {
	entries, err := os.ReadDir(base)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() {
			_ = os.RemoveAll(filepath.Join(base, e.Name()))
		}
	}
}

type limitedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	const maxBytes = 4096
	if l.buf.Len()+len(p) > maxBytes {
		excess := l.buf.Len() + len(p) - maxBytes
		if excess >= l.buf.Len() {
			l.buf.Reset()
		} else {
			l.buf.Next(excess)
		}
	}
	return l.buf.Write(p)
}

func (l *limitedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}
