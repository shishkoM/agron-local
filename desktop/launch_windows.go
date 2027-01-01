// The main goroutine is pinned to the COM STA by edge.init.
package main

import (
	"errors"
	"os"
	"path/filepath"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/pkg/webview2"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

const title = "אגרון מקומי"

var (
	kernel     = windows.NewLazySystemDLL("kernel32.dll")
	moveMemory = kernel.NewProc("RtlMoveMemory")
	user       = windows.NewLazySystemDLL("user32.dll")
	defProc    = user.NewProc("DefWindowProcW")
	getMessage = user.NewProc("GetMessageW")
	translate  = user.NewProc("TranslateMessage")
	dispatch   = user.NewProc("DispatchMessageW")
	view       *edge.Chromium
	ready      bool
	memoryTarget *webview2.ICoreWebView2_19
)

type rect struct{ left, top, right, bottom int32 }
type windowClass struct {
	size, style                        uint32
	procedure                          uintptr
	classExtra, windowExtra            int32
	instance, icon, cursor, background uintptr
	menu, name                         *uint16
	smallIcon                          uintptr
}
type message struct {
	hwnd    uintptr
	kind    uint32
	wp, lp  uintptr
	time    uint32
	x, y    int32
	private uint32
}

func wide(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
func showError(err error) {
	user.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide(err.Error()))), uintptr(unsafe.Pointer(wide(title))), 0x180010)
}

// LPARAM can be a small integer. Keep its native word type until the
// message identifies a structure supplied by Windows.
func setWebViewMemoryTarget(level webview2.COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL) {
	if memoryTarget != nil {
		// WebView2 treats this as a best-effort hint. Keep the normal level
		// whenever the window is visible so foreground searches stay responsive.
		_ = memoryTarget.PutMemoryUsageTargetLevel(level)
	}
}

func releaseWebViewMemoryTarget() {
	if memoryTarget != nil {
		memoryTarget.Vtbl.Release.Call(uintptr(unsafe.Pointer(memoryTarget)))
		memoryTarget = nil
	}
}

func enableWebViewMemoryTarget() {
	if view == nil || view.GetController() == nil {
		return
	}
	core, err := view.GetController().GetCoreWebView2()
	if err != nil || core == nil {
		return
	}
	// The edge wrapper exposes the base COM interface; the generated webview2
	// package exposes the newer ICoreWebView2_19 memory-target interface.
	base := (*webview2.ICoreWebView2)(unsafe.Pointer(core))
	memoryTarget = base.GetICoreWebView2_19()
	base.Vtbl.Release.Call(uintptr(unsafe.Pointer(base)))
	if memoryTarget != nil {
		setWebViewMemoryTarget(webview2.COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL)
	}
}

func windowProc(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case 2: // WM_DESTROY
		ready = false
		releaseWebViewMemoryTarget()
		if view != nil {
			view.ShuttingDown()
		}
		user.NewProc("PostQuitMessage").Call(0)
		return 0
	case 3: // WM_MOVE
		if ready {
			_ = view.NotifyParentWindowPositionChanged()
		}
	case 5: // WM_SIZE
		if ready {
			if wp == 1 {
				setWebViewMemoryTarget(webview2.COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW)
				_ = view.Hide()
			} else {
				setWebViewMemoryTarget(webview2.COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL)
				_ = view.Show()
				view.Resize()
			}
		}
		return 0
	case 7: // WM_SETFOCUS
		if ready {
			setWebViewMemoryTarget(webview2.COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL)
			view.Focus()
		}
		return 0
	case 0x24: // WM_GETMINMAXINFO
		minTrack := [2]int32{620, 450}
		moveMemory.Call(lp+24, uintptr(unsafe.Pointer(&minTrack)), unsafe.Sizeof(minTrack))
		return 0
	case 0x02e0: // WM_DPICHANGED
		var r rect
		moveMemory.Call(uintptr(unsafe.Pointer(&r)), lp, unsafe.Sizeof(r))
		user.NewProc("SetWindowPos").Call(hwnd, 0, uintptr(r.left), uintptr(r.top), uintptr(r.right-r.left), uintptr(r.bottom-r.top), 0x14)
		return 0
	}
	result, _, _ := defProc.Call(hwnd, msg, wp, lp)
	return result
}

