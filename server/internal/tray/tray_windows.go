//go:build windows

package tray

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"unsafe"
)

const (
	wmDestroy     = 0x0002
	wmCommand     = 0x0111
	wmUser        = 0x0400
	wmTrayIcon    = wmUser + 1
	wmRefreshUI   = wmUser + 2
	wmLButtonDbl  = 0x0203
	wmRButtonUp   = 0x0205
	wmContextMenu = 0x007B

	nimAdd    = 0x00000000
	nimModify = 0x00000001
	nimDelete = 0x00000002

	nifMessage = 0x00000001
	nifIcon    = 0x00000002
	nifTip     = 0x00000004
	nifInfo    = 0x00000010

	niifInfo    = 0x00000001
	niifWarning = 0x00000002

	mfString    = 0x00000000
	mfSeparator = 0x00000800
	mfChecked   = 0x00000008
	mfGrayed    = 0x00000001

	tpmRightButton = 0x0002
	tpmBottomAlign = 0x0020

	cfUnicodeText = 13
	gmemMoveable  = 0x0002

	cmdOpenDashboard = 1001
	cmdCopyLAN       = 1002
	cmdCopyTailscale = 1003
	cmdOpenLogs      = 1004
	cmdAutoStart     = 1005
	cmdQuit          = 1099
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procRegisterClassExW    = user32.NewProc("RegisterClassExW")
	procCreateWindowExW     = user32.NewProc("CreateWindowExW")
	procDefWindowProcW      = user32.NewProc("DefWindowProcW")
	procGetMessageW         = user32.NewProc("GetMessageW")
	procTranslateMessage    = user32.NewProc("TranslateMessage")
	procDispatchMessageW    = user32.NewProc("DispatchMessageW")
	procPostMessageW        = user32.NewProc("PostMessageW")
	procPostQuitMessage     = user32.NewProc("PostQuitMessage")
	procDestroyWindow       = user32.NewProc("DestroyWindow")
	procCreatePopupMenu     = user32.NewProc("CreatePopupMenu")
	procAppendMenuW         = user32.NewProc("AppendMenuW")
	procDestroyMenu         = user32.NewProc("DestroyMenu")
	procTrackPopupMenu      = user32.NewProc("TrackPopupMenu")
	procSetForegroundWindow = user32.NewProc("SetForegroundWindow")
	procGetCursorPos        = user32.NewProc("GetCursorPos")
	procCreateIconFromResEx = user32.NewProc("CreateIconFromResourceEx")
	procDestroyIcon         = user32.NewProc("DestroyIcon")
	procOpenClipboard       = user32.NewProc("OpenClipboard")
	procEmptyClipboard      = user32.NewProc("EmptyClipboard")
	procSetClipboardData    = user32.NewProc("SetClipboardData")
	procCloseClipboard      = user32.NewProc("CloseClipboard")
	procShellNotifyIconW    = shell32.NewProc("Shell_NotifyIconW")
	procGetModuleHandleW    = kernel32.NewProc("GetModuleHandleW")
	procGlobalAlloc         = kernel32.NewProc("GlobalAlloc")
	procGlobalLock          = kernel32.NewProc("GlobalLock")
	procGlobalUnlock        = kernel32.NewProc("GlobalUnlock")
)

type wndClassExW struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}

type point struct {
	X int32
	Y int32
}

type msgStruct struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type notifyIconDataW struct {
	CbSize           uint32
	Hwnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
	DwState          uint32
	DwStateMask      uint32
	SzInfo           [256]uint16
	UVersion         uint32
	SzInfoTitle      [64]uint16
	DwInfoFlags      uint32
	GuidItem         [16]byte
	HBalloonIcon     uintptr
}

// StateProvider supplies live status strings and callbacks for the Windows System Tray.
type StateProvider struct {
	DashboardURL  func() string
	LANURL        func() string
	TailscaleURL  func() string
	StatusSummary func() string
	LogDir        string
	ConfigPath    string
	OnQuit        func()
}

// App manages the pure-Go Win32 system tray icon and popup menu.
type App struct {
	provider StateProvider
	mu       sync.Mutex
	hwnd     uintptr
	icon     uintptr
	closed   bool
}

var (
	activeAppMu sync.RWMutex
	activeApp   *App
)

func New(provider StateProvider) *App {
	return &App{provider: provider}
}

