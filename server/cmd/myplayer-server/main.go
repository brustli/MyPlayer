package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"myplayer-server/internal/config"
	"myplayer-server/internal/httpapi"
	"myplayer-server/internal/library"
	"myplayer-server/internal/netutil"
	"myplayer-server/internal/sprite"
	"myplayer-server/internal/transcode"
	"myplayer-server/internal/tray"
)

func main() {
	var (
		cfgPath  = flag.String("config", "", "Path to mobile-server.json config file")
		repoRoot = flag.String("repo", "", "Path to MyPlayer repository root")
		portFlag = flag.Int("port", 0, "Override listening TCP port")
		noTray   = flag.Bool("no-tray", false, "Run headless without Windows system tray")
		showVer  = flag.Bool("version", false, "Print version and exit")
	)
	flag.Parse()

	if *showVer {
		fmt.Printf("myplayer-server %s\n", httpapi.Version)
		return
	}

	root := *repoRoot
	if root == "" {
		root = config.DefaultRepoRoot()
	}
	resolvedCfgPath := *cfgPath
	if resolvedCfgPath == "" {
		resolvedCfgPath = config.DefaultConfigPath(root)
	}
	if abs, err := filepath.Abs(resolvedCfgPath); err == nil {
		resolvedCfgPath = abs
	}

	cfg, created, err := config.LoadOrCreate(resolvedCfgPath, root)
	if err != nil {
		log.Fatalf("load config failed: %v", err)
	}
	if *portFlag > 0 && *portFlag <= 65535 {
		cfg.Port = *portFlag
	}

	logger, closeLog := initLogger(cfg.LogDir)
	defer closeLog()

	if created {
		logger.Printf("[server] initialized new config at %s (port=%d)", resolvedCfgPath, cfg.Port)
	}
	logger.Printf("[server] starting myplayer-server %s (dataDir=%s, port=%d)", httpapi.Version, cfg.DataDir, cfg.Port)

	lib, err := library.Open(cfg.DataDir)
	if err != nil {
		logger.Fatalf("[server] open library failed: %v", err)
	}
	defer lib.Close()

	lib.SetMediaTools(cfg.FFmpegPath, cfg.FFprobePath, logger)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		if _, err := lib.RefreshDisk(ctx); err != nil {
			logger.Printf("[library] initial disk refresh warning: %v", err)
		}
	}()

	tc := transcode.NewManager(
		cfg.FFmpegPath,
		cfg.MaxTranscodes,
		time.Duration(cfg.TranscodeIdleSec)*time.Second,
		cfg.DisableNVENC,
		logger,
	)
	defer tc.Close()

	sp := sprite.NewGenerator(cfg.FFmpegPath, cfg.DataDir, sprite.DefaultMaxSize, logger)
	apiSrv := httpapi.New(cfg, lib, tc, sp, logger)
	addr := fmt.Sprintf("0.0.0.0:%d", cfg.Port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		logger.Fatalf("[server] failed to listen on %s: %v", addr, err)
	}

	httpSrv := &http.Server{
		Handler:           apiSrv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	lanList := netutil.DetectPhysicalLANAddresses(cfg.Port)
	tsList := netutil.DetectTailscaleAddresses(cfg.Port)
	logger.Printf("[server] listening on %s (dashboard: http://127.0.0.1:%d/)", addr, cfg.Port)
	if len(lanList) > 0 {
		logger.Printf("[server] LAN endpoint: %s (%s)", lanList[0].URL, lanList[0].Interface)
	}
	if len(tsList) > 0 {
		logger.Printf("[server] Tailscale endpoint: %s (%s)", tsList[0].URL, tsList[0].Interface)
	}

	shutdown := func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		logger.Printf("[server] shutting down...")
		_ = httpSrv.Shutdown(ctx)
		tc.Close()
	}

	serveErrCh := make(chan error, 1)
	go func() {
		err := httpSrv.Serve(ln)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErrCh <- err
			return
		}
		serveErrCh <- nil
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	if *noTray {
		select {
		case sig := <-sigCh:
			logger.Printf("[server] received signal %v", sig)
			shutdown()
		case err := <-serveErrCh:
			if err != nil {
				logger.Fatalf("[server] http serve error: %v", err)
			}
		}
		return
	}

	trayApp := tray.New(tray.StateProvider{
		DashboardURL: func() string {
			return fmt.Sprintf("http://127.0.0.1:%d/", cfg.Port)
		},
		LANURL: func() string {
			eps := netutil.DetectPhysicalLANAddresses(cfg.Port)
			if len(eps) > 0 {
				return eps[0].URL
			}
			return ""
		},
		TailscaleURL: func() string {
			eps := netutil.DetectTailscaleAddresses(cfg.Port)
			if len(eps) > 0 {
				return eps[0].URL
			}
			return ""
		},
		StatusSummary: func() string {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			sum, err := lib.Summary(ctx)
			enc := tc.HardwareEncoder()
			if enc == "" {
				enc = "libx264"
			}
			if err != nil {
				return fmt.Sprintf("编码：%s · 转码中：%d", enc, tc.ActiveCount())
			}
			return fmt.Sprintf("视频：%d 部 · %s · 转码中：%d", sum.VideoCount, enc, tc.ActiveCount())
		},
		LogDir:     cfg.LogDir,
		ConfigPath: resolvedCfgPath,
		OnQuit:     shutdown,
	})

	go func() {
		select {
		case sig := <-sigCh:
			logger.Printf("[server] received signal %v", sig)
			shutdown()
			trayApp.Quit()
		case err := <-serveErrCh:
			if err != nil {
				logger.Printf("[server] http serve error: %v", err)
			}
			trayApp.Quit()
		}
	}()

	if err := trayApp.Run(); err != nil {
		logger.Printf("[server] tray exited with error: %v", err)
		shutdown()
	}
}

func initLogger(logDir string) (*log.Logger, func()) {
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return log.Default(), func() {}
	}
	logPath := filepath.Join(logDir, "server.log")
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return log.Default(), func() {}
	}
	mw := io.MultiWriter(os.Stdout, f)
	return log.New(mw, "", log.LstdFlags), func() { _ = f.Close() }
}