func launch(address string) error {
	v, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	if err != nil || v == "" {
		return errors.New("להצגת החלון יש להתקין או לתקן את Microsoft Edge WebView2 Runtime של Microsoft ולהפעיל שוב את אגרון מקומי.")
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	profile := filepath.Join(cache, "AgronLocal", "WebView2")
	if err = os.MkdirAll(profile, 0700); err != nil {
		return err
	}
	inst, _, err := kernel.NewProc("GetModuleHandleW").Call(0)
	if inst == 0 {
		return err
	}
	icon, _, _ := user.NewProc("LoadIconW").Call(inst, 1)
	cursor, _, _ := user.NewProc("LoadCursorW").Call(0, 32512)
	class := windowClass{procedure: windows.NewCallback(windowProc), name: wide("AgronLocalWindow"), instance: inst, icon: icon, smallIcon: icon, cursor: cursor, background: 6}
	class.size = uint32(unsafe.Sizeof(class))
	if atom, _, e := user.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&class))); atom == 0 {
		return e
	}
	work := rect{0, 0, 1280, 800}
	user.NewProc("SystemParametersInfoW").Call(48, 0, uintptr(unsafe.Pointer(&work)), 0)
	dx, dy := (work.right-work.left)/24, (work.bottom-work.top)/24
	hwnd, _, err := user.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(class.name)), uintptr(unsafe.Pointer(wide(title))), 0x02cf0000,
		uintptr(work.left+dx), uintptr(work.top+dy), uintptr(work.right-work.left-2*dx), uintptr(work.bottom-work.top-2*dy), 0, 0, inst, 0)
	if hwnd == 0 {
		return err
	}

	view = edge.NewChromium()
	view.DataPath = profile
	view.AdditionalBrowserArgs = []string{"--disable-background-networking"}
	view.SetErrorCallback(showError)
	if !view.Embed(hwnd) || view.GetController() == nil {
		return errors.New("יצירת חלון התוכנה נכשלה.")
	}
	s, err := view.GetSettings()
	if err != nil {
		return err
	}
	_ = s.PutIsStatusBarEnabled(false)
	_ = s.PutAreDevToolsEnabled(false)
	_ = s.PutAreHostObjectsAllowed(false)
	_ = s.PutAreBrowserAcceleratorKeysEnabled(false)
	s.Release()
	enableWebViewMemoryTarget()
	ready = true
	view.Resize()
	view.Navigate(address)
	user.NewProc("ShowWindow").Call(hwnd, 1)
	user.NewProc("UpdateWindow").Call(hwnd)
	var msg message
	for {
		n, _, e := getMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(n) == -1 {
			return e
		}
		if n == 0 {
			return nil
		}
		translate.Call(uintptr(unsafe.Pointer(&msg)))
		dispatch.Call(uintptr(unsafe.Pointer(&msg)))
	}
}

func lockPack(f *os.File) error {
	// Reserve a byte beyond the data rather than locking existing read ranges.
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{OffsetHigh: 0x7ffffffe})
}

// Leave space for the WebView and other applications. A table that would
// exceed this process-wide allowance stays on the paged reader.
func init() {
	var mem struct {
		Size, Load  uint32
		Total, Free uint64
		Other       [5]uint64
	}
	mem.Size = uint32(unsafe.Sizeof(mem))
	if ok, _, _ := kernel.NewProc("GlobalMemoryStatusEx").Call(uintptr(unsafe.Pointer(&mem))); ok != 0 {
		// The shared catalog replaces multiple worker caches. Reserve no more
		// than a sixth of installed RAM and a third of currently free RAM.
		nativeBudget = min(nativeBudget, int64(mem.Total/6), int64(mem.Free/3))
	}
}