// Run starts the Win32 tray message loop on an OS-locked thread and blocks until Quit.
func (a *App) Run() error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	a.icon = createPlayIcon(color.RGBA{R: 56, G: 189, B: 248, A: 255}, color.RGBA{R: 12, G: 74, B: 110, A: 255})
	defer func() {
		if a.icon != 0 {
			procDestroyIcon.Call(a.icon)
		}
	}()

	hInstance, _, _ := procGetModuleHandleW.Call(0)
	className, _ := syscall.UTF16PtrFromString("MyPlayerServerTrayClass")
	winTitle, _ := syscall.UTF16PtrFromString("MyPlayer Mobile Server")

	wc := wndClassExW{
		Size:      uint32(unsafe.Sizeof(wndClassExW{})),
		WndProc:   syscall.NewCallback(trayWndProc),
		Instance:  hInstance,
		ClassName: className,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	hwnd, _, err := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(winTitle)),
		0, 0, 0, 0, 0,
		0, 0, hInstance, 0,
	)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowExW failed: %v", err)
	}

	a.mu.Lock()
	a.hwnd = hwnd
	a.mu.Unlock()

	activeAppMu.Lock()
	activeApp = a
	activeAppMu.Unlock()
	defer func() {
		activeAppMu.Lock()
		if activeApp == a {
			activeApp = nil
		}
		activeAppMu.Unlock()
	}()

	a.addIcon()
	defer a.removeIcon()

	var m msgStruct
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	return nil
}

func (a *App) Quit() {
	a.mu.Lock()
	hwnd := a.hwnd
	a.closed = true
	a.mu.Unlock()
	if hwnd != 0 {
		procPostMessageW.Call(hwnd, wmCommand, cmdQuit, 0)
	}
}

func (a *App) NotifyBalloon(title, message string, warn bool) {
	a.mu.Lock()
	hwnd := a.hwnd
	closed := a.closed
	a.mu.Unlock()
	if hwnd == 0 || closed {
		return
	}
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.Hwnd = hwnd
	nid.UID = 1
	nid.UFlags = nifInfo
	nid.DwInfoFlags = niifInfo
	if warn {
		nid.DwInfoFlags = niifWarning
	}
	copyUTF16(nid.SzInfoTitle[:], title)
	copyUTF16(nid.SzInfo[:], message)
	procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
}

func (a *App) addIcon() {
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.Hwnd = a.hwnd
	nid.UID = 1
	nid.UFlags = nifMessage | nifIcon | nifTip
	nid.UCallbackMessage = wmTrayIcon
	nid.HIcon = a.icon
	copyUTF16(nid.SzTip[:], "MyPlayer 移动端共享服务（双击打开配对二维码）")
	procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
}

func (a *App) removeIcon() {
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.Hwnd = a.hwnd
	nid.UID = 1
	procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
}

func (a *App) showPopupMenu() {
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer procDestroyMenu.Call(menu)

	appendItem := func(flags, id uintptr, text string) {
		p, _ := syscall.UTF16PtrFromString(text)
		procAppendMenuW.Call(menu, flags, id, uintptr(unsafe.Pointer(p)))
	}

	lanURL := ""
	if a.provider.LANURL != nil {
		lanURL = a.provider.LANURL()
	}
	tsURL := ""
	if a.provider.TailscaleURL != nil {
		tsURL = a.provider.TailscaleURL()
	}

	if lanURL != "" {
		appendItem(mfString|mfGrayed, 0, "局域网："+lanURL)
	} else {
		appendItem(mfString|mfGrayed, 0, "局域网：未检测到物理网卡 IP")
	}
	if tsURL != "" {
		appendItem(mfString|mfGrayed, 0, "Tailscale："+tsURL)
	} else {
		appendItem(mfString|mfGrayed, 0, "Tailscale：未连接")
	}
	if a.provider.StatusSummary != nil {
		if s := a.provider.StatusSummary(); s != "" {
			appendItem(mfString|mfGrayed, 0, s)
		}
	}

	procAppendMenuW.Call(menu, mfSeparator, 0, 0)
	appendItem(mfString, cmdOpenDashboard, "打开配对二维码与状态页")
	if lanURL != "" {
		appendItem(mfString, cmdCopyLAN, "复制局域网地址")
	}
	if tsURL != "" {
		appendItem(mfString, cmdCopyTailscale, "复制 Tailscale 地址")
	}
	appendItem(mfString, cmdOpenLogs, "打开日志目录")

	autoFlags := uintptr(mfString)
	if IsAutoStartEnabled() {
		autoFlags |= mfChecked
	}
	appendItem(autoFlags, cmdAutoStart, "开机自动启动")

	procAppendMenuW.Call(menu, mfSeparator, 0, 0)
	appendItem(mfString, cmdQuit, "退出 MyPlayer 后台服务")

	var pt point
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	procSetForegroundWindow.Call(a.hwnd)
	procTrackPopupMenu.Call(menu, tpmRightButton|tpmBottomAlign, uintptr(pt.X), uintptr(pt.Y), 0, a.hwnd, 0)
}

