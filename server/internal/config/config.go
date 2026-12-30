package config

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	DefaultPort             = 9765
	DefaultMaxTranscodes    = 2
	DefaultTranscodeIdleSec = 45
)

// Config holds runtime settings for the standalone MyPlayer mobile media daemon.
type Config struct {
	Port             int    `json:"port"`
	AuthToken        string `json:"auth_token"`
	DataDir          string `json:"data_dir"`
	FFmpegPath       string `json:"ffmpeg_path"`
	FFprobePath      string `json:"ffprobe_path"`
	LogDir           string `json:"log_dir"`
	MaxTranscodes    int    `json:"max_transcodes"`
	TranscodeIdleSec int    `json:"transcode_idle_sec"`
	DisableNVENC     bool   `json:"disable_nvenc,omitempty"`
}

// DefaultRepoRoot resolves the MyPlayer workspace root from an executable or working directory.
func DefaultRepoRoot() string {
	candidates := []string{}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, wd, filepath.Dir(wd))
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates, exeDir, filepath.Dir(exeDir), filepath.Dir(filepath.Dir(exeDir)))
	}
	for _, dir := range candidates {
		if dir == "" {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, ".p0-data", "library.sqlite")); err == nil {
			return dir
		}
		if _, err := os.Stat(filepath.Join(dir, "tools-manifest.json")); err == nil {
			return dir
		}
	}
	if wd, err := os.Getwd(); err == nil {
		return wd
	}
	return "."
}

// DefaultConfigPath returns <repo>/.p0-data/mobile-server.json so auth_token stays out of git.
func DefaultConfigPath(repoRoot string) string {
	return filepath.Join(repoRoot, ".p0-data", "mobile-server.json")
}

// LoadOrCreate loads config from path, creating defaults (with a generated auth_token) if missing.
func LoadOrCreate(cfgPath, repoRoot string) (*Config, bool, error) {
	if repoRoot == "" {
		repoRoot = DefaultRepoRoot()
	}
	if cfgPath == "" {
		cfgPath = DefaultConfigPath(repoRoot)
	}
	absCfg, err := filepath.Abs(cfgPath)
	if err == nil {
		cfgPath = absCfg
	}

	cfg := &Config{}
	created := false

	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, false, fmt.Errorf("read config %s: %w", cfgPath, err)
		}
		created = true
	} else {
		if err := json.Unmarshal(raw, cfg); err != nil {
			return nil, false, fmt.Errorf("parse config %s: %w", cfgPath, err)
		}
	}

	dirty := created
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = DefaultPort
		dirty = true
	}
	if strings.TrimSpace(cfg.AuthToken) == "" {
		tok, err := GenerateToken()
		if err != nil {
			return nil, false, fmt.Errorf("generate auth_token: %w", err)
		}
		cfg.AuthToken = tok
		dirty = true
	}
	if strings.TrimSpace(cfg.DataDir) == "" {
		cfg.DataDir = filepath.Join(repoRoot, ".p0-data")
		dirty = true
	}
	if strings.TrimSpace(cfg.LogDir) == "" {
		cfg.LogDir = filepath.Join(cfg.DataDir, "server-logs")
		dirty = true
	}
	if strings.TrimSpace(cfg.FFmpegPath) == "" {
		cfg.FFmpegPath = filepath.Join(repoRoot, ".tools", "ffmpeg", "bin", "ffmpeg.exe")
		dirty = true
	}
	if strings.TrimSpace(cfg.FFprobePath) == "" {
		cfg.FFprobePath = filepath.Join(repoRoot, ".tools", "ffmpeg", "bin", "ffprobe.exe")
		dirty = true
	}
	if cfg.MaxTranscodes <= 0 {
		cfg.MaxTranscodes = DefaultMaxTranscodes
		dirty = true
	}
	if cfg.TranscodeIdleSec <= 0 {
		cfg.TranscodeIdleSec = DefaultTranscodeIdleSec
		dirty = true
	}

	// Resolve relative paths against repoRoot so launching from System32 (autostart) works reliably.
	cfg.DataDir = resolvePath(repoRoot, cfg.DataDir)
	cfg.LogDir = resolvePath(repoRoot, cfg.LogDir)
	cfg.FFmpegPath = resolvePath(repoRoot, cfg.FFmpegPath)
	cfg.FFprobePath = resolvePath(repoRoot, cfg.FFprobePath)

	if dirty {
		if err := Save(cfgPath, cfg); err != nil {
			return nil, created, err
		}
	}
	return cfg, created, nil
}

// Save writes cfg atomically with restricted permissions.
func Save(cfgPath string, cfg *Config) error {
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		return fmt.Errorf("mkdir config dir: %w", err)
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := cfgPath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := os.Rename(tmp, cfgPath); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("rename config: %w", err)
	}
	return nil
}

// GenerateToken produces an easy-to-read high-entropy token like mp-XXXXX-XXXXX-XXXXX-XXXXX.
func GenerateToken() (string, error) {
	const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("mp-")
	for i, v := range buf {
		if i > 0 && i%5 == 0 {
			b.WriteByte('-')
		}
		b.WriteByte(alphabet[int(v)%len(alphabet)])
	}
	return b.String(), nil
}

func resolvePath(base, target string) string {
	if target == "" || filepath.IsAbs(target) {
		return filepath.Clean(target)
	}
	return filepath.Clean(filepath.Join(base, target))
}

// DatabasePath returns the path to MyPlayer's SQLite library database.
func (c *Config) DatabasePath() string {
	return filepath.Join(c.DataDir, "library.sqlite")
}
