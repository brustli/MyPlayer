//go:build !windows

package tray

type StateProvider struct {
	DashboardURL  func() string
	LANURL        func() string
	TailscaleURL  func() string
	StatusSummary func() string
	LogDir        string
	ConfigPath    string
	OnQuit        func()
}

type App struct {
	quitCh chan struct{}
}

func New(_ StateProvider) *App { return &App{quitCh: make(chan struct{})} }
func (a *App) Run() error      { <-a.quitCh; return nil }
func (a *App) Quit()           { close(a.quitCh) }
func (a *App) NotifyBalloon(_, _ string, _ bool) {}
func IsAutoStartEnabled() bool { return false }
func SetAutoStart(_ bool, _, _ string) error { return nil }
