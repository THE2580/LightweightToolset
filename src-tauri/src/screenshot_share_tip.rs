//! 截图快捷互传的「询问」浮窗：无焦点小卡片，点击即发送到绑定设备。
//!
//! 外观与动画对齐「快捷键提示」浮窗：浅色圆角卡片 + 主色强调 + 从下往上滑入，
//! 不抢焦点、不进任务栏；点击卡片发送，8 秒后自动淡出。

use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateFontW, CreatePen, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint,
    FillRect, GetStockObject, Rectangle, RoundRect, SelectObject, SetBkMode, SetTextColor,
    CreateRoundRectRgn, LineTo, MoveToEx, Polygon, SetWindowRgn, UpdateWindow,
    DT_LEFT, DT_RIGHT, DT_SINGLELINE, DT_VCENTER,
    FONT_CHARSET, FONT_CLIP_PRECISION, FONT_OUTPUT_PRECISION, FONT_QUALITY, FW_SEMIBOLD,
    NULL_BRUSH, NULL_PEN, PAINTSTRUCT, PS_SOLID, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForSystem, GetDpiForWindow};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect, GetMessageW,
    KillTimer, PostMessageW, PostQuitMessage, RegisterClassExW, SetLayeredWindowAttributes,
    SetTimer, SetWindowPos, ShowWindow, SystemParametersInfoW, TranslateMessage, HWND_TOPMOST,
    LWA_ALPHA, MSG, SPI_GETWORKAREA, SW_SHOWNOACTIVATE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE, WM_DESTROY, WM_LBUTTONUP, WM_PAINT, WM_TIMER,
    WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

const CLASS_NAME: &str = "LwtScreenshotShareTip";
const TIMER_ANIM: usize = 1;
const TICK_MS: u32 = 8;
const ENTER_MS: f32 = 200.0;
const HOLD_MS: f32 = 8000.0;
const EXIT_MS: f32 = 250.0;
const SLIDE_PX: f32 = 40.0;
/// 卡片主题色（浅蓝）。
const ACCENT: u32 = 0x00F78E5B; // #5B8EF7，COLORREF 为 0x00BBGGRR

static TIP_HWND: AtomicIsize = AtomicIsize::new(0);
static TIP_PAYLOAD: Mutex<Option<(String, String)>> = Mutex::new(None);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Entering,
    Holding,
    Exiting,
}

struct Anim {
    phase: Phase,
    started: Instant,
    base_x: i32,
    base_y: i32,
    width: i32,
    height: i32,
}

static ANIM: Mutex<Option<Anim>> = Mutex::new(None);