func (a *App) handleCommand(id uintptr) {
	switch id {
	case cmdOpenDashboard:
		if a.provider.DashboardURL != nil {
			openInExplorer(a.provider.DashboardURL())
		}
	case cmdCopyLAN:
		if a.provider.LANURL != nil {
			if u := a.provider.LANURL(); u != "" && copyToClipboard(u) {
				a.NotifyBalloon("MyPlayer 共享服务", "已复制局域网地址："+u, false)
			}
		}
	case cmdCopyTailscale:
		if a.provider.TailscaleURL != nil {
			if u := a.provider.TailscaleURL(); u != "" && copyToClipboard(u) {
				a.NotifyBalloon("MyPlayer 共享服务", "已复制 Tailscale 地址："+u, false)
			}
		}
	case cmdOpenLogs:
		if a.provider.LogDir != "" {
			_ = os.MkdirAll(a.provider.LogDir, 0o755)
			openInExplorer(a.provider.LogDir)
		}
	case cmdAutoStart:
		exePath, err := os.Executable()
		if err == nil {
			exePath, _ = filepath.Abs(exePath)
			next := !IsAutoStartEnabled()
			if err := SetAutoStart(next, exePath, a.provider.ConfigPath); err == nil {
				msg := "已开启 Windows 开机自动启动"
				if !next {
					msg = "已关闭 Windows 开机自动启动"
				}
				a.NotifyBalloon("MyPlayer 共享服务", msg, false)
			}
		}
	case cmdQuit:
		if a.provider.OnQuit != nil {
			go a.provider.OnQuit()
		}
		procDestroyWindow.Call(a.hwnd)
	}
}

func trayWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	activeAppMu.RLock()
	app := activeApp
	activeAppMu.RUnlock()

	switch msg {
	case wmTrayIcon:
		if app != nil {
			switch lParam {
			case wmLButtonDbl:
				app.handleCommand(cmdOpenDashboard)
			case wmRButtonUp, wmContextMenu:
				app.showPopupMenu()
			}
		}
		return 0
	case wmCommand:
		if app != nil {
			app.handleCommand(wParam & 0xFFFF)
		}
		return 0
	case wmDestroy:
		procPostQuitMessage.Call(0)
		return 0
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return ret
}

// createPlayIcon draws a crisp 32x32 rounded badge with an inner play triangle.
func createPlayIcon(fill, border color.RGBA) uintptr {
	const sz = 32
	img := image.NewNRGBA(image.Rect(0, 0, sz, sz))
	cx, cy := float64(sz-1)/2.0, float64(sz-1)/2.0
	for y := 0; y < sz; y++ {
		for x := 0; x < sz; x++ {
			dx, dy := float64(x)-cx, float64(y)-cy
			d2 := dx*dx + dy*dy
			inPlay := x >= 12 && x <= 23 && (float64(y)-15.5) >= -(23.0-float64(x))*0.62 && (float64(y)-15.5) <= (23.0-float64(x))*0.62
			switch {
			case inPlay:
				img.SetNRGBA(x, y, color.NRGBA{R: 15, G: 23, B: 42, A: 255})
			case d2 <= 12.2*12.2:
				img.SetNRGBA(x, y, color.NRGBA(fill))
			case d2 <= 14.5*14.5:
				img.SetNRGBA(x, y, color.NRGBA(border))
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return 0
	}
	b := buf.Bytes()
	hIcon, _, _ := procCreateIconFromResEx.Call(
		uintptr(unsafe.Pointer(&b[0])),
		uintptr(len(b)),
		1,
		0x00030000,
		sz, sz, 0,
	)
	return hIcon
}

func copyUTF16(dst []uint16, s string) {
	u, err := syscall.UTF16FromString(s)
	if err != nil {
		return
	}
	n := len(u)
	if n > len(dst) {
		n = len(dst)
		u[n-1] = 0
	}
	copy(dst[:n], u[:n])
}

func copyToClipboard(text string) bool {
	u, err := syscall.UTF16FromString(text)
	if err != nil {
		return false
	}
	sizeBytes := uintptr(len(u) * 2)
	hMem, _, _ := procGlobalAlloc.Call(gmemMoveable, sizeBytes)
	if hMem == 0 {
		return false
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		return false
	}
	dst := unsafe.Slice((*uint16)(unsafe.Pointer(ptr)), len(u))
	copy(dst, u)
	procGlobalUnlock.Call(hMem)

	ok, _, _ := procOpenClipboard.Call(0)
	if ok == 0 {
		return false
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	res, _, _ := procSetClipboardData.Call(cfUnicodeText, hMem)
	return res != 0
}

func openInExplorer(target string) {
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", target).Start()
}