/// 显示询问卡片（可重复调用：会替换上一张）。
pub fn show(device_name: &str, path: &str) {
    if let Ok(mut slot) = TIP_PAYLOAD.lock() {
        *slot = Some((device_name.to_owned(), path.to_owned()));
    }
    let previous = TIP_HWND.load(Ordering::SeqCst);
    if previous != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(previous as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
    std::thread::spawn(|| unsafe {
        run_window();
    });
}

unsafe fn run_window() {
    let Ok(instance) = GetModuleHandleW(None) else {
        return;
    };
    let class_name = wide(CLASS_NAME);
    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        lpfnWndProc: Some(wndproc),
        hInstance: instance.into(),
        lpszClassName: PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    if RegisterClassExW(&wc) == 0
        && windows::Win32::Foundation::GetLastError()
            != windows::Win32::Foundation::ERROR_CLASS_ALREADY_EXISTS
    {
        return;
    }
    let scale = GetDpiForSystem() as f32 / 96.0;
    let width = (320.0 * scale).round() as i32;
    let height = (84.0 * scale).round() as i32;
    let hwnd = CreateWindowExW(
        WINDOW_EX_STYLE(
            WS_EX_TOPMOST.0
                | WS_EX_TOOLWINDOW.0
                | WS_EX_NOACTIVATE.0
                | WS_EX_LAYERED.0,
        ),
        PCWSTR(class_name.as_ptr()),
        w!("Screenshot share tip"),
        WINDOW_STYLE(WS_POPUP.0),
        0,
        0,
        width,
        height,
        None,
        None,
        Some(instance.into()),
        None,
    );
    let Ok(hwnd) = hwnd else {
        return;
    };
    TIP_HWND.store(hwnd.0 as isize, Ordering::SeqCst);

    let region = CreateRoundRectRgn(
        0,
        0,
        width + 1,
        height + 1,
        (18.0 * scale) as i32,
        (18.0 * scale) as i32,
    );
    let _ = SetWindowRgn(hwnd, Some(region), true);
    let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 0, LWA_ALPHA);

    let mut work: RECT = std::mem::zeroed();
    let _ = SystemParametersInfoW(
        SPI_GETWORKAREA,
        0,
        Some(&mut work as *mut _ as *mut core::ffi::c_void),
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
    );
    let base_x = work.right - width - (20.0 * scale) as i32;
    let base_y = work.bottom - height - (20.0 * scale) as i32;
    if let Ok(mut slot) = ANIM.lock() {
        *slot = Some(Anim {
            phase: Phase::Entering,
            started: Instant::now(),
            base_x,
            base_y,
            width,
            height,
        });
    }
    let _ = SetWindowPos(
        hwnd,
        Some(HWND_TOPMOST),
        base_x + (SLIDE_PX * scale) as i32,
        base_y,
        width,
        height,
        windows::Win32::UI::WindowsAndMessaging::SWP_NOACTIVATE,
    );
    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    let _ = UpdateWindow(hwnd);
    let _ = SetTimer(Some(hwnd), TIMER_ANIM, TICK_MS, None);

    let mut msg = MSG::default();
    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    TIP_HWND.store(0, Ordering::SeqCst);
}

fn payload() -> Option<(String, String)> {
    TIP_PAYLOAD.lock().ok().and_then(|slot| slot.clone())
}

fn anim_snapshot() -> Option<(Phase, f32, i32, i32, i32, i32)> {
    let guard = ANIM.lock().ok()?;
    let anim = guard.as_ref()?;
    let elapsed = anim.started.elapsed().as_secs_f32() * 1000.0;
    Some((anim.phase, elapsed, anim.base_x, anim.base_y, anim.width, anim.height))
}

fn set_phase(phase: Phase) {
    if let Ok(mut slot) = ANIM.lock() {
        if let Some(anim) = slot.as_mut() {
            anim.phase = phase;
            anim.started = Instant::now();
        }
    }
}

unsafe fn tick(hwnd: HWND) {
    let Some((phase, elapsed, base_x, base_y, width, height)) = anim_snapshot() else {
        return;
    };
    let scale = GetDpiForSystem() as f32 / 96.0;
    match phase {
        Phase::Entering => {
            let raw = (elapsed / ENTER_MS).clamp(0.0, 1.0);
            let p = 1.0 - (1.0 - raw).powi(3);
            let alpha = (p * 255.0) as u8;
            let offset = ((1.0 - p) * SLIDE_PX * scale) as i32;
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                base_x + offset,
                base_y,
                width,
                height,
                windows::Win32::UI::WindowsAndMessaging::SWP_NOACTIVATE,
            );
            if p >= 1.0 {
                set_phase(Phase::Holding);
            }
        }
        Phase::Holding => {
            if elapsed >= HOLD_MS {
                set_phase(Phase::Exiting);
            }
        }
        Phase::Exiting => {
            let p = (elapsed / EXIT_MS).clamp(0.0, 1.0);
            let alpha = ((1.0 - p) * 255.0) as u8;
            let offset = (p * SLIDE_PX * scale) as i32;
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), alpha, LWA_ALPHA);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                base_x + offset,
                base_y,
                width,
                height,
                windows::Win32::UI::WindowsAndMessaging::SWP_NOACTIVATE,
            );
            if p >= 1.0 {
                let _ = DestroyWindow(hwnd);
            }
        }
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_PAINT => {
            paint(hwnd);
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            if let Some((_device, path)) = payload() {
                let _ = crate::lan_share::send_screenshot_file_to_bound_device(&path);
            }
            set_phase(Phase::Exiting);
            LRESULT(0)
        }
        WM_TIMER => {
            if wparam.0 == TIMER_ANIM {
                tick(hwnd);
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            let _ = KillTimer(Some(hwnd), TIMER_ANIM);
            let _ = DestroyWindow(hwnd);
            LRESULT(0)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe fn paint(hwnd: HWND) {
    let mut ps: PAINTSTRUCT = std::mem::zeroed();
    let hdc = BeginPaint(hwnd, &mut ps);
    let mut client: RECT = std::mem::zeroed();
    let _ = GetClientRect(hwnd, &mut client);
    let w = (client.right - client.left).max(1);
    let h = (client.bottom - client.top).max(1);
    let s = GetDpiForWindow(hwnd) as f32 / 96.0;

    let bg = CreateSolidBrush(COLORREF(0x00FFFFFF));
    let mut rect = RECT { left: 0, top: 0, right: w, bottom: h };
    FillRect(hdc, &rect, bg);
    let _ = DeleteObject(bg.into());
    let border = CreatePen(PS_SOLID, 1, COLORREF(0x00F0E8E2));
    let old_pen = SelectObject(hdc, border.into());
    let old_brush = SelectObject(hdc, GetStockObject(NULL_BRUSH));
    let _ = Rectangle(hdc, 0, 0, w, h);
    SelectObject(hdc, old_pen);
    SelectObject(hdc, old_brush);
    let _ = DeleteObject(border.into());

    // 左侧主色竖条。
    let bar = CreateSolidBrush(COLORREF(ACCENT));
    let mut bar_rect = RECT { left: 0, top: 0, right: (4.0 * s) as i32, bottom: h };
    FillRect(hdc, &bar_rect, bar);
    let _ = DeleteObject(bar.into());

    let pad = (14.0 * s) as i32;
    let icon = (50.0 * s) as i32;
    let icon_x = pad;
    let icon_y = (h - icon) / 2;

    // 图标底（浅蓝圆角方块）。
    let icon_bg = CreateSolidBrush(COLORREF(0x00FFF1E8));
    let old_icon_pen = SelectObject(hdc, GetStockObject(NULL_PEN));
    let old_icon_brush = SelectObject(hdc, icon_bg.into());
    let _ = RoundRect(
        hdc,
        icon_x,
        icon_y,
        icon_x + icon,
        icon_y + icon,
        (14.0 * s) as i32,
        (14.0 * s) as i32,
    );
    SelectObject(hdc, old_icon_pen);
    SelectObject(hdc, old_icon_brush);
    let _ = DeleteObject(icon_bg.into());

    // 蓝色双向箭头。
    let cx = icon_x + icon / 2;
    let cy = icon_y + icon / 2;
    let aw = (icon as f32 * 0.26) as i32;
    let ah = (icon as f32 * 0.12) as i32;
    let arrow_pen = CreatePen(PS_SOLID, (3.2 * s) as i32, COLORREF(ACCENT));
    let old_arrow_pen = SelectObject(hdc, arrow_pen.into());
    let arrow_brush = CreateSolidBrush(COLORREF(ACCENT));
    let old_arrow_brush = SelectObject(hdc, arrow_brush.into());
    // 上箭头向右
    let top_y = cy - (icon as f32 * 0.14) as i32;
    let bottom_y = cy + (icon as f32 * 0.14) as i32;
    let left_x = cx - aw;
    let right_x = cx + aw;
    let mut line = windows::Win32::Foundation::POINT { x: left_x, y: top_y };
    let _ = windows::Win32::Graphics::Gdi::MoveToEx(hdc, line.x, line.y, None);
    let _ = windows::Win32::Graphics::Gdi::LineTo(hdc, right_x - ah, top_y);
    windows::Win32::Graphics::Gdi::Polygon(
        hdc,
        &[
            windows::Win32::Foundation::POINT { x: right_x - ah, y: top_y - ah },
            windows::Win32::Foundation::POINT { x: right_x, y: top_y },
            windows::Win32::Foundation::POINT { x: right_x - ah, y: top_y + ah },
        ],
    );
    // 下箭头向左
    let mut line2 = windows::Win32::Foundation::POINT { x: right_x, y: bottom_y };
    let _ = windows::Win32::Graphics::Gdi::MoveToEx(hdc, line2.x, line2.y, None);
    let _ = windows::Win32::Graphics::Gdi::LineTo(hdc, left_x + ah, bottom_y);
    windows::Win32::Graphics::Gdi::Polygon(
        hdc,
        &[
            windows::Win32::Foundation::POINT { x: left_x + ah, y: bottom_y - ah },
            windows::Win32::Foundation::POINT { x: left_x, y: bottom_y },
            windows::Win32::Foundation::POINT { x: left_x + ah, y: bottom_y + ah },
        ],
    );
    SelectObject(hdc, old_arrow_pen);
    SelectObject(hdc, old_arrow_brush);
    let _ = DeleteObject(arrow_pen.into());
    let _ = DeleteObject(arrow_brush.into());

    let device = payload().map(|(name, _)| name).unwrap_or_default();
    let text_x = icon_x + icon + (10.0 * s) as i32;
    let right = w - pad;
    SetBkMode(hdc, TRANSPARENT);

    let title_font = CreateFontW(
        -((18.0 * s) as i32), 0, 0, 0, FW_SEMIBOLD.0 as i32,
        0u32, 0u32, 0u32,
        FONT_CHARSET(1), FONT_OUTPUT_PRECISION(0), FONT_CLIP_PRECISION(0), FONT_QUALITY(0),
        0u32, w!("Microsoft YaHei"),
    );
    let body_font = CreateFontW(
        -((15.0 * s) as i32), 0, 0, 0, 400,
        0u32, 0u32, 0u32,
        FONT_CHARSET(1), FONT_OUTPUT_PRECISION(0), FONT_CLIP_PRECISION(0), FONT_QUALITY(0),
        0u32, w!("Microsoft YaHei"),
    );
    let tag_font = CreateFontW(
        -((13.0 * s) as i32), 0, 0, 0, 600,
        0u32, 0u32, 0u32,
        FONT_CHARSET(1), FONT_OUTPUT_PRECISION(0), FONT_CLIP_PRECISION(0), FONT_QUALITY(0),
        0u32, w!("Microsoft YaHei"),
    );

    let old_font = SelectObject(hdc, title_font.into());
    SetTextColor(hdc, COLORREF(0x00202020));
    let mut title_rect = RECT {
        left: text_x,
        top: (h as f32 * 0.14) as i32,
        right: right,
        bottom: (h as f32 * 0.52) as i32,
    };
    let mut title = wide("截图已就绪");
    DrawTextW(hdc, &mut title, &mut title_rect, DT_LEFT | DT_SINGLELINE | DT_VCENTER);

    SelectObject(hdc, body_font.into());
    SetTextColor(hdc, COLORREF(0x00555555));
    let mut subtitle_rect = RECT {
        left: text_x,
        top: (h as f32 * 0.50) as i32,
        right: (right - (58.0 * s) as i32).max(text_x),
        bottom: (h as f32 * 0.88) as i32,
    };
    let mut subtitle = wide(&format!("点击发送到 {device}"));
    DrawTextW(hdc, &mut subtitle, &mut subtitle_rect, DT_LEFT | DT_SINGLELINE | DT_VCENTER);

    // 右侧「发送 →」提示（主色），填满留白。
    SelectObject(hdc, tag_font.into());
    SetTextColor(hdc, COLORREF(ACCENT));
    let mut tag_rect = RECT {
        left: right - (52.0 * s) as i32,
        top: (h as f32 * 0.50) as i32,
        right: right,
        bottom: (h as f32 * 0.88) as i32,
    };
    let mut tag = wide("发送 →");
    DrawTextW(hdc, &mut tag, &mut tag_rect, DT_RIGHT | DT_SINGLELINE | DT_VCENTER);

    SelectObject(hdc, old_font);
    let _ = DeleteObject(title_font.into());
    let _ = DeleteObject(body_font.into());
    let _ = DeleteObject(tag_font.into());
    let _ = EndPaint(hwnd, &ps);
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
