//! 贴图窗口：把一张图钉在屏幕上。
//!
//! 覆盖层的「贴图」按钮与贴图快捷键都走这里：置顶、可拖动、拖边/角缩放、
//! 滚轮缩放、锁定、鼠标穿透，关闭时可确认，并且可以重新贴出上一次关闭的贴图。
//!
//! 窗口全部由同一条常驻线程（`screenshot-pin`）创建与维护，指令通过 channel 投递，
//! 这样多个贴图窗口共享一个消息循环，覆盖层销毁后贴图仍然存在。

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, AtomicUsize, Ordering};
use std::ffi::c_void;
use std::sync::{mpsc, Arc, Mutex, OnceLock};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetSaveFileNameW, OFN_EXPLORER, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};
use windows_sys::Win32::UI::Controls::{DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_SELECTED, WM_MOUSELEAVE};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::Input::Ime::{
    ImmAssociateContext, ImmGetCompositionStringW, ImmGetContext, ImmReleaseContext,
    ImmSetCandidateWindow, ImmSetCompositionWindow, CANDIDATEFORM, COMPOSITIONFORM,
    CFS_CANDIDATEPOS, CFS_POINT,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, ReleaseCapture, SetCapture, SetFocus, TrackMouseEvent, VK_BACK, VK_C, VK_CONTROL,
    VK_ESCAPE, VK_RETURN, VK_Y, VK_Z, TME_LEAVE, TRACKMOUSEEVENT,
};
use windows_sys::Win32::System::Ole::{OleInitialize, OleUninitialize, DROPEFFECT_COPY};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use super::annotation::{self, text_extent, Shape};
use super::dib::Surface;
use super::ocr;
use super::toolbar;

/// 一张贴图的像素（自顶向下 BGRA）。底部朝上的版本按需生成，不再常驻内存。
#[derive(Clone)]
pub(crate) struct PinImage {
    pub(crate) width: i32,
    pub(crate) height: i32,
    pub(crate) top_down: Vec<u8>,
}

/// 自顶向下 → 自下而上（CF_DIB 需要），只在复制剪贴板时临时生成。
pub(crate) fn flip_rows(top_down: &[u8], width: i32, height: i32) -> Vec<u8> {
    let stride = (width * 4) as usize;
    let mut bottom_up = vec![0u8; stride * height as usize];
    for row in 0..height as usize {
        let src = (height as usize - 1 - row) * stride;
        bottom_up[row * stride..(row + 1) * stride].copy_from_slice(&top_down[src..src + stride]);
    }
    bottom_up
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PinLock {
    /// 不锁定：可拖动、可缩放。
    None,
    /// 锁定位置：不能拖动，可以缩放。
    Position,
    /// 全部锁定：既不能拖动也不能缩放。
    All,
}

impl PinLock {
    pub(crate) fn parse(value: &str) -> Self {
        match value {
            "position" => Self::Position,
            "all" => Self::All,
            _ => Self::None,
        }
    }

    fn allows_move(self) -> bool {
        self == Self::None
    }

    fn allows_resize(self) -> bool {
        self != Self::All
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum DoubleClick {
    Close,
    Copy,
    None,
}

impl DoubleClick {
    pub(crate) fn parse(value: &str) -> Self {
        match value {
            "close" => Self::Close,
            "copy" => Self::Copy,
            _ => Self::None,
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct PinOptions {
    pub(crate) shadow: bool,
    pub(crate) confirm_close: bool,
    pub(crate) double_click: DoubleClick,
    pub(crate) lock: PinLock,
}

impl Default for PinOptions {
    fn default() -> Self {
        Self {
            shadow: true,
            confirm_close: false,
            double_click: DoubleClick::None,
            lock: PinLock::None,
        }
    }
}

/// 全局「划词即复制」开关：右键菜单与工具页共用，写入设置时同步这里。
static AUTO_COPY_TEXT: AtomicUsize = AtomicUsize::new(0);

/// 由设置写入/工具页调用：同步全局开关（新贴图与已存在的贴图都按它走）。
pub(crate) fn set_auto_copy_text(enabled: bool) {
    AUTO_COPY_TEXT.store(usize::from(enabled), Ordering::SeqCst);
}

fn auto_copy_text() -> bool {
    AUTO_COPY_TEXT.load(Ordering::SeqCst) != 0
}

/// 右键菜单改「划词即复制」时写回设置的回调（启动时由 lib.rs 注入）。
static PERSIST_AUTO_COPY: Mutex<Option<Box<dyn Fn(bool) + Send + Sync>>> = Mutex::new(None);

pub(crate) fn set_auto_copy_persist(callback: impl Fn(bool) + Send + Sync + 'static) {
    if let Ok(mut slot) = PERSIST_AUTO_COPY.lock() {
        *slot = Some(Box::new(callback));
    }
}

fn persist_auto_copy(enabled: bool) {
    if let Ok(slot) = PERSIST_AUTO_COPY.lock() {
        if let Some(callback) = slot.as_ref() {
            callback(enabled);
        }
    }
}

/// 贴图窗口类：阴影由独立的分层窗口绘制，不再用系统 CS_DROPSHADOW。
const CLASS_PIN: &str = "LightweightToolsetPin";
const WM_PIN_COMMAND: u32 = WM_APP + 1;
/// 后台 OCR 线程回传识别结果（`LPARAM` 是 `Box<OcrOutcome>`）。
const WM_PIN_OCR: u32 = WM_APP + 3;
const TIMER_ZOOM: usize = 1;
const TIMER_GLOW: usize = 2;
const TIMER_CARET: usize = 3;
const TIMER_HINT: usize = 4;
/// 阴影外扩宽度（像素）。阴影由独立的分层窗口绘制，不占贴图窗口的客户区。
const SHADOW_MARGIN: i32 = 16;
/// 首次出现时的泛光时长（毫秒）。
const GLOW_MS: u32 = 520;
const SHADOW_BLUE: (u8, u8, u8) = (0x4F, 0xA8, 0xFF);
/// 锁定态（焦点）用金色，和 PixPin 一致：一眼能看出「这张图被锁了」。
const SHADOW_GOLD: (u8, u8, u8) = (0xF2, 0xC1, 0x4E);
const SHADOW_GRAY: (u8, u8, u8) = (0x8A, 0x8A, 0x8A);

/// 阴影色调：失焦灰、未锁定焦点蓝、已锁定焦点金。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ShadowTone {
    Gray = 0,
    Blue = 1,
    Gold = 2,
}

impl ShadowTone {
    fn color(self) -> (u8, u8, u8) {
        match self {
            Self::Gray => SHADOW_GRAY,
            Self::Blue => SHADOW_BLUE,
            Self::Gold => SHADOW_GOLD,
        }
    }
}

/// 按「是否激活 / 是否锁定」决定色调：没激活一律灰，激活时锁定为金、否则蓝。
fn shadow_tone(focused: bool, glowing: bool, locked: bool) -> ShadowTone {
    if !(focused || glowing) {
        ShadowTone::Gray
    } else if locked {
        ShadowTone::Gold
    } else {
        ShadowTone::Blue
    }
}
/// 文本选中高亮的底色（RGB）。
const TEXT_SELECT_COLOR: (u8, u8, u8) = (0x2F, 0x7C, 0xFF);
const SHADOW_CLASS: &str = "LightweightToolsetPinShadowFrame\0";

// 右键菜单命令 id。
const MENU_SELECT_ALL_TEXT: usize = 1;
const MENU_TEXT_SELECTABLE: usize = 2;
const MENU_AUTO_COPY_TEXT: usize = 3;
const MENU_ROTATE_LEFT: usize = 10;
const MENU_ROTATE_RIGHT: usize = 11;
const MENU_FLIP_H: usize = 12;
const MENU_FLIP_V: usize = 13;
const MENU_RESET_PROCESS: usize = 14;
const MENU_COPY_IMAGE: usize = 20;
const MENU_SAVE_AS: usize = 21;
const MENU_SEND_BOUND: usize = 22;
const MENU_ANNOTATE: usize = 30;
const MENU_HIDE_ANNOTATION: usize = 31;
const MENU_SHADOW: usize = 40;
const MENU_LOCK: usize = 41;
const MENU_CLOSE: usize = 50;
const ZOOM_MIN: f32 = 0.1;
const ZOOM_MAX: f32 = 8.0;
const EDGE: i32 = 6;
const MIN_SIDE: i32 = 16;

/// 所有贴图窗口句柄，供「关闭全部 / 隐藏显示 / 鼠标穿透」使用。
static PINS: Mutex<Vec<isize>> = Mutex::new(Vec::new());
/// 最近关闭的贴图（重贴用），保存图片与关闭前的位置尺寸。
static LAST_CLOSED: Mutex<VecDeque<(Arc<PinImage>, RECT)>> = Mutex::new(VecDeque::new());
/// 全部贴图窗口是否处于隐藏状态。
static HIDDEN: AtomicUsize = AtomicUsize::new(0);
/// 鼠标穿透状态。
static PASSTHROUGH: AtomicUsize = AtomicUsize::new(0);
/// 贴图线程 id，用于唤醒消息循环。
static HOST_THREAD: AtomicUsize = AtomicUsize::new(0);
static HOST_SENDER: OnceLock<mpsc::Sender<PinCommand>> = OnceLock::new();
static PIN_HWND: AtomicIsize = AtomicIsize::new(0);

enum PinCommand {
    Create {
        image: Arc<PinImage>,
        rect: RECT,
        options: PinOptions,
    },
    CloseAll,
    ToggleVisible,
    TogglePassthrough,
}

struct Drag {
    /// 屏幕坐标下的初始窗口矩形。
    start_rect: RECT,
    /// 鼠标按下时的屏幕坐标。
    start_point: POINT,
    /// 缩放的边：1 左 2 右 4 上 8 下，0 表示拖动移动。
    edges: u32,
}

/// OCR 文本层的状态：贴图关闭前不再重复识别，图像换了才回到 `Idle`。
enum OcrLayer {
    /// 还没识别过。
    Idle,
    /// 后台线程正在识别。
    Running,
    /// 识别完成，词与包围盒都在这份结果里。
    Ready(Arc<ocr::Text>),
    /// 识别失败（无语言包、图太大等），下一次请求会重新尝试。
    Failed,
}

/// 后台识别线程回传给窗口的结果。
struct OcrOutcome {
    /// 请求号：旧请求回来时直接丢弃。
    seq: u32,
    result: Result<ocr::Text, String>,
}

struct PinState {
    /// 贴图窗口的 DIB 段：既是绘制源，也是编码 PNG / 写剪贴板时的唯一像素源。
    surface: Surface,
    /// 未经旋转/翻转的原始图，「重置所有处理」用（与调用方共享，不额外拷一份）。
    original: Arc<PinImage>,
    zoom: f32,
    lock: PinLock,
    confirm: bool,
    /// 「关闭所有贴图」已经统一确认过：避免逐张再问一遍。
    close_confirmed: std::sync::atomic::AtomicBool,
    double_click: DoubleClick,
    drag: Option<Drag>,
    zoom_until: u32,
    /// 阴影：PixPin 同款三态（出现泛光 / 焦点淡蓝 / 失焦灰）。
    shadow: Option<PinShadow>,
    shadow_enabled: bool,
    focused: bool,
    glow_until: u32,
    /// 最近一次绘制的阴影参数，避免拖动时无谓重建位图。
    shadow_key: (i32, i32, i32, i32),
    /// 超级拖放结束后的短暂时间窗：拖放用 Esc 取消时不要让窗口一起关掉。
    escape_guard: u32,
    /// 标注模式。
    annotating: bool,
    annotations_hidden: bool,
    doc: annotation::Document,
    /// 已落下的草稿顶点（图像坐标）；折线是已点下的折点，其它工具只有起点。
    draft: Vec<(i32, i32)>,
    /// 草稿当前光标点（图像坐标），预览与收尾都用它。
    draft_cursor: Option<(i32, i32)>,
    /// 工具栏：分组记住上次选的形状，二级栏与下拉的开合状态。
    picks: toolbar::Picks,
    style_open: bool,
    line_menu_open: bool,
    arrow_menu_open: bool,
    delete_mode: bool,
    /// 客户区坐标下的光标位置，工具栏悬停高亮用。
    cursor: Option<(i32, i32)>,
    /// 已落图标注的缓存位图（图像分辨率），只在标注内容变化时重画。
    items_surface: Option<Surface>,
    /// 草稿合成缓存（图像分辨率），拖动时复用。
    composite: Option<Surface>,
    /// 已落图标注需要重画（composite 不再代表当前标注）。
    annot_dirty: bool,
    /// 上一帧草稿在客户区占的区域，用于只刷新「旧草稿 ∪ 新草稿」。
    draft_rect: Option<RECT>,
    /// 文字标注的内联编辑状态（图像坐标原点）。
    editing: Option<PinTextEdit>,
    /// 光标闪烁开关。
    caret_on: bool,
    /// 创建窗口时解绑下来的输入法上下文，进入文字编辑时再挂回去。
    ime_context: isize,
    /// 贴在贴图窗口外侧的标注工具栏小窗。
    toolbar: Option<HWND>,
    /// 工具栏位图缓存（分层窗口重绘时复用，避免每次分配）。
    toolbar_surface: Option<Surface>,
    /// 当前悬停的工具栏动作：不变时不重绘。
    toolbar_hover: Option<toolbar::Action>,
    /// OCR 文本层：右键「文本可选择」「选择所有文本」用。
    ocr: OcrLayer,
    /// 递增的识别请求号，用来丢弃过期结果。
    ocr_seq: u32,
    /// 这次识别完是否顺手复制全文（「选择所有文本」在识别中等结果）。
    ocr_copy_all: bool,
    /// 「文本可选择」是否勾选。
    text_select: bool,
    /// 文本选择拖动起点（图像坐标）。
    text_drag: Option<(i32, i32)>,
    /// 拖动起点落在哪个词上（词下标，按阅读顺序）。
    text_anchor: Option<usize>,
    /// 当前选中的词下标，按阅读顺序升序。
    text_sel: Vec<usize>,
    /// 文本高亮合成层（图像分辨率）：底图 + 蓝色选区。
    /// 选区画进离屏位图再整体贴屏，避免每帧在窗口 DC 上叠透明度导致闪烁。
    text_overlay: Option<Surface>,
    /// 上一帧高亮在客户区占的矩形，用来只刷新「旧选区 ∪ 新选区」。
    text_rect: Option<RECT>,
    /// 窗口上的临时提示（文案 + 过期时间），OCR 进度与复制结果用。
    hint: Option<(String, u32)>,
}

/// 贴在贴图窗口正下方的一层分层阴影窗口。
struct PinShadow {
    hwnd: HWND,
    surface: Option<Surface>,
    size: (i32, i32),
}

/// 距离四边小于 `EDGE` 时返回缩放位掩码，否则返回 0（可拖动区域）。
fn hit_edges(width: i32, height: i32, x: i32, y: i32) -> u32 {
    let mut edges = 0;
    if x < EDGE {
        edges |= 1;
    }
    if x >= width - EDGE {
        edges |= 2;
    }
    if y < EDGE {
        edges |= 4;
    }
    if y >= height - EDGE {
        edges |= 8;
    }
    edges
}

/// 按被拖的边重算矩形，允许拖过对边（翻转），并保证最小尺寸。
fn resize_rect(start: RECT, edges: u32, dx: i32, dy: i32) -> RECT {
    let mut rect = start;
    if edges & 1 != 0 {
        rect.left = start.left + dx;
    }
    if edges & 2 != 0 {
        rect.right = start.right + dx;
    }
    if edges & 4 != 0 {
        rect.top = start.top + dy;
    }
    if edges & 8 != 0 {
        rect.bottom = start.bottom + dy;
    }
    // 拖过对边后交换两端，矩形跟着翻转而不是塌成一条线。
    if rect.right < rect.left {
        std::mem::swap(&mut rect.left, &mut rect.right);
    }
    if rect.bottom < rect.top {
        std::mem::swap(&mut rect.top, &mut rect.bottom);
    }
    // 最小尺寸只在各自方向上夹住，避免翻转后又缩回去。
    if rect.right - rect.left < MIN_SIDE {
        if edges & 1 != 0 {
            rect.left = rect.right - MIN_SIDE;
        } else {
            rect.right = rect.left + MIN_SIDE;
        }
    }
    if rect.bottom - rect.top < MIN_SIDE {
        if edges & 4 != 0 {
            rect.top = rect.bottom - MIN_SIDE;
        } else {
            rect.bottom = rect.top + MIN_SIDE;
        }
    }
    rect
}

fn wheel_zoom(current: f32, delta: i32) -> f32 {
    let steps = delta as f32 / 120.0;
    let next = current * 1.1f32.powf(steps);
    next.clamp(ZOOM_MIN, ZOOM_MAX)
}

fn widen(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn host() -> Option<&'static mpsc::Sender<PinCommand>> {
    if let Some(sender) = HOST_SENDER.get() {
        return Some(sender);
    }
    let (tx, rx) = mpsc::channel::<PinCommand>();
    let (ready_tx, ready_rx) = mpsc::channel::<usize>();
    let spawned = std::thread::Builder::new()
        .name("screenshot-pin".to_owned())
        .spawn(move || unsafe {
            HOST_THREAD.store(GetCurrentThreadId() as usize, Ordering::SeqCst);
            // 超级拖放走 OLE 拖放，线程必须 OleInitialize（只 CoInitializeEx 会拿到 CO_E_NOTINITIALIZED）。
            let ole = OleInitialize(std::ptr::null());
            dbg_log(&format!("pin_thread.ole_init hr=0x{:08X}", ole as u32));
            let _ = ready_tx.send(GetCurrentThreadId() as usize);
            register_class(CLASS_PIN);
            register_shadow_class();
            register_ghost_class();
            register_toolbar_class();

            let mut msg: MSG = std::mem::zeroed();
            loop {
                let got = GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0);
                if got <= 0 {
                    break;
                }
                if msg.hwnd.is_null() && msg.message == WM_PIN_COMMAND {
                    drain(&rx);
                    continue;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            OleUninitialize();
        })
        .is_ok();
    if !spawned {
        return None;
    }
    // 线程 id 先拿到，之后投递指令时唤醒才一定有效。
    ready_rx.recv().ok()?;
    let _ = HOST_SENDER.set(tx);
    HOST_SENDER.get()
}

unsafe fn register_class(name: &str) {
    // 类名要活到 RegisterClassW 返回之后再释放，这里由 owned 持有。
    let owned = widen(name);
    let wc = WNDCLASSW {
        style: CS_DBLCLKS,
        lpfnWndProc: Some(wndproc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: GetModuleHandleW(std::ptr::null()),
        hIcon: std::ptr::null_mut(),
        hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
        hbrBackground: std::ptr::null_mut(),
        lpszMenuName: std::ptr::null(),
        lpszClassName: owned.as_ptr(),
    };
    RegisterClassW(&wc);
}

fn send(command: PinCommand) -> bool {
    let Some(sender) = host() else {
        return false;
    };
    if sender.send(command).is_err() {
        return false;
    }
    let thread = HOST_THREAD.load(Ordering::SeqCst);
    unsafe {
        PostThreadMessageW(thread as u32, WM_PIN_COMMAND, 0, 0);
    }
    true
}

unsafe fn drain(rx: &mpsc::Receiver<PinCommand>) {
    while let Ok(command) = rx.try_recv() {
        match command {
            PinCommand::Create {
                image,
                rect,
                options,
            } => create_window(image, rect, options),
            PinCommand::CloseAll => {
                let mut total = 0usize;
                let mut need_confirm = false;
                let mut first: Option<HWND> = None;
                each_pin(|hwnd| {
                    total += 1;
                    if first.is_none() {
                        first = Some(hwnd);
                    }
                    if let Some(state) = state_of(hwnd) {
                        if (*state).confirm {
                            need_confirm = true;
                        }
                    }
                });
                if total == 0 {
                    continue;
                }
                if need_confirm && !first.is_some_and(|hwnd| confirm_close_all(hwnd)) {
                    continue;
                }
                // 统一确认通过：给每张贴图打标记，逐个关闭时不再单独询问。
                each_pin(|hwnd| {
                    if let Some(state) = state_of(hwnd) {
                        (*state).close_confirmed.store(true, Ordering::Relaxed);
                    }
                    PostMessageW(hwnd, WM_CLOSE, 0, 0);
                });
            }
            PinCommand::ToggleVisible => {
                // 没有贴图时不要翻转全局状态，否则新贴出来的第一张会继承"隐藏"。
                if PINS.lock().map(|pins| pins.is_empty()).unwrap_or(true) {
                    continue;
                }
                let hide = HIDDEN.load(Ordering::SeqCst) == 0;
                HIDDEN.store(if hide { 1 } else { 0 }, Ordering::SeqCst);
                each_pin(|hwnd| {
                    ShowWindow(hwnd, if hide { SW_HIDE } else { SW_SHOW });
                    if let Some(state) = state_of(hwnd) {
                        if let Some(shadow) = (*state).shadow.as_ref() {
                            ShowWindow(
                                shadow.hwnd,
                                if hide { SW_HIDE } else { SW_SHOWNOACTIVATE },
                            );
                        }
                    }
                });
            }
            PinCommand::TogglePassthrough => {
                // 同上：没有贴图时不翻转，避免新贴图一出生就是穿透状态（点不动）。
                if PINS.lock().map(|pins| pins.is_empty()).unwrap_or(true) {
                    continue;
                }
                let on = PASSTHROUGH.load(Ordering::SeqCst) == 0;
                PASSTHROUGH.store(if on { 1 } else { 0 }, Ordering::SeqCst);
                each_pin(|hwnd| set_passthrough(hwnd, on));
            }
        }
    }
}

unsafe fn each_pin(mut action: impl FnMut(HWND)) {
    let handles = PINS.lock().map(|pins| pins.clone()).unwrap_or_default();
    for hwnd in handles {
        action(hwnd as HWND);
    }
}

unsafe fn set_passthrough(hwnd: HWND, on: bool) {
    let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
    let next = if on {
        style | WS_EX_TRANSPARENT | WS_EX_LAYERED
    } else {
        style & !(WS_EX_TRANSPARENT | WS_EX_LAYERED)
    };
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next as isize);
}

unsafe fn create_window(image: Arc<PinImage>, rect: RECT, options: PinOptions) {
    let class = widen(CLASS_PIN);
    let title = widen("LightweightToolset Pin");
    let hinst = GetModuleHandleW(std::ptr::null());
    let hwnd = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
        class.as_ptr(),
        title.as_ptr(),
        // 不直接 WS_VISIBLE：贴图是「贴在屏幕上」而不是「切换过去」，
        // 创建时不能抢走当前前台窗口的焦点。
        WS_POPUP,
        rect.left,
        rect.top,
        (rect.right - rect.left).max(MIN_SIDE),
        (rect.bottom - rect.top).max(MIN_SIDE),
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        hinst,
        std::ptr::null_mut(),
    );
    if hwnd.is_null() {
        return;
    }
    let mut surface = match Surface::new(image.width, image.height) {
        Some(surface) => surface,
        None => {
            DestroyWindow(hwnd);
            return;
        }
    };
    // Surface 是负高度的自顶向下 DIB，行序与 top_down 一致；拷 bottom_up 会上下颠倒。
    surface.pixels_mut().copy_from_slice(&image.top_down);
    let state = Box::new(PinState {
        surface,
        original: Arc::clone(&image),
        zoom: 1.0,
        lock: options.lock,
        confirm: options.confirm_close,
        close_confirmed: std::sync::atomic::AtomicBool::new(false),
        double_click: options.double_click,
        drag: None,
        zoom_until: 0,
        shadow: None,
        shadow_enabled: options.shadow,
        focused: false,
        glow_until: GetTickCount() + GLOW_MS,
        shadow_key: (0, 0, -1, -1),
        escape_guard: 0,
        annotating: false,
        annotations_hidden: false,
        doc: annotation::Document::new(),
        draft: Vec::new(),
        draft_cursor: None,
        picks: toolbar::Picks::default(),
        style_open: false,
        line_menu_open: false,
        arrow_menu_open: false,
        delete_mode: false,
        cursor: None,
        items_surface: None,
        composite: None,
        annot_dirty: true,
        draft_rect: None,
        editing: None,
        caret_on: false,
        ime_context: 0,
        toolbar: None,
        toolbar_surface: None,
        toolbar_hover: None,
        ocr: OcrLayer::Idle,
        ocr_seq: 0,
        ocr_copy_all: false,
        text_select: true,
        text_drag: None,
        text_anchor: None,
        text_sel: Vec::new(),
        text_overlay: None,
        text_rect: None,
        hint: None,
    });
    let raw = Box::into_raw(state);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw as isize);
    // 默认解绑输入法（避免未编辑时按键被输入法吞掉），编辑文字时再挂回去。
    (*raw).ime_context = ImmAssociateContext(hwnd, std::ptr::null_mut()) as isize;
    if let Ok(mut pins) = PINS.lock() {
        pins.push(hwnd as isize);
    }
    if HIDDEN.load(Ordering::SeqCst) != 0 {
        ShowWindow(hwnd, SW_HIDE);
    } else {
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    if PASSTHROUGH.load(Ordering::SeqCst) != 0 {
        set_passthrough(hwnd, true);
    }
    PIN_HWND.store(hwnd as isize, Ordering::SeqCst);
    UpdateWindow(hwnd);
    // 阴影在贴图窗口之后建，才能稳定压在它下方；同时启动出现泛光。
    if let Some(state) = state_of(hwnd) {
        shadow_sync(hwnd, &mut *state);
        if (*state).shadow.is_some() {
            SetTimer(hwnd, TIMER_GLOW, 40, None);
        }
        // 贴图落图即预识别文本：识别完成前右键菜单只显示「正在检测文本」。
        ensure_ocr(hwnd, &mut *state, false, true);
    }
}

unsafe fn state_of(hwnd: HWND) -> Option<*mut PinState> {
    let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut PinState;
    if raw.is_null() {
        None
    } else {
        Some(raw)
    }
}

unsafe fn window_rect(hwnd: HWND) -> RECT {
    let mut rect: RECT = std::mem::zeroed();
    GetWindowRect(hwnd, &mut rect);
    rect
}

unsafe extern "system" fn shadow_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wp, lp)
}

unsafe fn register_shadow_class() {
    let owned = widen(SHADOW_CLASS);
    let wc = WNDCLASSW {
        style: 0,
        lpfnWndProc: Some(shadow_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: GetModuleHandleW(std::ptr::null()),
        hIcon: std::ptr::null_mut(),
        hCursor: std::ptr::null_mut(),
        hbrBackground: std::ptr::null_mut(),
        lpszMenuName: std::ptr::null(),
        lpszClassName: owned.as_ptr(),
    };
    RegisterClassW(&wc);
}

unsafe fn shadow_destroy(state: &mut PinState) {
    if let Some(shadow) = state.shadow.take() {
        if !shadow.hwnd.is_null() {
            DestroyWindow(shadow.hwnd);
        }
    }
    state.shadow_key = (0, 0, -1, -1);
}

/// 首次出现时的泛光强度：1.0 起步逐渐收回到稳定值。
fn glow_strength(remaining_ms: u32) -> f32 {
    let t = (remaining_ms as f32 / GLOW_MS as f32).clamp(0.0, 1.0);
    // 起手有一记更亮的闪光，随后平滑落下。
    1.0 + 1.1 * t * t
}

/// 把阴影参数（尺寸/颜色/泛光）画进分层窗口；参数没变时只移动窗口，不重画。
unsafe fn shadow_sync(hwnd: HWND, state: &mut PinState) {
    if !state.shadow_enabled {
        shadow_destroy(state);
        return;
    }
    let rect = window_rect(hwnd);
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width <= 0 || height <= 0 {
        return;
    }
    let now = GetTickCount();
    let glowing = now < state.glow_until;
    // 激活态（焦点或出现泛光）按锁定状态取蓝/金，失焦一律灰。
    let tone = shadow_tone(state.focused, glowing, state.lock != PinLock::None);
    let strength = if glowing {
        glow_strength(state.glow_until - now)
    } else {
        1.0
    };
    if state.shadow.is_none() {
        let class = widen(SHADOW_CLASS);
        let hinst = GetModuleHandleW(std::ptr::null());
        let shadow_hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            class.as_ptr(),
            std::ptr::null(),
            WS_POPUP,
            0,
            0,
            1,
            1,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinst,
            std::ptr::null_mut(),
        );
        if shadow_hwnd.is_null() {
            return;
        }
        state.shadow = Some(PinShadow {
            hwnd: shadow_hwnd,
            surface: None,
            size: (0, 0),
        });
        state.shadow_key = (0, 0, -1, -1);
        ShowWindow(shadow_hwnd, SW_SHOWNOACTIVATE);
    }
    let Some(shadow) = state.shadow.as_mut() else {
        return;
    };
    let outer_x = rect.left - SHADOW_MARGIN;
    let outer_y = rect.top - SHADOW_MARGIN;
    let outer_w = width + SHADOW_MARGIN * 2;
    let outer_h = height + SHADOW_MARGIN * 2;
    // 阴影窗口压在贴图窗口正下方，贴图窗口本身保持最上层。
    SetWindowPos(
        shadow.hwnd,
        hwnd,
        outer_x,
        outer_y,
        outer_w,
        outer_h,
        SWP_NOACTIVATE,
    );
    let key = (width, height, tone as i32, (strength * 100.0) as i32);
    if state.shadow_key == key {
        return;
    }
    state.shadow_key = key;
    render_shadow(shadow, width, height, outer_x, outer_y, tone, strength);
}

unsafe fn render_shadow(
    shadow: &mut PinShadow,
    image_w: i32,
    image_h: i32,
    dst_x: i32,
    dst_y: i32,
    tone: ShadowTone,
    strength: f32,
) {
    let w = image_w + SHADOW_MARGIN * 2;
    let h = image_h + SHADOW_MARGIN * 2;
    if shadow.surface.is_none() || shadow.size != (w, h) {
        shadow.surface = Surface::new(w, h);
        shadow.size = (w, h);
    }
    let Some(surface) = shadow.surface.as_mut() else {
        return;
    };
    let m = SHADOW_MARGIN;
    let color = tone.color();
    {
        let bytes = surface.pixels_mut();
        bytes.fill(0);
        // 距离 0..=m 的透明度表，平方衰减更接近柔和投影。
        let mut alpha = [0u8; (SHADOW_MARGIN as usize) + 1];
        for (d, value) in alpha.iter_mut().enumerate() {
            let t = 1.0 - d as f32 / m as f32;
            *value = (t * t * 165.0 * strength).min(255.0) as u8;
        }
        for y in 0..h {
            let dy = if y < m {
                m - y
            } else if y >= m + image_h {
                y - (m + image_h) + 1
            } else {
                0
            };
            for x in 0..w {
                let dx = if x < m {
                    m - x
                } else if x >= m + image_w {
                    x - (m + image_w) + 1
                } else {
                    0
                };
                let d = dx.max(dy).min(m) as usize;
                let a = alpha[d];
                if d == 0 || a == 0 {
                    continue;
                }
                let idx = ((y * w + x) * 4) as usize;
                // UpdateLayeredWindow 要预乘 alpha 的 BGRA。
                bytes[idx] = (color.2 as u16 * a as u16 / 255) as u8;
                bytes[idx + 1] = (color.1 as u16 * a as u16 / 255) as u8;
                bytes[idx + 2] = (color.0 as u16 * a as u16 / 255) as u8;
                bytes[idx + 3] = a;
            }
        }
    }
    let screen = GetDC(std::ptr::null_mut());
    if screen.is_null() {
        return;
    }
    let dst = POINT { x: dst_x, y: dst_y };
    let src = POINT { x: 0, y: 0 };
    let size = SIZE { cx: w, cy: h };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    UpdateLayeredWindow(
        shadow.hwnd,
        screen,
        &dst,
        &size,
        surface.dc(),
        &src,
        0,
        &blend,
        ULW_ALPHA,
    );
    ReleaseDC(std::ptr::null_mut(), screen);
}

/// 关闭前确认（设置项），返回是否继续关闭。
unsafe fn confirm_close(hwnd: HWND, state: &PinState) -> bool {
    if !state.confirm || state.close_confirmed.load(Ordering::Relaxed) {
        return true;
    }
    let text = widen("关闭这张贴图？");
    let caption = widen("轻量化工具集");
    MessageBoxW(
        hwnd,
        text.as_ptr(),
        caption.as_ptr(),
        MB_OKCANCEL | MB_ICONQUESTION,
    ) == IDOK
}

/// 「关闭所有贴图」的统一确认：只问一次，而不是逐张询问。
unsafe fn confirm_close_all(hwnd: HWND) -> bool {
    let text = widen("关闭所有贴图？");
    let caption = widen("轻量化工具集");
    MessageBoxW(
        hwnd,
        text.as_ptr(),
        caption.as_ptr(),
        MB_OKCANCEL | MB_ICONQUESTION,
    ) == IDOK
}

unsafe fn copy_to_clipboard(state: &PinState) {
    let width = state.surface.width;
    let height = state.surface.height;
    let png = super::save::encode_png(state.surface.pixels(), width as u32, height as u32).ok();
    // 底部朝上的副本只在写 CF_DIB 时临时生成。
    let bottom_up = flip_rows(state.surface.pixels(), width, height);
    let _ = super::clipboard_image::copy_image(width, height, &bottom_up, png.as_deref());
}

/// 超级拖放用的临时目录：拖出去的图以 PNG 文件形式交给目标程序。
fn drag_dir() -> std::path::PathBuf {
    std::env::temp_dir()
        .join("LightweightToolset")
        .join("pin-drag")
}

/// 把当前贴图写成临时 PNG（保留最近 20 个），返回路径。
unsafe fn write_drag_file(state: &PinState) -> Option<std::path::PathBuf> {
    let dir = drag_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("Pin_{stamp}.png"));
    let png = super::save::encode_png(
        state.surface.pixels(),
        state.surface.width as u32,
        state.surface.height as u32,
    )
    .ok()?;
    std::fs::write(&path, png).ok()?;
    // 只保留最近的 20 个，避免临时目录无限增长。
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut files: Vec<std::path::PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "png"))
            .collect();
        if files.len() > 20 {
            files.sort();
            let remove = files.len() - 20;
            for old in files.into_iter().take(remove) {
                let _ = std::fs::remove_file(old);
            }
        }
    }
    Some(path)
}

/// 只为开发版留的拖放诊断日志：写 `%TEMP%\lwt-supdrag.log`，正式构建不编译。
fn dbg_log(message: &str) {
    if !cfg!(debug_assertions) {
        return;
    }
    use std::io::Write;
    let path = std::env::temp_dir().join("lwt-supdrag.log");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(file, "{message}");
    }
}

/// 超级拖放的数据对象：同时提供「图片位图」和「PNG 文件」两种格式。
///
/// 只给文件时，很多网页上传区（只吃位图）会拒收，表现就是「拖了没反应」；
/// PixPin 也是位图 + 文件双格式，这里对齐。
#[windows::core::implement(windows::Win32::System::Com::IDataObject)]
struct PinDataObject {
    /// 自顶向下 BGRA。
    pixels: Vec<u8>,
    width: i32,
    height: i32,
    /// 临时 PNG 的宽字符路径（含结尾 0）。
    file: Vec<u16>,
}

/// IDragSourceHelper 通过 SetData 塞进来的拖动图像（cfFormat, tymed, HGLOBAL）。
/// 放在静态里，拖放结束后好统一释放，不然每次拖放都会漏一块位图内存。
static DRAG_IMAGE_MEDIUM: Mutex<Option<(u16, u32, isize)>> = Mutex::new(None);

const CF_DIB: u16 = 8;
const CF_HDROP: u16 = 15;

fn hglobal_from_bytes(bytes: &[u8]) -> Option<windows::Win32::Foundation::HGLOBAL> {
    unsafe {
        let handle = windows_sys::Win32::System::Memory::GlobalAlloc(
            windows_sys::Win32::System::Memory::GMEM_MOVEABLE,
            bytes.len(),
        );
        if handle.is_null() {
            return None;
        }
        let pointer = windows_sys::Win32::System::Memory::GlobalLock(handle);
        if pointer.is_null() {
            return None;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer as *mut u8, bytes.len());
        windows_sys::Win32::System::Memory::GlobalUnlock(handle);
        Some(windows::Win32::Foundation::HGLOBAL(handle))
    }
}

unsafe fn medium_from_bytes(
    bytes: &[u8],
) -> windows::core::Result<windows::Win32::System::Com::STGMEDIUM> {
    use windows::Win32::System::Com::{STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL};
    let Some(handle) = hglobal_from_bytes(bytes) else {
        return Err(windows::Win32::Foundation::E_OUTOFMEMORY.into());
    };
    Ok(STGMEDIUM {
        tymed: TYMED_HGLOBAL.0 as u32,
        u: STGMEDIUM_0 { hGlobal: handle },
        pUnkForRelease: std::mem::ManuallyDrop::new(None),
    })
}

impl PinDataObject {
    /// CF_DIB：BITMAPINFOHEADER + 自下而上的 32 位像素。
    fn dib_bytes(&self) -> Vec<u8> {
        use std::mem::size_of;
        let header_size = size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>();
        let width = self.width.max(0) as u32;
        let height = self.height.max(0) as u32;
        let image_size = width * height * 4;
        let mut bytes = vec![0u8; header_size + image_size as usize];
        let header = windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER {
            biSize: header_size as u32,
            biWidth: width as i32,
            // 正高度 = 自下而上，CF_DIB 的约定。
            biHeight: height as i32,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: windows_sys::Win32::Graphics::Gdi::BI_RGB,
            biSizeImage: image_size,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        };
        unsafe {
            std::ptr::copy_nonoverlapping(
                &header as *const _ as *const u8,
                bytes.as_mut_ptr(),
                header_size,
            );
        }
        let body = flip_rows(&self.pixels, self.width, self.height);
        bytes[header_size..].copy_from_slice(&body);
        bytes
    }

    /// CF_HDROP：DROPFILES 头 + 双 0 结尾的宽字符路径。
    fn dropfiles_bytes(&self) -> Vec<u8> {
        #[repr(C)]
        struct DropFiles {
            p_files: u32,
            pt_x: i32,
            pt_y: i32,
            f_nc: i32,
            f_wide: i32,
        }
        let header_size = std::mem::size_of::<DropFiles>();
        let mut bytes = vec![0u8; header_size + (self.file.len() + 1) * 2];
        let header = DropFiles {
            p_files: header_size as u32,
            pt_x: 0,
            pt_y: 0,
            f_nc: 0,
            f_wide: 1,
        };
        unsafe {
            std::ptr::copy_nonoverlapping(
                &header as *const _ as *const u8,
                bytes.as_mut_ptr(),
                header_size,
            );
        }
        for (index, unit) in self.file.iter().enumerate() {
            let offset = header_size + index * 2;
            bytes[offset..offset + 2].copy_from_slice(&unit.to_le_bytes());
        }
        bytes
    }

    fn supports(format: u16) -> bool {
        format == CF_DIB || format == CF_HDROP
    }

    fn formats() -> Vec<windows::Win32::System::Com::FORMATETC> {
        use windows::Win32::System::Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL};
        [CF_DIB, CF_HDROP]
            .into_iter()
            .map(|format| FORMATETC {
                cfFormat: format,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0 as u32,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            })
            .collect()
    }
}

impl windows::Win32::System::Com::IDataObject_Impl for PinDataObject_Impl {
    fn GetData(
        &self,
        format: *const windows::Win32::System::Com::FORMATETC,
    ) -> windows::core::Result<windows::Win32::System::Com::STGMEDIUM> {
        use windows::Win32::System::Com::DVASPECT_CONTENT;
        let Some(format) = (unsafe { format.as_ref() }) else {
            return Err(windows::Win32::Foundation::E_INVALIDARG.into());
        };
        let extra = DRAG_IMAGE_MEDIUM
            .lock()
            .ok()
            .and_then(|slot| *slot)
            .is_some_and(|(cf, _, _)| cf == format.cfFormat);
        if format.dwAspect != DVASPECT_CONTENT.0 as u32
            || (!PinDataObject::supports(format.cfFormat) && !extra)
        {
            // DV_E_FORMATETC
            return Err(windows::core::HRESULT(0x8004_0064u32 as i32).into());
        }
        let stored = DRAG_IMAGE_MEDIUM.lock().ok().and_then(|slot| *slot);
        dbg_log(&format!(
            "dataobject.GetData cf={} stored={:?}",
            format.cfFormat,
            stored.map(|(cf, _, _)| cf)
        ));
        if let Some((cf, tymed, handle)) = stored {
            if cf == format.cfFormat
                && tymed == windows::Win32::System::Com::TYMED_HGLOBAL.0 as u32
            {
                // OLE 可能多次取同一格式，这里复制一份给它，原件留到拖放结束统一释放。
                unsafe {
                    let size =
                        windows_sys::Win32::System::Memory::GlobalSize(handle as *mut c_void);
                    let source =
                        windows_sys::Win32::System::Memory::GlobalLock(handle as *mut c_void);
                    if size > 0 && !source.is_null() {
                        let bytes = std::slice::from_raw_parts(source as *const u8, size);
                        let copy = medium_from_bytes(bytes);
                        windows_sys::Win32::System::Memory::GlobalUnlock(handle as *mut c_void);
                        if let Ok(medium) = copy {
                            return Ok(medium);
                        }
                    }
                }
            }
        }
        let bytes = if format.cfFormat == CF_DIB {
            self.dib_bytes()
        } else {
            self.dropfiles_bytes()
        };
        unsafe { medium_from_bytes(&bytes) }
    }

    fn GetDataHere(
        &self,
        _format: *const windows::Win32::System::Com::FORMATETC,
        _medium: *mut windows::Win32::System::Com::STGMEDIUM,
    ) -> windows::core::Result<()> {
        Err(windows::Win32::Foundation::E_NOTIMPL.into())
    }

    fn QueryGetData(
        &self,
        format: *const windows::Win32::System::Com::FORMATETC,
    ) -> windows::core::HRESULT {
        use windows::Win32::System::Com::DVASPECT_CONTENT;
        let Some(format) = (unsafe { format.as_ref() }) else {
            return windows::Win32::Foundation::E_INVALIDARG;
        };
        let extra = DRAG_IMAGE_MEDIUM
            .lock()
            .ok()
            .and_then(|slot| *slot)
            .is_some_and(|(cf, _, _)| cf == format.cfFormat);
        if format.dwAspect == DVASPECT_CONTENT.0 as u32
            && (PinDataObject::supports(format.cfFormat) || extra)
        {
            windows::Win32::Foundation::S_OK
        } else {
            windows::core::HRESULT(0x8004_0064u32 as i32)
        }
    }

    fn GetCanonicalFormatEtc(
        &self,
        _in_format: *const windows::Win32::System::Com::FORMATETC,
        out_format: *mut windows::Win32::System::Com::FORMATETC,
    ) -> windows::core::HRESULT {
        if let Some(out) = unsafe { out_format.as_mut() } {
            out.ptd = std::ptr::null_mut();
        }
        // DATA_S_SAMEFORMATETC
        windows::core::HRESULT(0x0004_0130)
    }

    fn SetData(
        &self,
        format: *const windows::Win32::System::Com::FORMATETC,
        medium: *const windows::Win32::System::Com::STGMEDIUM,
        release: windows::core::BOOL,
    ) -> windows::core::Result<()> {
        // IDragSourceHelper 会把拖动图像以私有格式写回数据对象；
        // 不接收的话 InitializeFromBitmap 直接返回 E_NOTIMPL。
        let Some(format) = (unsafe { format.as_ref() }) else {
            return Err(windows::Win32::Foundation::E_INVALIDARG.into());
        };
        let Some(medium) = (unsafe { medium.as_ref() }) else {
            return Err(windows::Win32::Foundation::E_INVALIDARG.into());
        };
        if release.as_bool() {
            let handle = unsafe { medium.u.hGlobal.0 } as isize;
            if let Ok(mut slot) = DRAG_IMAGE_MEDIUM.lock() {
                *slot = Some((format.cfFormat, medium.tymed, handle));
            }
            Ok(())
        } else {
            Err(windows::Win32::Foundation::E_NOTIMPL.into())
        }
    }

    fn EnumFormatEtc(
        &self,
        direction: u32,
    ) -> windows::core::Result<windows::Win32::System::Com::IEnumFORMATETC> {
        use windows::Win32::System::Com::DATADIR_GET;
        dbg_log(&format!("dataobject.EnumFormatEtc dir={direction}"));
        if direction != DATADIR_GET.0 as u32 {
            return Err(windows::Win32::Foundation::E_NOTIMPL.into());
        }
        let mut formats = PinDataObject::formats();
        if let Ok(slot) = DRAG_IMAGE_MEDIUM.lock() {
            if let Some((cf, _, _)) = *slot {
                formats.push(windows::Win32::System::Com::FORMATETC {
                    cfFormat: cf,
                    ptd: std::ptr::null_mut(),
                    dwAspect: windows::Win32::System::Com::DVASPECT_CONTENT.0 as u32,
                    lindex: -1,
                    tymed: windows::Win32::System::Com::TYMED_HGLOBAL.0 as u32,
                });
            }
        }
        unsafe { windows::Win32::UI::Shell::SHCreateStdEnumFmtEtc(&formats) }
    }

    fn DAdvise(
        &self,
        _format: *const windows::Win32::System::Com::FORMATETC,
        _flags: u32,
        _sink: windows::core::Ref<'_, windows::Win32::System::Com::IAdviseSink>,
    ) -> windows::core::Result<u32> {
        Err(windows::Win32::Foundation::E_NOTIMPL.into())
    }

    fn DUnadvise(&self, _connection: u32) -> windows::core::Result<()> {
        Err(windows::Win32::Foundation::E_NOTIMPL.into())
    }

    fn EnumDAdvise(&self) -> windows::core::Result<windows::Win32::System::Com::IEnumSTATDATA> {
        Err(windows::Win32::Foundation::E_NOTIMPL.into())
    }
}

/// 备用：用系统 `IDragSourceHelper` 设拖动图像（当前未启用，保留实现备查）。
#[allow(dead_code)]
unsafe fn set_drag_image(
    data: &windows::Win32::System::Com::IDataObject,
    state: &PinState,
) -> windows::core::Result<()> {
    use windows::Win32::Foundation::{COLORREF, POINT, SIZE};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IDragSourceHelper, CLSID_DragDropHelper, SHDRAGIMAGE};
    let width = state.surface.width;
    let height = state.surface.height;
    let mut info: windows_sys::Win32::Graphics::Gdi::BITMAPINFO = std::mem::zeroed();
    info.bmiHeader.biSize =
        std::mem::size_of::<windows_sys::Win32::Graphics::Gdi::BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = windows_sys::Win32::Graphics::Gdi::BI_RGB;
    let mut bits: *mut c_void = std::ptr::null_mut();
    let bitmap = windows_sys::Win32::Graphics::Gdi::CreateDIBSection(
        std::ptr::null_mut(),
        &info,
        windows_sys::Win32::Graphics::Gdi::DIB_RGB_COLORS,
        &mut bits,
        std::ptr::null_mut(),
        0,
    );
    if bitmap.is_null() || bits.is_null() {
        return Err(windows::Win32::Foundation::E_FAIL.into());
    }
    std::ptr::copy_nonoverlapping(
        state.surface.pixels().as_ptr(),
        bits as *mut u8,
        (width * height * 4) as usize,
    );
    // 截屏 DIB 的 alpha 字节是 0；拖动图像按 alpha 渲染，全 0 会导致缩略图完全透明、看不见。
    // 拖动图像不需要透明，统一置为不透明。
    let target = std::slice::from_raw_parts_mut(bits as *mut u8, (width * height * 4) as usize);
    for pixel in target.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
    let helper: IDragSourceHelper =
        CoCreateInstance(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER)?;
    let image = SHDRAGIMAGE {
        sizeDragImage: SIZE { cx: width, cy: height },
        ptOffset: POINT {
            x: width / 2,
            y: height / 2,
        },
        hbmpDragImage: windows::Win32::Graphics::Gdi::HBITMAP(bitmap),
        crColorKey: COLORREF(0x00FF_00FF),
    };
    let result = helper.InitializeFromBitmap(&image, data);
    // Helper 会复制位图，调用后可以立刻释放。
    let _ = windows_sys::Win32::Graphics::Gdi::DeleteObject(bitmap as *mut c_void);
    result
}

// ---------------------------------------------------------------------------
// 拖拽跟随缩略图：系统 DragImage 在部分接收方不显示，这里自己画一个跟随光标的
// 分层窗口（鼠标穿透），拖动过程中由 GiveFeedback 驱动移动。
// ---------------------------------------------------------------------------

const GHOST_CLASS: &str = "LightweightToolsetDragGhost";
/// 缩略图长边上限：太小看不清、太大会挡住落点。
const GHOST_MAX_SIDE: i32 = 220;
/// 缩略图四周的阴影留白。
const GHOST_MARGIN: i32 = 14;
/// 缩略图相对光标的偏移（图像左上角的位置）。
const GHOST_OFFSET: i32 = 18;
static GHOST: Mutex<Option<(isize, i32, i32)>> = Mutex::new(None);

unsafe extern "system" fn ghost_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wp, lp)
}

unsafe fn register_ghost_class() {
    let owned = widen(GHOST_CLASS);
    let wc = WNDCLASSW {
        style: 0,
        lpfnWndProc: Some(ghost_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: GetModuleHandleW(std::ptr::null()),
        hIcon: std::ptr::null_mut(),
        hCursor: std::ptr::null_mut(),
        hbrBackground: std::ptr::null_mut(),
        lpszMenuName: std::ptr::null(),
        lpszClassName: owned.as_ptr(),
    };
    RegisterClassW(&wc);
}

/// 生成缩略图 + 四周柔和阴影（预乘 BGRA，直接交给 `UpdateLayeredWindow`）。
fn ghost_thumbnail(
    source: &[u8],
    width: i32,
    height: i32,
    thumb_width: i32,
    thumb_height: i32,
    margin: i32,
) -> Vec<u8> {
    let layer_width = thumb_width + margin * 2;
    let layer_height = thumb_height + margin * 2;
    let mut out = vec![0u8; (layer_width * layer_height * 4) as usize];

    // 阴影：纯黑 + 低 alpha，按到图像矩形的距离平方衰减，视觉上是一圈淡阴影。
    for y in 0..layer_height {
        for x in 0..layer_width {
            let dx = if x < margin {
                margin - x
            } else if x >= margin + thumb_width {
                x - (margin + thumb_width) + 1
            } else {
                0
            };
            let dy = if y < margin {
                margin - y
            } else if y >= margin + thumb_height {
                y - (margin + thumb_height) + 1
            } else {
                0
            };
            if dx == 0 && dy == 0 {
                continue;
            }
            let distance = dx.max(dy).min(margin);
            let ratio = 1.0 - distance as f32 / margin as f32;
            let alpha = (ratio * ratio * 70.0).round() as u8;
            let index = ((y * layer_width + x) * 4) as usize;
            // 预乘：黑色乘任何 alpha 都还是 0，只填 alpha。
            out[index + 3] = alpha;
        }
    }

    // 图像：盒式平均缩小，避免直接取样产生锯齿。
    for ty in 0..thumb_height {
        let sy0 = (ty as i64 * height as i64 / thumb_height as i64) as i32;
        let mut sy1 = ((ty as i64 + 1) * height as i64 / thumb_height as i64) as i32;
        if sy1 <= sy0 {
            sy1 = sy0 + 1;
        }
        let sy1 = sy1.min(height);
        for tx in 0..thumb_width {
            let sx0 = (tx as i64 * width as i64 / thumb_width as i64) as i32;
            let mut sx1 = ((tx as i64 + 1) * width as i64 / thumb_width as i64) as i32;
            if sx1 <= sx0 {
                sx1 = sx0 + 1;
            }
            let sx1 = sx1.min(width);
            let (mut blue, mut green, mut red, mut count) = (0u32, 0u32, 0u32, 0u32);
            for sy in sy0..sy1 {
                for sx in sx0..sx1 {
                    let index = ((sy * width + sx) * 4) as usize;
                    blue += source[index] as u32;
                    green += source[index + 1] as u32;
                    red += source[index + 2] as u32;
                    count += 1;
                }
            }
            if count == 0 {
                continue;
            }
            let index = (((margin + ty) * layer_width + margin + tx) * 4) as usize;
            // 原图 alpha 常为 0（截屏 DIB），这里统一按不透明处理。
            out[index] = (blue / count) as u8;
            out[index + 1] = (green / count) as u8;
            out[index + 2] = (red / count) as u8;
            out[index + 3] = 255;
        }
    }
    out
}

unsafe fn ghost_show(state: &PinState) {
    let width = state.surface.width;
    let height = state.surface.height;
    if width <= 0 || height <= 0 {
        return;
    }
    // 小图不放大，大图按长边上限缩小。
    let scale = (GHOST_MAX_SIDE as f32 / width.max(height) as f32).min(1.0);
    let thumb_width = ((width as f32 * scale).round() as i32).max(1);
    let thumb_height = ((height as f32 * scale).round() as i32).max(1);
    let layer_width = thumb_width + GHOST_MARGIN * 2;
    let layer_height = thumb_height + GHOST_MARGIN * 2;
    let pixels = ghost_thumbnail(
        state.surface.pixels(),
        width,
        height,
        thumb_width,
        thumb_height,
        GHOST_MARGIN,
    );

    let class = widen(GHOST_CLASS);
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
        class.as_ptr(),
        std::ptr::null(),
        WS_POPUP,
        0,
        0,
        layer_width,
        layer_height,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        GetModuleHandleW(std::ptr::null()),
        std::ptr::null_mut(),
    );
    if hwnd.is_null() {
        dbg_log("ghost.create_failed");
        return;
    }
    dbg_log(&format!(
        "ghost.created thumb={thumb_width}x{thumb_height} layer={layer_width}x{layer_height}"
    ));
    let mut info: BITMAPINFO = std::mem::zeroed();
    info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = layer_width;
    info.bmiHeader.biHeight = -layer_height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    let mut bits: *mut c_void = std::ptr::null_mut();
    let bitmap = CreateDIBSection(
        std::ptr::null_mut(),
        &info,
        DIB_RGB_COLORS,
        &mut bits,
        std::ptr::null_mut(),
        0,
    );
    if bitmap.is_null() || bits.is_null() {
        DestroyWindow(hwnd);
        return;
    }
    std::ptr::copy_nonoverlapping(
        pixels.as_ptr(),
        bits as *mut u8,
        (layer_width * layer_height * 4) as usize,
    );
    let screen = GetDC(std::ptr::null_mut());
    let memory = CreateCompatibleDC(screen);
    let old = SelectObject(memory, bitmap);
    let mut point: POINT = std::mem::zeroed();
    GetCursorPos(&mut point);
    // 位置按「图像左上角 = 光标 + 偏移」算，阴影留白往左上让。
    let destination = POINT {
        x: point.x + GHOST_OFFSET - GHOST_MARGIN,
        y: point.y + GHOST_OFFSET - GHOST_MARGIN,
    };
    let source = POINT { x: 0, y: 0 };
    let size = SIZE {
        cx: layer_width,
        cy: layer_height,
    };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let updated = UpdateLayeredWindow(
        hwnd,
        screen,
        &destination,
        &size,
        memory,
        &source,
        0,
        &blend,
        ULW_ALPHA,
    );
    dbg_log(&format!("ghost.update_layered ok={updated}"));
    SelectObject(memory, old);
    DeleteObject(bitmap);
    DeleteDC(memory);
    ReleaseDC(std::ptr::null_mut(), screen);
    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    if let Ok(mut slot) = GHOST.lock() {
        *slot = Some((hwnd as isize, layer_width, layer_height));
    }
}

unsafe fn ghost_move() {
    let entry = GHOST.lock().ok().and_then(|slot| *slot);
    let Some((hwnd, width, height)) = entry else {
        dbg_log("ghost.move_without_window");
        return;
    };
    let mut point: POINT = std::mem::zeroed();
    GetCursorPos(&mut point);
    SetWindowPos(
        hwnd as HWND,
        HWND_TOPMOST,
        point.x + GHOST_OFFSET - GHOST_MARGIN,
        point.y + GHOST_OFFSET - GHOST_MARGIN,
        width,
        height,
        SWP_NOACTIVATE,
    );
}

unsafe fn ghost_destroy() {
    let entry = GHOST.lock().ok().and_then(|mut slot| slot.take());
    if let Some((hwnd, _, _)) = entry {
        DestroyWindow(hwnd as HWND);
    }
}

// ---------------------------------------------------------------------------
// 贴图标注：复用截图那套原生工具栏（`toolbar.rs` 的 `Mode::Pin`），
// 尾巴只留一个对勾「完成」，点它退出标注模式；标注画在贴图图像坐标上。
//
// 工具栏是贴在贴图窗口外侧的伴生小窗（与 PixPin 一致）：贴图本身可能比
// 工具栏窄，画在窗口内会被裁掉。小窗分层、置顶、不抢焦点，随贴图移动与
// 缩放重新贴到它下沿外侧，屏幕下方放不下就翻到上方。
// ---------------------------------------------------------------------------

const TOOLBAR_CLASS: &str = "LightweightToolsetPinToolbar";
/// 工具栏窗口宽度：主栏 627px + 左右各 4px 余量。
const TB_WIDTH: i32 = 635;
const TB_ROW: i32 = 49;
const TB_GAP: i32 = 4;
/// 下拉菜单向上展开所需留白（两条 30px 菜单项 + 间隔）。
const TB_MENU: i32 = 66;
/// 主栏下方给悬停提示条留的高度（提示画在按钮下方 6px 处）。
const TB_TOOLTIP: i32 = 30;
/// 工具栏与贴图窗口之间的间距。
const TB_MARGIN: i32 = 8;

/// 工具栏窗口客户区高度：顶部留白 + 主栏（+ 二级栏 + 下拉菜单）。
fn toolbar_height(state: &PinState) -> i32 {
    let mut height = TB_GAP + TB_ROW;
    if state.doc.tool().is_some() && state.style_open {
        height += TB_GAP + TB_ROW;
        if state.line_menu_open || state.arrow_menu_open {
            height += TB_GAP + TB_MENU;
        }
    } else {
        // 没开二级栏时也要在主栏下方留出提示条的高度，否则提示文本被窗口裁掉。
        height += TB_TOOLTIP;
    }
    height
}

/// 工具栏布局（坐标相对工具栏窗口自身）。
fn tb_layout(state: &PinState, size: (i32, i32)) -> toolbar::Layout {
    toolbar::layout(
        super::overlay::Selection {
            x: 0,
            y: 0,
            width: size.0,
            height: size.1,
        },
        size,
        state.doc.tool(),
        state.style_open,
        &state.picks,
        state.line_menu_open,
        state.arrow_menu_open,
        toolbar::Mode::Pin,
    )
}

/// 工具栏状态（与截图覆盖层同源，只是 mode 换成 Pin）。
fn tb_state(state: &PinState, size: (i32, i32)) -> toolbar::ToolbarState {
    toolbar::ToolbarState {
        mode: toolbar::Mode::Pin,
        selection: super::overlay::Selection {
            x: 0,
            y: 0,
            width: size.0,
            height: size.1,
        },
        screen: size,
        cursor: state.cursor,
        tool: state.doc.tool(),
        picks: state.picks,
        style_open: state.style_open,
        color_index: state.doc.color_index(),
        width: state.doc.width(),
        fill: state.doc.fill(),
        strength: state.doc.strength(state.doc.tool() != Some(Shape::Blur)),
        opacity: state.doc.opacity(),
        font_size: state.doc.font_size(),
        serial_size: state.doc.serial_size(),
        line_style: state.doc.line_style(matches!(
            state.doc.tool(),
            Some(Shape::Rect | Shape::Ellipse | Shape::Circle)
        )),
        arrow_style: state.doc.arrow_style(),
        line_menu_open: state.line_menu_open,
        arrow_menu_open: state.arrow_menu_open,
        delete_mode: state.delete_mode,
    }
}

/// 工具栏窗口挂着的贴图窗口。
unsafe fn toolbar_pin(hwnd: HWND) -> Option<HWND> {
    let pin = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as HWND;
    if pin.is_null() {
        None
    } else {
        Some(pin)
    }
}

unsafe fn toolbar_create(pin: HWND) -> Option<HWND> {
    let class = widen(TOOLBAR_CLASS);
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
        class.as_ptr(),
        std::ptr::null(),
        WS_POPUP,
        0,
        0,
        1,
        1,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        GetModuleHandleW(std::ptr::null()),
        std::ptr::null_mut(),
    );
    if hwnd.is_null() {
        return None;
    }
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, pin as isize);
    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    Some(hwnd)
}

fn toolbar_destroy(state: &mut PinState) {
    if let Some(hwnd) = state.toolbar.take() {
        unsafe { DestroyWindow(hwnd) };
    }
}

/// 重画并重新定位工具栏窗口：尺寸随二级栏/下拉菜单变化，位置随贴图窗口。
unsafe fn toolbar_refresh(pin: HWND, state: &mut PinState) {
    if !state.annotating {
        toolbar_destroy(state);
        return;
    }
    let hwnd = match state.toolbar {
        Some(hwnd) => hwnd,
        None => {
            let Some(created) = toolbar_create(pin) else {
                return;
            };
            state.toolbar = Some(created);
            created
        }
    };
    let height = toolbar_height(state);
    // 二级栏比主栏宽（线型 + 线宽 + 填充 + 形状 + 8 色）。主栏在窗口内水平居中，
    // 所以窗口宽度要满足 x + 二级栏宽 <= 窗口宽，即 W >= 2 * 内容宽 - 主栏宽。
    let probe = tb_layout(&*state, (TB_WIDTH * 2, height));
    let (_, _, bounds_w, bounds_h) = probe.bounds();
    let row_w = bounds_w - 4;
    let main_w = probe.width;
    let width = (2 * row_w - main_w + 8).max(main_w + 8);
    let height = height.max(bounds_h + 4);
    // 位图缓存复用：尺寸不变就不再分配，避免每次悬停都新建一块 DIB。
    let reuse = state
        .toolbar_surface
        .as_ref()
        .map(|surface| surface.width == width && surface.height == height)
        .unwrap_or(false);
    if !reuse {
        match Surface::new(width, height) {
            Some(surface) => state.toolbar_surface = Some(surface),
            None => return,
        }
    }
    // 先取工具栏状态（只读借用），再动位图缓存，避免借用冲突。
    let bar = tb_state(&*state, (width, height));
    let surface = state.toolbar_surface.as_mut().unwrap();
    let dc = surface.dc();
    const SENTINEL: u32 = 0x0001_0203;
    {
        let bytes = surface.pixels_mut();
        let words = unsafe {
            std::slice::from_raw_parts_mut(bytes.as_mut_ptr() as *mut u32, bytes.len() / 4)
        };
        for word in words.iter_mut() {
            *word = SENTINEL;
        }
    }
    toolbar::draw(dc, &bar);
    {
        let bytes = surface.pixels_mut();
        let words = unsafe {
            std::slice::from_raw_parts_mut(bytes.as_mut_ptr() as *mut u32, bytes.len() / 4)
        };
        for word in words.iter_mut() {
            if *word == SENTINEL {
                *word = 0;
            } else {
                *word |= 0xFF00_0000;
            }
        }
    }
    // 位置：主栏贴在贴图下沿外侧，二级栏/下拉菜单向下生长（主栏不跳位）；
    // 下方放不下就整体翻到贴图上方。
    let pin_rect = window_rect(pin);
    let mut area: RECT = std::mem::zeroed();
    SystemParametersInfoW(
        SPI_GETWORKAREA,
        0,
        &mut area as *mut RECT as *mut c_void,
        0,
    );
    let mut x = pin_rect.left + ((pin_rect.right - pin_rect.left) - width) / 2;
    x = x.clamp(area.left + 4, (area.right - width - 4).max(area.left + 4));
    let mut y = pin_rect.bottom + TB_MARGIN;
    if y + height > area.bottom - 4 {
        y = pin_rect.top - TB_MARGIN - height;
    }
    y = y.clamp(area.top + 4, (area.bottom - height - 4).max(area.top + 4));
    let screen = GetDC(std::ptr::null_mut());
    let destination = POINT { x, y };
    let source = POINT { x: 0, y: 0 };
    let size = SIZE {
        cx: width,
        cy: height,
    };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    UpdateLayeredWindow(
        hwnd,
        screen,
        &destination,
        &size,
        surface.dc(),
        &source,
        0,
        &blend,
        ULW_ALPHA,
    );
    ReleaseDC(std::ptr::null_mut(), screen);
}

unsafe extern "system" fn toolbar_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        // 分层窗口由 UpdateLayeredWindow 呈现，不走 WM_PAINT。
        WM_PAINT => 0,
        WM_MOUSEMOVE => {
            if let Some(pin) = toolbar_pin(hwnd) {
                if let Some(state) = state_of(pin) {
                    let x = (lp & 0xFFFF) as i16 as i32;
                    let y = ((lp >> 16) & 0xFFFF) as i16 as i32;
                    // 只有悬停目标变了才重绘：提示与高亮都按按钮锚定，
                    // 同一按钮内移动光标不需要重新渲染整条工具栏。
                    let mut client: RECT = std::mem::zeroed();
                    GetClientRect(hwnd, &mut client);
                    let layout = tb_layout(&*state, (client.right, client.bottom));
                    let hover = toolbar::hit(&layout, x, y);
                    (*state).cursor = Some((x, y));
                    if (*state).toolbar_hover != hover {
                        (*state).toolbar_hover = hover;
                        toolbar_refresh(pin, &mut *state);
                    }
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                }
            }
            0
        }
        WM_MOUSELEAVE => {
            if let Some(pin) = toolbar_pin(hwnd) {
                if let Some(state) = state_of(pin) {
                    if (*state).cursor.is_some() {
                        (*state).cursor = None;
                        (*state).toolbar_hover = None;
                        toolbar_refresh(pin, &mut *state);
                    }
                }
            }
            0
        }
        WM_LBUTTONDOWN => {
            if let Some(pin) = toolbar_pin(hwnd) {
                if let Some(state) = state_of(pin) {
                    let x = (lp & 0xFFFF) as i16 as i32;
                    let y = ((lp >> 16) & 0xFFFF) as i16 as i32;
                    let mut client: RECT = std::mem::zeroed();
                    GetClientRect(hwnd, &mut client);
                    let layout = tb_layout(&*state, (client.right, client.bottom));
                    let hit = toolbar::hit(&layout, x, y);
                    if let Some(action) = hit {
                        apply_toolbar_action(&mut *state, action);
                        toolbar_refresh(pin, &mut *state);
                        InvalidateRect(pin, std::ptr::null(), 0);
                    } else if (*state).line_menu_open || (*state).arrow_menu_open {
                        // 菜单外的点击只负责收起下拉。
                        (*state).line_menu_open = false;
                        (*state).arrow_menu_open = false;
                        toolbar_refresh(pin, &mut *state);
                    }
                }
            }
            0
        }
        WM_MOUSEWHEEL => {
            // 滚轮落在二级栏的数值项上就调数值；其它位置不处理（贴图缩放归贴图窗口）。
            if let Some(pin) = toolbar_pin(hwnd) {
                if let Some(state) = state_of(pin) {
                    let delta = ((wp >> 16) & 0xFFFF) as u16 as i16 as i32;
                    let mut point: POINT = std::mem::zeroed();
                    GetCursorPos(&mut point);
                    ScreenToClient(hwnd, &mut point);
                    let mut client: RECT = std::mem::zeroed();
                    GetClientRect(hwnd, &mut client);
                    let layout = tb_layout(&*state, (client.right, client.bottom));
                    let step = if delta > 0 { 1 } else { -1 };
                    let mut adjusted = false;
                    if let Some(styles) = &layout.styles {
                        for (action, rect) in styles {
                            if point.x < rect.left
                                || point.x > rect.right
                                || point.y < rect.top
                                || point.y > rect.bottom
                            {
                                continue;
                            }
                            match action {
                                toolbar::Action::Width => (*state).doc.adjust_width(step),
                                toolbar::Action::SerialSize => {
                                    (*state).doc.adjust_serial_size(step)
                                }
                                toolbar::Action::FontSize => (*state).doc.adjust_font_size(step),
                                toolbar::Action::Opacity => (*state).doc.adjust_opacity(step),
                                toolbar::Action::Strength => {
                                    let mosaic = (*state).doc.tool() != Some(Shape::Blur);
                                    (*state).doc.adjust_strength(mosaic, step);
                                }
                                _ => continue,
                            }
                            adjusted = true;
                            break;
                        }
                    }
                    if adjusted {
                        touch_annot(&mut *state);
                        toolbar_refresh(pin, &mut *state);
                        InvalidateRect(pin, std::ptr::null(), 0);
                    }
                }
            }
            0
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

unsafe fn register_toolbar_class() {
    let owned = widen(TOOLBAR_CLASS);
    let wc = WNDCLASSW {
        style: 0,
        lpfnWndProc: Some(toolbar_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: GetModuleHandleW(std::ptr::null()),
        hIcon: std::ptr::null_mut(),
        hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
        hbrBackground: std::ptr::null_mut(),
        lpszMenuName: std::ptr::null(),
        lpszClassName: owned.as_ptr(),
    };
    RegisterClassW(&wc);
}

/// 标注内容变了：合成缓存作废，下一帧重画。
fn touch_annot(state: &mut PinState) {
    state.annot_dirty = true;
}

/// 用当前工具与样式构造草稿（图像坐标，origin 固定 0,0）。
///
/// 参数口径与截图覆盖层一致，否则拖拽预览会和松手后的结果不一样：
/// 线型按「形状 / 线条」分档；箭头样式只在箭头工具下生效；
/// 马赛克强度取马赛克档、模糊取模糊档。
fn draft_item(state: &PinState) -> Option<annotation::Item> {
    let tool = state.doc.tool()?;
    let shapes = matches!(tool, Shape::Rect | Shape::Ellipse | Shape::Circle);
    annotation::build_draft(
        tool,
        &state.draft,
        state.draft_cursor,
        (0, 0),
        state.doc.color(),
        state.doc.width(),
        state.doc.fill(),
        state.doc.line_style(shapes),
        if tool == Shape::Arrow {
            state.doc.arrow_style()
        } else {
            0
        },
        state.doc.strength(tool != Shape::Blur),
        state.doc.opacity(),
    )
}


/// 草稿在客户区占的区域（含线宽/箭头余量），用于增量刷新。
fn draft_client_rect(state: &PinState, client: RECT) -> Option<RECT> {
    let item = draft_item(state)?;
    let bounds = item.bounds()?;
    if client.right <= 0 || client.bottom <= 0 {
        return None;
    }
    let kx = client.right as f32 / state.surface.width.max(1) as f32;
    let ky = client.bottom as f32 / state.surface.height.max(1) as f32;
    // 线宽、箭头与抗锯齿余量：按线宽放大再加固定余量。
    let pad = (state.doc.width().max(4) as f32 * 2.0 + 16.0) as i32;
    let left = (((bounds.x - pad) as f32) * kx).floor() as i32;
    let top = (((bounds.y - pad) as f32) * ky).floor() as i32;
    let right = (((bounds.x + bounds.width + pad) as f32) * kx).ceil() as i32;
    let bottom = (((bounds.y + bounds.height + pad) as f32) * ky).ceil() as i32;
    Some(RECT {
        left: left.clamp(0, client.right),
        top: top.clamp(0, client.bottom),
        right: right.clamp(0, client.right),
        bottom: bottom.clamp(0, client.bottom),
    })
}

fn union_rect(a: Option<RECT>, b: Option<RECT>) -> Option<RECT> {
    match (a, b) {
        (Some(a), Some(b)) => Some(RECT {
            left: a.left.min(b.left),
            top: a.top.min(b.top),
            right: a.right.max(b.right),
            bottom: a.bottom.max(b.bottom),
        }),
        (Some(a), None) => Some(a),
        (None, other) => other,
    }
}

/// 文字标注的内联编辑状态：直接画在贴图上，不建子窗口（与截图一致）。
struct PinTextEdit {
    /// 图像坐标下的左上角。
    origin: (i32, i32),
    text: String,
    composing: String,
}

/// 开始文字编辑：接管键盘与输入法。
unsafe fn start_text_edit(hwnd: HWND, state: &mut PinState, point: (i32, i32)) {
    state.editing = Some(PinTextEdit {
        origin: point,
        text: String::new(),
        composing: String::new(),
    });
    state.caret_on = true;
    // 文字输入需要焦点：贴图平时不抢焦点，编辑期间临时拿过来。
    SetForegroundWindow(hwnd);
    SetFocus(hwnd);
    CreateCaret(hwnd, std::ptr::null_mut(), 1, 1);
    SetTimer(hwnd, TIMER_CARET, 530, None);
    update_ime_position(hwnd, state);
    // 每次进入编辑都要重新挂回输入法上下文，否则第二个输入框只能打英文。
    if state.ime_context != 0 {
        ImmAssociateContext(hwnd, state.ime_context as *mut c_void);
    }
}

/// 结束编辑：有文字就落成标注项。
unsafe fn finish_text_edit(hwnd: HWND, state: &mut PinState) {
    let Some(editing) = state.editing.take() else {
        return;
    };
    KillTimer(hwnd, TIMER_CARET);
    DestroyCaret();
    state.caret_on = false;
    ImmAssociateContext(hwnd, std::ptr::null_mut());
    let text = editing.text.trim().to_owned();
    if !text.is_empty() {
        let mut item = annotation::Item::new(
            Shape::Text,
            vec![editing.origin],
            state.doc.color(),
            state.doc.font_size(),
        );
        item.text = text;
        state.doc.push(item);
        dbg_log(&format!("annot.push items={}", state.doc.items.len()));
    }
    touch_annot(state);
}

unsafe fn cancel_text_edit(hwnd: HWND, state: &mut PinState) {
    if state.editing.take().is_some() {
        KillTimer(hwnd, TIMER_CARET);
        DestroyCaret();
        state.caret_on = false;
        ImmAssociateContext(hwnd, std::ptr::null_mut());
    }
}

/// 读取输入法组合串：`flag` 为 GCS_COMPSTR(0x8) 或 GCS_RESULTSTR(0x800)。
unsafe fn ime_string(hwnd: HWND, flag: u32) -> Option<String> {
    let himc = ImmGetContext(hwnd);
    if himc.is_null() {
        return None;
    }
    let length = ImmGetCompositionStringW(himc, flag, std::ptr::null_mut(), 0);
    if length <= 0 {
        ImmReleaseContext(hwnd, himc);
        return None;
    }
    let mut buffer = vec![0u16; (length as usize + 1) / 2];
    let copied = ImmGetCompositionStringW(
        himc,
        flag,
        buffer.as_mut_ptr() as *mut c_void,
        length as u32,
    );
    ImmReleaseContext(hwnd, himc);
    if copied <= 0 {
        return None;
    }
    let units = (copied as usize) / 2;
    Some(String::from_utf16_lossy(&buffer[..units]))
}

/// 编辑中文字在客户区的位置与尺寸（随贴图缩放）。
fn edit_client_metrics(state: &PinState) -> Option<((i32, i32), (i32, i32), i32)> {
    let editing = state.editing.as_ref()?;
    let zoom = state.zoom.max(0.01);
    let font = ((state.doc.font_size() as f32) * zoom).round() as i32;
    let mut full = editing.text.clone();
    full.push_str(&editing.composing);
    let (width, height) = text_extent(&full, font.max(8));
    let origin = (
        (editing.origin.0 as f32 * zoom) as i32,
        (editing.origin.1 as f32 * zoom) as i32,
    );
    Some((origin, (width, height), font))
}

/// 把候选窗/组合窗贴到光标处。
unsafe fn update_ime_position(hwnd: HWND, state: &PinState) {
    let Some((origin, (width, height), _)) = edit_client_metrics(state) else {
        return;
    };
    let point = POINT {
        x: origin.0 + width + 1,
        y: origin.1 + height,
    };
    SetCaretPos(point.x, point.y);
    let himc = ImmGetContext(hwnd);
    if himc.is_null() {
        return;
    }
    let mut composition: COMPOSITIONFORM = std::mem::zeroed();
    composition.dwStyle = CFS_POINT;
    composition.ptCurrentPos = point;
    ImmSetCompositionWindow(himc, &composition);
    let mut candidate: CANDIDATEFORM = std::mem::zeroed();
    candidate.dwIndex = 0;
    candidate.dwStyle = CFS_CANDIDATEPOS;
    candidate.ptCurrentPos = point;
    ImmSetCandidateWindow(himc, &candidate);
    ImmReleaseContext(hwnd, himc);
}

fn composing_active(state: &PinState) -> bool {
    state
        .editing
        .as_ref()
        .map(|editing| !editing.composing.is_empty())
        .unwrap_or(false)
}

/// 画文字编辑框、文字、组合串下划线与光标（客户区坐标）。
unsafe fn draw_text_edit(dc: HDC, state: &PinState) {
    let Some((origin, (width, height), font_size)) = edit_client_metrics(state) else {
        return;
    };
    let Some(editing) = state.editing.as_ref() else {
        return;
    };
    let mut full = editing.text.clone();
    full.push_str(&editing.composing);

    if !full.is_empty() {
        let font = CreateFontW(
            -font_size.max(8),
            0,
            0,
            0,
            400,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            OUT_DEFAULT_PRECIS as u32,
            CLIP_DEFAULT_PRECIS as u32,
            CLEARTYPE_QUALITY as u32,
            (DEFAULT_PITCH | FF_DONTCARE) as u32,
            windows_sys::w!("Microsoft YaHei") as *const u16,
        );
        let old_font = SelectObject(dc, font);
        SetBkMode(dc, TRANSPARENT as i32);
        let wide: Vec<u16> = full.encode_utf16().collect();
        // 1px 白色描边：四个方向先铺白，再用本色覆盖中心（与提交后、截图一致）。
        SetTextColor(dc, 0x00FF_FFFF);
        for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
            TextOutW(
                dc,
                origin.0 + dx,
                origin.1 + dy,
                wide.as_ptr(),
                wide.len() as i32,
            );
        }
        SetTextColor(dc, state.doc.color());
        TextOutW(dc, origin.0, origin.1, wide.as_ptr(), wide.len() as i32);
        SelectObject(dc, old_font);
        DeleteObject(font);
    }

    // 编辑框：外深内浅双层 1px。
    let (pad_x, pad_y) = (8, 6);
    let brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
    for (inset, color) in [(1, 0x0060_6060u32), (0, 0x00F0_F0F0u32)] {
        let pen = CreatePen(PS_SOLID, 1, color);
        let old_pen = SelectObject(dc, pen);
        Rectangle(
            dc,
            origin.0 - pad_x - inset,
            origin.1 - pad_y - inset,
            origin.0 + width + pad_x + inset,
            origin.1 + height + pad_y + inset,
        );
        SelectObject(dc, old_pen);
        DeleteObject(pen);
    }
    SelectObject(dc, brush);

    if state.caret_on {
        let caret_x = origin.0 + width + 2;
        let pen = CreatePen(PS_SOLID, 2, 0x0030_3030);
        let old_pen = SelectObject(dc, pen);
        MoveToEx(dc, caret_x, origin.1 + 2, std::ptr::null_mut());
        LineTo(dc, caret_x, origin.1 + height - 1);
        SelectObject(dc, old_pen);
        DeleteObject(pen);
    }
}

/// 收尾草稿：能成图就落进文档，然后清空草稿状态。
/// `with_cursor=false` 用于折线的双击/右键收尾：右键点只结束、不额外补一个折点。
fn finish_draft(state: &mut PinState, with_cursor: bool) {
    if !with_cursor {
        state.draft_cursor = None;
    }
    if let Some(item) = draft_item(state) {
        state.doc.push(item);
        dbg_log(&format!("annot.push items={}", state.doc.items.len()));
    }
    state.draft.clear();
    state.draft_cursor = None;
    touch_annot(state);
}

/// 退出标注模式：标注保留在图上，只收起重绘状态与工具栏。
fn exit_annotating(state: &mut PinState) {
    state.annotating = false;
    state.doc.clear_tool();
    state.draft.clear();
    state.draft_cursor = None;
    state.style_open = false;
    state.line_menu_open = false;
    state.arrow_menu_open = false;
    state.delete_mode = false;
    state.cursor = None;
    state.draft_rect = None;
    state.editing = None;
    state.caret_on = false;
    // 退出标注后释放标注相关位图，内存回到不标注时的水平。
    state.items_surface = None;
    state.composite = None;
    state.annot_dirty = true;
    toolbar_destroy(state);
    state.toolbar_surface = None;
}

/// 工具栏动作分发：与截图覆盖层（`overlay.rs`）一致，只是尾巴换成「完成」。
fn apply_toolbar_action(state: &mut PinState, action: toolbar::Action) {
    use toolbar::Action;

    // 菜单外的点击先收起下拉，避免菜单留在屏幕上。
    if !matches!(
        action,
        Action::LineStyle | Action::ArrowType | Action::LineStylePick(_) | Action::ArrowPick(_)
    ) {
        state.line_menu_open = false;
        state.arrow_menu_open = false;
    }

    match action {
        Action::Group(group) => {
            state.delete_mode = false;
            let same = state.doc.tool().and_then(toolbar::group_of) == Some(group);
            if same && state.style_open {
                state.doc.clear_tool();
                state.style_open = false;
                state.line_menu_open = false;
                state.arrow_menu_open = false;
            } else {
                let shape = state.picks.current(group);
                state.doc.set_tool(shape);
                state.style_open = true;
            }
            state.draft.clear();
            state.draft_cursor = None;
        }
        Action::Pick(group, shape) => {
            state.delete_mode = false;
            state.picks.set(group, shape);
            state.doc.set_tool(shape);
            state.style_open = true;
            state.line_menu_open = false;
            state.arrow_menu_open = false;
            state.draft.clear();
            state.draft_cursor = None;
        }
        Action::Tool(shape) => {
            state.delete_mode = false;
            state.doc.toggle_tool(shape);
            state.style_open = state.doc.tool() == Some(shape);
            state.line_menu_open = false;
            state.arrow_menu_open = false;
            state.draft.clear();
            state.draft_cursor = None;
        }
        Action::Color(index) => state.doc.set_color(index),
        // 这几项是「滚轮调值」的显示项，点击本身不改数值。
        Action::Width | Action::Strength | Action::Opacity | Action::FontSize
        | Action::SerialSize => {}
        Action::Fill => state.doc.toggle_fill(),
        Action::LineStyle => {
            state.line_menu_open = !state.line_menu_open;
            state.arrow_menu_open = false;
        }
        Action::ArrowType => {
            state.arrow_menu_open = !state.arrow_menu_open;
            state.line_menu_open = false;
        }
        Action::LineStylePick(style) => {
            let shapes = matches!(
                state.doc.tool(),
                Some(Shape::Rect | Shape::Ellipse | Shape::Circle)
            );
            state.doc.set_line_style(shapes, style);
            state.line_menu_open = false;
        }
        Action::ArrowPick(style) => {
            state.doc.set_arrow_style(style);
            state.arrow_menu_open = false;
        }
        Action::PixelMode(shape) => {
            state.picks.set(toolbar::Group::Pixels, shape);
            state.doc.set_tool(shape);
            state.style_open = true;
        }
        Action::Undo => {
            state.doc.undo();
        }
        Action::Redo => {
            state.doc.redo();
        }
        Action::Delete => state.delete_mode = !state.delete_mode,
        // 贴图模式尾巴只有「完成」：结束标注模式。
        Action::Done => exit_annotating(state),
        // 截图专用的尾巴在贴图模式不会出现，留空以免将来漏分支。
        Action::Save | Action::Copy | Action::Pin | Action::Cancel => {}
    }
    dbg_log(&format!(
        "tb.action tool={} style_open={}",
        state.doc.tool().is_some(),
        state.style_open
    ));
    touch_annot(state);
}

/// 标注叠加后的合成图：把标注画进图像分辨率的一份副本，再整体缩放上屏。
unsafe fn paint_composite(hwnd: HWND, dc: HDC, state: &mut PinState, dirty: RECT) {
    let width = state.surface.width;
    let height = state.surface.height;
    if width <= 0 || height <= 0 {
        return;
    }
    let mut client: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut client);
    if client.right <= 0 || client.bottom <= 0 {
        return;
    }

    // 已落图的标注单独缓存：只有标注内容真的变了才重画这一层，
    // 拖动草稿时只重贴、不重新合成整图（原来每个鼠标点都要重建一次）。
    let items_stale = state.annot_dirty
        || state
            .items_surface
            .as_ref()
            .map(|surface| (surface.width, surface.height) != (width, height))
            .unwrap_or(true);
    if items_stale {
        let Some(mut items) = super::dib::Surface::new(width, height) else {
            return;
        };
        BitBlt(
            items.dc(),
            0,
            0,
            width,
            height,
            state.surface.dc(),
            0,
            0,
            SRCCOPY,
        );
        if !state.annotations_hidden {
            annotation::draw(&mut items, &state.doc.items, state.doc.selected, 0, 0, None);
        }
        state.items_surface = Some(items);
        state.annot_dirty = false;
    }

    // 草稿（正在拖的那一个）每帧画在一份可复用的合成图上。
    let draft = if state.annotations_hidden {
        None
    } else {
        draft_item(state)
    };
    let source = if draft.is_some() {
        let stale = state
            .composite
            .as_ref()
            .map(|surface| (surface.width, surface.height) != (width, height))
            .unwrap_or(true);
        if stale {
            match super::dib::Surface::new(width, height) {
                Some(surface) => state.composite = Some(surface),
                None => return,
            }
        }
        let composite = state.composite.as_mut().unwrap();
        if let Some(items) = state.items_surface.as_ref() {
            BitBlt(
                composite.dc(),
                0,
                0,
                width,
                height,
                items.dc(),
                0,
                0,
                SRCCOPY,
            );
        }
        if let Some(item) = draft.as_ref() {
            annotation::draw(composite, &[], None, 0, 0, Some(item));
        }
        composite.dc()
    } else {
        match state.items_surface.as_ref() {
            Some(items) => items.dc(),
            None => return,
        }
    };

    // 只重贴脏区：把客户区脏矩形换算回图像坐标。
    let mut dst = dirty;
    if dst.right <= dst.left || dst.bottom <= dst.top {
        dst = client;
    }
    let sx = (dst.left as f32 * width as f32 / client.right as f32).floor() as i32;
    let sy = (dst.top as f32 * height as f32 / client.bottom as f32).floor() as i32;
    let sw = ((dst.right as f32 * width as f32 / client.right as f32).ceil() as i32 - sx)
        .clamp(1, width - sx.min(width - 1));
    let sh = ((dst.bottom as f32 * height as f32 / client.bottom as f32).ceil() as i32 - sy)
        .clamp(1, height - sy.min(height - 1));
    SetStretchBltMode(dc, HALFTONE);
    StretchBlt(
        dc,
        dst.left,
        dst.top,
        dst.right - dst.left,
        dst.bottom - dst.top,
        source,
        sx,
        sy,
        sw,
        sh,
        SRCCOPY,
    );
}

/// 拖放源：系统用它判断「继续拖 / 放下 / 取消」，并让 OLE 绘制拖拽图像。
#[windows::core::implement(windows::Win32::System::Ole::IDropSource)]
struct PinDropSource;

impl windows::Win32::System::Ole::IDropSource_Impl for PinDropSource_Impl {
    fn QueryContinueDrag(
        &self,
        escape_pressed: windows::core::BOOL,
        key_state: windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS,
    ) -> windows::core::HRESULT {
        use windows::Win32::Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP};
        use windows::Win32::System::SystemServices::MK_LBUTTON;
        if escape_pressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        if key_state.0 & MK_LBUTTON.0 == 0 {
            return DRAGDROP_S_DROP;
        }
        windows::Win32::Foundation::S_OK
    }

    fn GiveFeedback(
        &self,
        _effect: windows::Win32::System::Ole::DROPEFFECT,
    ) -> windows::core::HRESULT {
        unsafe { ghost_move() };
        windows::Win32::Foundation::DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// 按住 Ctrl 拖动贴图：把这张图拖给其它程序（超级拖放）。
///
/// 数据对象自己实现，同时给 CF_DIB（位图）与 CF_HDROP（临时 PNG 文件），
/// 再用 `IDragSourceHelper` 把跟随光标的图像设成贴图本身。
unsafe fn super_drag(_hwnd: HWND, state: &PinState) {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::Interface;

    dbg_log("super_drag.begin");
    let Some(path) = write_drag_file(state) else {
        dbg_log("super_drag.write_file_failed");
        return;
    };
    dbg_log(&format!("super_drag.file={}", path.display()));
    let file: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let data: windows::Win32::System::Com::IDataObject = PinDataObject {
        pixels: state.surface.pixels().to_vec(),
        width: state.surface.width,
        height: state.surface.height,
        file,
    }
    .into();
    // 跟随光标的缩略图自己画（系统 DragImage 在部分接收方不显示），
    // 所以不再调用 IDragSourceHelper，避免某些环境出现两个图像。
    ghost_show(state);
    let mut effect = 0u32;
    let source: windows::Win32::System::Ole::IDropSource = PinDropSource.into();
    let drag_hr = windows_sys::Win32::System::Ole::DoDragDrop(
        data.as_raw() as *mut c_void,
        source.as_raw() as *mut c_void,
        DROPEFFECT_COPY,
        &mut effect,
    );
    dbg_log(&format!(
        "super_drag.drop hr=0x{:08X} effect=0x{:X}",
        drag_hr, effect
    ));
    ghost_destroy();
    // 拖动图像那块 HGLOBAL 由 helper 交给我们，拖放结束后释放。
    if let Ok(mut slot) = DRAG_IMAGE_MEDIUM.lock() {
        if let Some((_, _, handle)) = slot.take() {
            if handle != 0 {
                windows_sys::Win32::Foundation::GlobalFree(handle as *mut c_void);
            }
        }
    }
}

unsafe fn run_double_click(hwnd: HWND) {
    let Some(state) = state_of(hwnd) else { return };
    if (*state).drag.is_some() {
        return;
    }
    match (*state).double_click {
        DoubleClick::Close => {
            let state_ref = &*state;
            if confirm_close(hwnd, state_ref) {
                DestroyWindow(hwnd);
            }
        }
        DoubleClick::Copy => copy_to_clipboard(&*state),
        DoubleClick::None => {}
    }
}

unsafe fn begin_drag(hwnd: HWND, state: &mut PinState, lparam: LPARAM) {
    let mut point: POINT = std::mem::zeroed();
    GetCursorPos(&mut point);
    let client_x = (lparam & 0xFFFF) as i16 as i32;
    let client_y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
    let mut rect: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut rect);
    let edges = hit_edges(rect.right, rect.bottom, client_x, client_y);
    if edges == 0 && !state.lock.allows_move() {
        return;
    }
    if edges != 0 && !state.lock.allows_resize() {
        return;
    }
    // 只有锁定位置时仍可缩放，此时四边之外不让拖动。
    if edges == 0 && state.lock == PinLock::Position {
        return;
    }
    SetCapture(hwnd);
    SetFocus(hwnd);
    state.drag = Some(Drag {
        start_rect: window_rect(hwnd),
        start_point: point,
        edges,
    });
}

unsafe fn update_drag(hwnd: HWND, state: &mut PinState) {
    let Some(drag) = state.drag.as_ref() else { return };
    let mut point: POINT = std::mem::zeroed();
    GetCursorPos(&mut point);
    let dx = point.x - drag.start_point.x;
    let dy = point.y - drag.start_point.y;
    if drag.edges == 0 {
        let width = drag.start_rect.right - drag.start_rect.left;
        let height = drag.start_rect.bottom - drag.start_rect.top;
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            drag.start_rect.left + dx,
            drag.start_rect.top + dy,
            width,
            height,
            SWP_NOACTIVATE,
        );
    } else {
        let rect = resize_rect(drag.start_rect, drag.edges, dx, dy);
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            SWP_NOACTIVATE,
        );
    }
    shadow_sync(hwnd, state);
}

unsafe fn apply_zoom(hwnd: HWND, state: &mut PinState, delta: i32) {
    if !state.lock.allows_resize() {
        return;
    }
    let zoom = wheel_zoom(state.zoom, delta);
    if (zoom - state.zoom).abs() < f32::EPSILON {
        return;
    }
    let rect = window_rect(hwnd);
    let width = ((state.surface.width as f32 * zoom).round() as i32).max(MIN_SIDE);
    let height = ((state.surface.height as f32 * zoom).round() as i32).max(MIN_SIDE);
    state.zoom = zoom;
    // 缩放后短暂显示百分比，之后自动消失。
    state.zoom_until = GetTickCount() + 900;
    SetTimer(hwnd, TIMER_ZOOM, 80, None);
    // 左上角固定顶点：位置不动，只向右下方伸缩。
    SetWindowPos(
        hwnd,
        HWND_TOPMOST,
        rect.left,
        rect.top,
        width,
        height,
        SWP_NOACTIVATE,
    );
    InvalidateRect(hwnd, std::ptr::null(), 0);
    shadow_sync(hwnd, state);
}

/// 提示条的内边距。
const TAG_PAD_X: i32 = 9;
const TAG_PAD_Y: i32 = 4;

/// 量一段提示文字的尺寸（含内边距）。
unsafe fn tag_size(dc: HDC, text: &str) -> (i32, i32) {
    let wide: Vec<u16> = text.encode_utf16().collect();
    let font = menu_font();
    let old_font = SelectObject(dc, font);
    let mut size: SIZE = std::mem::zeroed();
    GetTextExtentPoint32W(dc, wide.as_ptr(), wide.len() as i32, &mut size);
    SelectObject(dc, old_font);
    (size.cx + TAG_PAD_X * 2, size.cy + TAG_PAD_Y * 2)
}

/// 半透明黑底 + 1px 白框 + 白字的提示条（缩放百分比、OCR 进度与复制结果共用）。
unsafe fn draw_tag(dc: HDC, text: &str, left: i32, top: i32) {
    let wide: Vec<u16> = text.encode_utf16().collect();
    let (width, height) = tag_size(dc, text);
    let tag = RECT {
        left,
        top,
        right: left + width,
        bottom: top + height,
    };
    // 半透明黑底：用 1x1 黑源做 AlphaBlend。
    if let Some(mut black) = Surface::new(1, 1) {
        black.set_pixel(0, 0, 0);
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 190,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        AlphaBlend(
            dc,
            tag.left,
            tag.top,
            tag.right - tag.left,
            tag.bottom - tag.top,
            black.dc(),
            0,
            0,
            1,
            1,
            blend,
        );
    }
    let pen = CreatePen(PS_SOLID, 1, 0x00FF_FFFF);
    let old_pen = SelectObject(dc, pen);
    let old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
    Rectangle(dc, tag.left, tag.top, tag.right, tag.bottom);
    SelectObject(dc, old_brush);
    SelectObject(dc, old_pen);
    DeleteObject(pen);
    let font = menu_font();
    let old_font = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, 0x00FF_FFFF);
    let mut text_rect = tag;
    DrawTextW(
        dc,
        wide.as_ptr(),
        wide.len() as i32,
        &mut text_rect,
        DT_CENTER | DT_VCENTER | DT_SINGLELINE,
    );
    SelectObject(dc, old_font);
}

/// 把图像分辨率的 `source` 按脏区缩放贴到窗口 DC 上（客户区尺寸变化时自动换算）。
unsafe fn blit_client_region(hwnd: HWND, dc: HDC, source: HDC, image: (i32, i32), dirty: RECT) {
    let (width, height) = image;
    if width <= 0 || height <= 0 {
        return;
    }
    let mut client: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut client);
    if client.right <= 0 || client.bottom <= 0 {
        return;
    }
    let mut dst = dirty;
    if dst.right <= dst.left || dst.bottom <= dst.top {
        dst = client;
    }
    let sx = (dst.left as f32 * width as f32 / client.right as f32).floor() as i32;
    let sy = (dst.top as f32 * height as f32 / client.bottom as f32).floor() as i32;
    let sw = ((dst.right as f32 * width as f32 / client.right as f32).ceil() as i32 - sx)
        .clamp(1, width - sx.min(width - 1));
    let sh = ((dst.bottom as f32 * height as f32 / client.bottom as f32).ceil() as i32 - sy)
        .clamp(1, height - sy.min(height - 1));
    SetStretchBltMode(dc, HALFTONE);
    StretchBlt(
        dc,
        dst.left,
        dst.top,
        dst.right - dst.left,
        dst.bottom - dst.top,
        source,
        sx,
        sy,
        sw,
        sh,
        SRCCOPY,
    );
}

unsafe fn paint(hwnd: HWND, state: &mut PinState) {
    let mut ps: PAINTSTRUCT = std::mem::zeroed();
    let dc = BeginPaint(hwnd, &mut ps);
    let has_annotations = state.annotating || (!state.doc.items.is_empty() && !state.annotations_hidden);
    if has_annotations {
        // 标注画在图像分辨率上，再按脏区缩放上屏。
        paint_composite(hwnd, dc, state, ps.rcPaint);
    } else {
        // 有文本选区时贴「底图 + 高亮」的合成层，否则直接贴原图；
        // 两者都只重贴脏区，拖选时不会整窗重绘（之前会闪）。
        let source = match state.text_overlay.as_ref() {
            Some(overlay) => overlay.dc(),
            None => state.surface.dc(),
        };
        blit_client_region(
            hwnd,
            dc,
            source,
            (state.surface.width, state.surface.height),
            ps.rcPaint,
        );
    }
    if GetTickCount() < state.zoom_until {
        draw_tag(dc, &format!("缩放：{:.0}%", state.zoom * 100.0), 8, 8);
    }
    if let Some((text, until)) = &state.hint {
        if GetTickCount() < *until {
            let mut client: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut client);
            let (_, height) = tag_size(dc, text);
            let top = (client.bottom - 8 - height).max(8);
            draw_tag(dc, text, 8, top);
        }
    }
    if state.editing.is_some() {
        draw_text_edit(dc, state);
    }
    EndPaint(hwnd, &ps);
    let mut client: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut client);
    state.draft_rect = draft_client_rect(state, client);
}

#[derive(Clone, Copy)]
enum Process {
    RotateLeft,
    RotateRight,
    FlipHorizontal,
    FlipVertical,
}

/// 旋转/翻转：按目标像素反查源像素，重新生成两种行序的像素。
fn processed(source: &[u8], width: i32, height: i32, kind: Process) -> PinImage {
    let (ow, oh) = (width, height);
    let (nw, nh) = match kind {
        Process::RotateLeft | Process::RotateRight => (oh, ow),
        _ => (ow, oh),
    };
    let mut top_down = vec![0u8; (nw * nh * 4) as usize];
    for ny in 0..nh {
        for nx in 0..nw {
            let (sx, sy) = match kind {
                Process::RotateRight => (ny, oh - 1 - nx),
                Process::RotateLeft => (ow - 1 - ny, nx),
                Process::FlipHorizontal => (ow - 1 - nx, ny),
                Process::FlipVertical => (nx, oh - 1 - ny),
            };
            let src = ((sy * ow + sx) * 4) as usize;
            let dst = ((ny * nw + nx) * 4) as usize;
            top_down[dst..dst + 4].copy_from_slice(&source[src..src + 4]);
        }
    }
    PinImage {
        width: nw,
        height: nh,
        top_down,
    }
}

/// 换掉贴图内容（旋转/翻转/重置）：重建绘制用的 DIB，窗口左上角不动，宽高跟着换。
unsafe fn install_image(hwnd: HWND, state: &mut PinState, next: PinImage) {
    let rect = window_rect(hwnd);
    let zoom = state.zoom;
    let width = ((next.width as f32 * zoom).round() as i32).max(MIN_SIDE);
    let height = ((next.height as f32 * zoom).round() as i32).max(MIN_SIDE);
    if let Some(mut surface) = Surface::new(next.width, next.height) {
        surface.pixels_mut().copy_from_slice(&next.top_down);
        state.surface = surface;
    }
    // 图像换了（旋转/翻转/重置），标注合成缓存必须重做。
    state.annot_dirty = true;
    // 包围盒是按旧图算的，OCR 结果与选区一并作废。
    state.ocr = OcrLayer::Idle;
    state.ocr_seq = state.ocr_seq.wrapping_add(1);
    state.ocr_copy_all = false;
    state.text_sel.clear();
    state.text_anchor = None;
    state.text_drag = None;
    state.text_overlay = None;
    state.text_rect = None;
    SetWindowPos(
        hwnd,
        HWND_TOPMOST,
        rect.left,
        rect.top,
        width,
        height,
        SWP_NOACTIVATE,
    );
    InvalidateRect(hwnd, std::ptr::null(), 0);
    shadow_sync(hwnd, state);
}

/// 右键菜单的一个条目。菜单项用 owner-draw，左右留白按这里的小尺寸走，
/// 系统原生菜单的勾选列与箭头列太宽（用户要求收紧）。
struct MenuEntry {
    text: Vec<u16>,
    checked: bool,
    grayed: bool,
    submenu: bool,
    separator: bool,
}

impl MenuEntry {
    fn item(text: &str, grayed: bool, checked: bool) -> Box<Self> {
        Box::new(Self {
            text: text.encode_utf16().collect(),
            checked,
            grayed,
            submenu: false,
            separator: false,
        })
    }

    fn popup(text: &str) -> Box<Self> {
        Box::new(Self {
            text: text.encode_utf16().collect(),
            checked: false,
            grayed: false,
            submenu: true,
            separator: false,
        })
    }

    fn separator() -> Box<Self> {
        Box::new(Self {
            text: Vec::new(),
            checked: false,
            grayed: false,
            submenu: false,
            separator: true,
        })
    }
}

// 紧凑版式参数（逻辑像素，随 DPI 缩放见 `menu_scale`）。
const MENU_CHECK_W: i32 = 14;
const MENU_LEFT_PAD: i32 = 3;
const MENU_RIGHT_PAD: i32 = 4;
const MENU_ARROW_W: i32 = 9;
const MENU_ROW_PAD: i32 = 4;

/// 菜单字体：优先用系统菜单字体，取不到就退回默认 GUI 字体。
fn menu_font() -> HFONT {
    static FONT: OnceLock<usize> = OnceLock::new();
    *FONT.get_or_init(|| unsafe {
        let scale = menu_scale();
        let height = -((12.0 * scale).round() as i32);
        let face = widen("Microsoft YaHei UI");
        let font = CreateFontW(
            height,
            0,
            0,
            0,
            FW_NORMAL as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            OUT_DEFAULT_PRECIS as u32,
            CLIP_DEFAULT_PRECIS as u32,
            CLEARTYPE_QUALITY as u32,
            (DEFAULT_PITCH | FF_DONTCARE) as u32,
            face.as_ptr(),
        );
        if !font.is_null() {
            return font as usize;
        }
        // 字体建不出来时退回系统菜单字体，至少保证可读。
        let mut metrics: NONCLIENTMETRICSW = std::mem::zeroed();
        metrics.cbSize = std::mem::size_of::<NONCLIENTMETRICSW>() as u32;
        if SystemParametersInfoW(
            SPI_GETNONCLIENTMETRICS,
            metrics.cbSize,
            &mut metrics as *mut _ as *mut c_void,
            0,
        ) != 0
        {
            let fallback = CreateFontIndirectW(&metrics.lfMenuFont);
            if !fallback.is_null() {
                return fallback as usize;
            }
        }
        GetStockObject(DEFAULT_GUI_FONT) as usize
    }) as HFONT
}

/// 每个菜单项的数据指针在菜单销毁前必须有效，这里持有 Box。
struct MenuStore(Vec<*mut MenuEntry>);

impl MenuStore {
    fn new() -> Self {
        Self(Vec::new())
    }

    fn keep(&mut self, entry: Box<MenuEntry>) -> *const u16 {
        let raw = Box::into_raw(entry);
        self.0.push(raw);
        raw as *const u16
    }
}

impl Drop for MenuStore {
    fn drop(&mut self) {
        for raw in self.0.drain(..) {
            // 菜单已销毁，条目数据可以释放。
            drop(unsafe { Box::from_raw(raw) });
        }
    }
}

unsafe fn append_entry(
    store: &mut MenuStore,
    menu: HMENU,
    id: usize,
    entry: Box<MenuEntry>,
) {
    let grayed = entry.grayed;
    let submenu = entry.submenu;
    let separator = entry.separator;
    let data = store.keep(entry);
    let mut flags = MF_OWNERDRAW;
    if grayed {
        // owner-draw 下 MF_GRAYED 仍会被高亮选中，用 MF_DISABLED 才真正不可点。
        flags |= MF_DISABLED;
    }
    if submenu {
        flags |= MF_POPUP;
    }
    if separator {
        flags = MF_OWNERDRAW | MF_DISABLED;
    }
    AppendMenuW(menu, flags, id, data);
}

/// 菜单项尺寸：文字宽 + 固定的小内边距，勾选列与箭头列都按窄口径。
unsafe fn measure_menu_item(hwnd: HWND, lparam: LPARAM) -> LRESULT {
    let measure = &mut *(lparam as *mut MEASUREITEMSTRUCT);
    let entry = &*(measure.itemData as *const MenuEntry);
    if entry.separator {
        measure.itemWidth = 1;
        measure.itemHeight = (9.0 * menu_scale()) as u32;
        return 1;
    }
    let scale = menu_scale();
    let dc = GetDC(hwnd);
    if dc.is_null() {
        return 1;
    }
    let font = menu_font();
    let old = SelectObject(dc, font);
    let mut size: SIZE = std::mem::zeroed();
    GetTextExtentPoint32W(dc, entry.text.as_ptr(), entry.text.len() as i32, &mut size);
    SelectObject(dc, old);
    ReleaseDC(hwnd, dc);
    let arrow = if entry.submenu { MENU_ARROW_W } else { 0 };
    measure.itemWidth = ((((MENU_LEFT_PAD + MENU_CHECK_W + MENU_RIGHT_PAD + arrow) as f32
        * scale) as i32)
        + size.cx) as u32;
    measure.itemHeight = (size.cy as f32 + (MENU_ROW_PAD * 2) as f32 * scale) as u32;
    1
}

unsafe fn draw_menu_item(_hwnd: HWND, lparam: LPARAM) -> LRESULT {
    let draw = &mut *(lparam as *mut DRAWITEMSTRUCT);
    let entry = &*(draw.itemData as *const MenuEntry);
    let selected = draw.itemState & ODS_SELECTED != 0;
    let scale = menu_scale();
    if entry.separator {
        let brush = GetSysColorBrush(COLOR_3DSHADOW);
        let rect = RECT {
            left: draw.rcItem.left + (4.0 * scale) as i32,
            top: (draw.rcItem.top + draw.rcItem.bottom) / 2,
            right: draw.rcItem.right - (4.0 * scale) as i32,
            bottom: (draw.rcItem.top + draw.rcItem.bottom) / 2 + 1,
        };
        FillRect(draw.hDC, &rect, brush);
        return 1;
    }
    let background = if selected {
        GetSysColorBrush(COLOR_HIGHLIGHT)
    } else {
        GetSysColorBrush(COLOR_MENU)
    };
    FillRect(draw.hDC, &draw.rcItem, background);
    let font = menu_font();
    let old_font = SelectObject(draw.hDC, font);
    SetBkMode(draw.hDC, TRANSPARENT as i32);
    let color = if entry.grayed {
        GetSysColor(COLOR_GRAYTEXT)
    } else if selected {
        GetSysColor(COLOR_HIGHLIGHTTEXT)
    } else {
        GetSysColor(COLOR_MENUTEXT)
    };
    SetTextColor(draw.hDC, color);
    if entry.checked {
        let tick = widen("✓");
        let mut rect = RECT {
            left: draw.rcItem.left + (MENU_LEFT_PAD as f32 * scale) as i32,
            top: draw.rcItem.top,
            right: draw.rcItem.left
                + ((MENU_LEFT_PAD + MENU_CHECK_W) as f32 * scale) as i32,
            bottom: draw.rcItem.bottom,
        };
        DrawTextW(
            draw.hDC,
            tick.as_ptr(),
            tick.len() as i32 - 1,
            &mut rect,
            DT_LEFT | DT_VCENTER | DT_SINGLELINE,
        );
    }
    let mut text_rect = RECT {
        left: draw.rcItem.left
            + ((MENU_LEFT_PAD + MENU_CHECK_W) as f32 * scale) as i32,
        top: draw.rcItem.top,
        right: draw.rcItem.right - (MENU_RIGHT_PAD as f32 * scale) as i32,
        bottom: draw.rcItem.bottom,
    };
    DrawTextW(
        draw.hDC,
        entry.text.as_ptr(),
        entry.text.len() as i32,
        &mut text_rect,
        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
    );
    // 子菜单箭头由系统绘制（owner-draw 的弹出项系统仍会画），这里不能再自己画，
    // 否则会出现两个箭头；宽度只在 measure 里预留。
    SelectObject(draw.hDC, old_font);
    1
}

/// 菜单按 96 DPI 设计，实际按当前 DPI 放大。
fn menu_scale() -> f32 {
    unsafe {
        let dpi = GetDpiForWindow(GetForegroundWindow());
        if dpi == 0 {
            1.0
        } else {
            dpi as f32 / 96.0
        }
    }
}

/// 已经有识别结果时克隆一份 `Arc`，避免借用与可变借用打架。
fn ready_text(state: &PinState) -> Option<Arc<ocr::Text>> {
    match &state.ocr {
        OcrLayer::Ready(text) => Some(Arc::clone(text)),
        _ => None,
    }
}

/// 贴图上的临时提示：2 秒后自动消失。
unsafe fn show_hint(hwnd: HWND, state: &mut PinState, text: &str) {
    state.hint = Some((text.to_owned(), GetTickCount() + 2000));
    SetTimer(hwnd, TIMER_HINT, 100, None);
}

/// 需要时启动一次 OCR（后台线程），`select_all` 为真时识别完自动全选。
/// `quiet` 用于贴图刚创建时的预识别：不弹提示，只在右键菜单里显示「正在检测文本」。
unsafe fn ensure_ocr(hwnd: HWND, state: &mut PinState, select_all: bool, quiet: bool) {
    match &state.ocr {
        OcrLayer::Ready(_) => {
            if select_all {
                select_all_text(hwnd, state);
            }
            return;
        }
        OcrLayer::Running => {
            // 已经在识别：记下这次要不要顺手全选，结果回来时一起处理。
            state.ocr_copy_all |= select_all;
            if !quiet {
                show_hint(hwnd, state, "正在识别文字…");
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
            return;
        }
        OcrLayer::Idle | OcrLayer::Failed => {}
    }
    state.ocr_seq = state.ocr_seq.wrapping_add(1);
    let seq = state.ocr_seq;
    state.ocr = OcrLayer::Running;
    state.ocr_copy_all = select_all;
    state.text_sel.clear();
    state.text_anchor = None;
    let pixels = state.surface.pixels().to_vec();
    let (width, height) = (state.surface.width, state.surface.height);
    let target = hwnd as isize;
    if !quiet {
        show_hint(hwnd, state, "正在识别文字…");
    }
    InvalidateRect(hwnd, std::ptr::null(), 0);
    std::thread::spawn(move || {
        let result = ocr::recognize(&pixels, width, height);
        let outcome = Box::new(OcrOutcome { seq, result });
        PostMessageW(
            target as HWND,
            WM_PIN_OCR,
            0,
            Box::into_raw(outcome) as isize,
        );
    });
}

/// 把文本写进剪贴板并给出结果提示。
unsafe fn copy_text_with_hint(hwnd: HWND, state: &mut PinState, content: &str) {
    let content = content.trim();
    if content.is_empty() {
        show_hint(hwnd, state, "未识别到文字");
        InvalidateRect(hwnd, std::ptr::null(), 0);
        return;
    }
    let count = content
        .chars()
        .filter(|value| !value.is_whitespace())
        .count();
    match super::clipboard_image::copy_text(content) {
        Ok(()) => show_hint(hwnd, state, &format!("已复制 {count} 字")),
        Err(error) => show_hint(hwnd, state, &error),
    }
    InvalidateRect(hwnd, std::ptr::null(), 0);
}

/// 复制当前选中的词。
unsafe fn copy_selection(hwnd: HWND, state: &mut PinState) {
    if state.text_sel.is_empty() {
        return;
    }
    let Some(text) = ready_text(state) else {
        return;
    };
    let content = ocr::selected_text(&text, &state.text_sel);
    copy_text_with_hint(hwnd, state, &content);
}

/// 「选择所有文本」：选中全部字符；是否顺手复制由「选中后自动复制」开关决定。
unsafe fn select_all_text(hwnd: HWND, state: &mut PinState) {
    let Some(text) = ready_text(state) else {
        ensure_ocr(hwnd, state, true, false);
        return;
    };
    if text.is_empty() {
        show_hint(hwnd, state, "未识别到文字");
        InvalidateRect(hwnd, std::ptr::null(), 0);
        return;
    }
    state.text_sel = (0..text.words.len()).collect();
    update_text_selection_view(hwnd, state);
    // 与划词共用同一个开关：关掉时只全选，不写剪贴板。
    if auto_copy_text() {
        let content = ocr::all_text(&text);
        copy_text_with_hint(hwnd, state, &content);
    }
}

/// 识别完成后统一处理：全选（按开关决定是否复制）、或静默把结果挂上去。
unsafe fn finish_ocr(hwnd: HWND, state: &mut PinState, text: ocr::Text, select_all: bool) {
    let count = text.words.len();
    let text = Arc::new(text);
    state.ocr = OcrLayer::Ready(Arc::clone(&text));
    if select_all {
        if count == 0 {
            show_hint(hwnd, state, "未识别到文字");
        } else {
            state.text_sel = (0..count).collect();
            update_text_selection_view(hwnd, state);
            // 「选中后自动复制」关闭时只全选，复制交给用户 Ctrl+C。
            if auto_copy_text() {
                let content = ocr::all_text(&text);
                copy_text_with_hint(hwnd, state, &content);
            }
        }
    } else if count == 0 {
        show_hint(hwnd, state, "未识别到文字");
    } else {
        dbg_log(&format!("ocr.ready chars={count} lines={}", text.lines.len()));
    }
    update_text_selection_view(hwnd, state);
    InvalidateRect(hwnd, std::ptr::null(), 0);
}

/// 光标位置最近的词：优先命中包围盒，否则取中心最近的。
fn nearest_word(text: &ocr::Text, point: (i32, i32)) -> Option<usize> {
    let mut best: Option<(i64, usize)> = None;
    for (index, word) in text.words.iter().enumerate() {
        if word.contains(point.0, point.1) {
            return Some(index);
        }
        let (center_x, center_y) = word.center();
        let dx = (center_x - point.0) as i64;
        let dy = (center_y - point.1) as i64;
        let distance = dx * dx + dy * dy;
        if best.map(|(value, _)| distance < value).unwrap_or(true) {
            best = Some((distance, index));
        }
    }
    best.map(|(_, index)| index)
}

/// 按「起点词 → 当前词」的阅读顺序更新选区。
fn update_selection(state: &mut PinState) {
    let Some(text) = ready_text(state) else {
        return;
    };
    let Some(anchor) = state.text_anchor else {
        return;
    };
    let Some(point) = state.text_drag else {
        return;
    };
    let Some(current) = nearest_word(&text, point) else {
        return;
    };
    let (from, to) = if anchor <= current {
        (anchor, current)
    } else {
        (current, anchor)
    };
    state.text_sel = (from..=to).collect();
}

/// 把当前选区画进离屏高亮层（底图 + 半透明蓝底）。
/// 选区为空时直接释放该层，回到「只贴原图」的快路径。
unsafe fn refresh_text_overlay(state: &mut PinState) {
    let (width, height) = (state.surface.width, state.surface.height);
    if width <= 0 || height <= 0 {
        state.text_overlay = None;
        return;
    }
    let Some(text) = ready_text(state) else {
        state.text_overlay = None;
        return;
    };
    if state.text_sel.is_empty() {
        state.text_overlay = None;
        return;
    }
    // 尺寸变了（旋转/翻转后）或还没有缓存时重新分配。
    let overlay = match state.text_overlay.take() {
        Some(surface) if (surface.width, surface.height) == (width, height) => surface,
        _ => match Surface::new(width, height) {
            Some(surface) => surface,
            None => return,
        },
    };
    let copied = BitBlt(
        overlay.dc(),
        0,
        0,
        width,
        height,
        state.surface.dc(),
        0,
        0,
        SRCCOPY,
    );
    if copied == 0 {
        return;
    }
    let Some(mut brush) = Surface::new(1, 1) else {
        return;
    };
    brush.set_pixel(TEXT_SELECT_COLOR.0, TEXT_SELECT_COLOR.1, TEXT_SELECT_COLOR.2);
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 96,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    for &index in &state.text_sel {
        let Some(word) = text.words.get(index) else {
            continue;
        };
        AlphaBlend(
            overlay.dc(),
            word.x,
            word.y,
            word.width.max(1),
            word.height.max(1),
            brush.dc(),
            0,
            0,
            1,
            1,
            blend,
        );
    }
    state.text_overlay = Some(overlay);
}

/// 选区在客户区占的矩形（按当前缩放换算）。
fn selection_client_rect(state: &PinState) -> Option<RECT> {
    let text = ready_text(state)?;
    let zoom = state.zoom.max(0.01);
    let mut union: Option<RECT> = None;
    for &index in &state.text_sel {
        let Some(word) = text.words.get(index) else {
            continue;
        };
        let rect = RECT {
            left: (word.x as f32 * zoom).round() as i32,
            top: (word.y as f32 * zoom).round() as i32,
            right: ((word.x + word.width) as f32 * zoom).round() as i32,
            bottom: ((word.y + word.height) as f32 * zoom).round() as i32,
        };
        union = union_rect(union, Some(rect));
    }
    union
}

/// 选区变化后：重建高亮层，并只刷新「旧选区 ∪ 新选区」，避免整窗重绘导致闪烁。
unsafe fn update_text_selection_view(hwnd: HWND, state: &mut PinState) {
    refresh_text_overlay(state);
    let next = selection_client_rect(state);
    let dirty = union_rect(state.text_rect, next);
    state.text_rect = next;
    let ptr = dirty
        .as_ref()
        .map_or(std::ptr::null(), |rect| rect as *const RECT);
    InvalidateRect(hwnd, ptr, 0);
}

/// 贴图的右键菜单：文本选择、图像处理、标注、窗口选项。
unsafe fn show_menu(hwnd: HWND, state: &PinState) {
    let menu = CreatePopupMenu();
    let process = CreatePopupMenu();
    if menu.is_null() || process.is_null() {
        return;
    }
    let mut store = MenuStore::new();
    append_entry(
        &mut store,
        process,
        MENU_ROTATE_LEFT,
        MenuEntry::item("向左旋转", false, false),
    );
    append_entry(
        &mut store,
        process,
        MENU_ROTATE_RIGHT,
        MenuEntry::item("向右旋转", false, false),
    );
    append_entry(
        &mut store,
        process,
        MENU_FLIP_H,
        MenuEntry::item("水平翻转", false, false),
    );
    append_entry(
        &mut store,
        process,
        MENU_FLIP_V,
        MenuEntry::item("垂直翻转", false, false),
    );
    append_entry(&mut store, process, 0, MenuEntry::separator());
    append_entry(
        &mut store,
        process,
        MENU_RESET_PROCESS,
        MenuEntry::item("重置所有处理", false, false),
    );

    if matches!(state.ocr, OcrLayer::Running) {
        // 识别中：两项先让位给一条灰色占位（与 PixPin 一致，避免中途点空）。
        append_entry(
            &mut store,
            menu,
            0,
            MenuEntry::item("正在检测文本", true, false),
        );
    } else {
        append_entry(
            &mut store,
            menu,
            MENU_SELECT_ALL_TEXT,
            MenuEntry::item("选择所有文本", false, false),
        );
        append_entry(
            &mut store,
            menu,
            MENU_TEXT_SELECTABLE,
            MenuEntry::item("文本可选择", false, state.text_select),
        );
        append_entry(
            &mut store,
            menu,
            MENU_AUTO_COPY_TEXT,
            MenuEntry::item("选中后自动复制", false, auto_copy_text()),
        );
    }
    append_entry(&mut store, menu, 0, MenuEntry::separator());
    append_entry(
        &mut store,
        menu,
        process as usize,
        MenuEntry::popup("图像处理"),
    );
    append_entry(
        &mut store,
        menu,
        MENU_COPY_IMAGE,
        MenuEntry::item("复制图像", false, false),
    );
    append_entry(
        &mut store,
        menu,
        MENU_SAVE_AS,
        MenuEntry::item("图像另存为…", false, false),
    );
    append_entry(
        &mut store,
        menu,
        MENU_SEND_BOUND,
        MenuEntry::item(
            "发送到绑定设备",
            !crate::lan_share::screenshot_send_available(),
            false,
        ),
    );
    append_entry(&mut store, menu, 0, MenuEntry::separator());
    append_entry(
        &mut store,
        menu,
        MENU_ANNOTATE,
        MenuEntry::item("标注", false, state.annotating),
    );
    append_entry(
        &mut store,
        menu,
        MENU_HIDE_ANNOTATION,
        MenuEntry::item("隐藏标注", false, state.annotations_hidden),
    );
    append_entry(&mut store, menu, 0, MenuEntry::separator());
    append_entry(
        &mut store,
        menu,
        MENU_SHADOW,
        MenuEntry::item("窗口阴影", false, state.shadow_enabled),
    );
    append_entry(
        &mut store,
        menu,
        MENU_LOCK,
        MenuEntry::item("锁定", false, state.lock != PinLock::None),
    );
    append_entry(&mut store, menu, 0, MenuEntry::separator());
    append_entry(
        &mut store,
        menu,
        MENU_CLOSE,
        MenuEntry::item("关闭", false, false),
    );

    // owner-draw 的条目要报告宽度，菜单宽取各项最大宽度。
    let mut point: POINT = std::mem::zeroed();
    GetCursorPos(&mut point);
    // 不用 TPM_RETURNCMD：命令统一走 WM_COMMAND，右键菜单与外部投递的行为一致。
    TrackPopupMenuEx(
        menu,
        TPM_RIGHTBUTTON,
        point.x,
        point.y,
        hwnd,
        std::ptr::null_mut(),
    );
    // DestroyMenu 会连带回收用 MF_POPUP 挂上的子菜单。
    DestroyMenu(menu);
}

/// 「发送到绑定设备」：先把贴图编码成临时 PNG，再交给互传发送。
unsafe fn send_to_bound_device(state: &PinState) -> Result<(), String> {
    let png = super::save::encode_png(
        state.surface.pixels(),
        state.surface.width as u32,
        state.surface.height as u32,
    )?;
    let dir = std::env::temp_dir().join("lwt-pin-share");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建临时目录失败: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("Pin_{stamp}.png"));
    std::fs::write(&path, &png).map_err(|error| format!("写临时文件失败: {error}"))?;
    crate::lan_share::send_screenshot_file_to_bound_device(&path.to_string_lossy())
}

/// 「图像另存为…」：系统保存对话框，默认按贴图名字模板生成文件名。
unsafe fn save_as(hwnd: HWND, state: &PinState) {
    let default_name = super::save::render_file_name("Pin_$yyyy$-$MM$-$dd$_$HH$-$mm$-$ss$");
    let mut buffer = [0u16; 520];
    for (index, unit) in default_name.encode_utf16().take(510).enumerate() {
        buffer[index] = unit;
    }
    let filter: Vec<u16> = "PNG 图片 (*.png)\0*.png\0所有文件 (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let extension: Vec<u16> = "png\0".encode_utf16().collect();
    let title: Vec<u16> = "贴图另存为".encode_utf16().collect();
    let mut dialog: OPENFILENAMEW = std::mem::zeroed();
    dialog.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    dialog.hwndOwner = hwnd;
    dialog.lpstrFilter = filter.as_ptr();
    dialog.nFilterIndex = 1;
    dialog.lpstrFile = buffer.as_mut_ptr();
    dialog.nMaxFile = buffer.len() as u32;
    dialog.lpstrDefExt = extension.as_ptr();
    dialog.lpstrTitle = title.as_ptr();
    dialog.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_EXPLORER;
    if GetSaveFileNameW(&mut dialog) == 0 {
        return;
    }
    let length = buffer.iter().position(|value| *value == 0).unwrap_or(0);
    let path = String::from_utf16_lossy(&buffer[..length]);
    if let Ok(png) = super::save::encode_png(
        state.surface.pixels(),
        state.surface.width as u32,
        state.surface.height as u32,
    ) {
        let _ = std::fs::write(path, png);
    }
}

/// 勾选/取消「文本可选择」：勾上时先确保有 OCR 结果，并与标注模式互斥。
unsafe fn toggle_text_select(hwnd: HWND, state: &mut PinState) {
    state.text_select = !state.text_select;
    state.text_drag = None;
    state.text_anchor = None;
    if state.annotating {
        // 两套交互都吃左键，同时开着会互相抢；进入文本选择先退出标注。
        exit_annotating(state);
    }
    if state.text_select {
        ensure_ocr(hwnd, state, false, false);
    } else {
        state.text_sel.clear();
        update_text_selection_view(hwnd, state);
    }
    InvalidateRect(hwnd, std::ptr::null(), 0);
}

unsafe fn handle_menu(hwnd: HWND, state: &mut PinState, command: usize) {
    match command {
        MENU_SELECT_ALL_TEXT => select_all_text(hwnd, state),
        MENU_TEXT_SELECTABLE => toggle_text_select(hwnd, state),
        MENU_AUTO_COPY_TEXT => {
            let next = !auto_copy_text();
            set_auto_copy_text(next);
            persist_auto_copy(next);
            // 关掉时把已有选区留着，用户自己 Ctrl+C；这里只需重开菜单看勾选状态。
            InvalidateRect(hwnd, std::ptr::null(), 0);
        }
        MENU_ROTATE_LEFT => {
            let next = processed(state.surface.pixels(), state.surface.width, state.surface.height, Process::RotateLeft);
            install_image(hwnd, state, next);
        }
        MENU_ROTATE_RIGHT => {
            let next = processed(state.surface.pixels(), state.surface.width, state.surface.height, Process::RotateRight);
            install_image(hwnd, state, next);
        }
        MENU_FLIP_H => {
            let next = processed(state.surface.pixels(), state.surface.width, state.surface.height, Process::FlipHorizontal);
            install_image(hwnd, state, next);
        }
        MENU_FLIP_V => {
            let next = processed(state.surface.pixels(), state.surface.width, state.surface.height, Process::FlipVertical);
            install_image(hwnd, state, next);
        }
        MENU_RESET_PROCESS => {
            let next = (*state.original).clone();
            install_image(hwnd, state, next);
        }
        MENU_COPY_IMAGE => copy_to_clipboard(state),
        MENU_SAVE_AS => save_as(hwnd, state),
        MENU_SEND_BOUND => {
            match send_to_bound_device(state) {
                Ok(()) => show_hint(hwnd, state, "已发送到绑定设备"),
                Err(error) => show_hint(
                    hwnd,
                    state,
                    &format!(
                        "发送失败：{}",
                        crate::windows_notification::friendly_share_error(&error)
                    ),
                ),
            }
        }
        MENU_ANNOTATE => {
            if state.annotating {
                exit_annotating(state);
            } else {
                // 标注与文本选择互斥。
                state.text_select = false;
                state.text_drag = None;
                state.text_anchor = None;
                state.text_sel.clear();
                state.annotating = true;
                state.cursor = None;
            }
            touch_annot(state);
            toolbar_refresh(hwnd, state);
            InvalidateRect(hwnd, std::ptr::null(), 0);
        }
        MENU_HIDE_ANNOTATION => {
            state.annotations_hidden = !state.annotations_hidden;
            touch_annot(state);
            InvalidateRect(hwnd, std::ptr::null(), 0);
        }
        MENU_SHADOW => {
            state.shadow_enabled = !state.shadow_enabled;
            state.shadow_key = (0, 0, -1, -1);
            if state.shadow_enabled {
                state.glow_until = GetTickCount() + GLOW_MS;
                SetTimer(hwnd, TIMER_GLOW, 40, None);
            }
            shadow_sync(hwnd, state);
        }
        MENU_LOCK => {
            state.lock = if state.lock == PinLock::None {
                PinLock::All
            } else {
                PinLock::None
            };
            // 锁定状态决定焦点态阴影颜色，切换后立刻重画（蓝 ↔ 金）。
            shadow_sync(hwnd, state);
        }
        MENU_CLOSE => {
            if confirm_close(hwnd, state) {
                DestroyWindow(hwnd);
            }
        }
        _ => {}
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            if let Some(state) = state_of(hwnd) {
                paint(hwnd, &mut *state);
            }
            0
        }
        WM_WINDOWPOSCHANGED => {
            // 拖动/缩放/缩放倍率变化都走这里：工具栏小窗跟着贴图窗口重新贴合。
            if let Some(state) = state_of(hwnd) {
                if (*state).annotating {
                    toolbar_refresh(hwnd, &mut *state);
                }
            }
            DefWindowProcW(hwnd, msg, wp, lp)
        }
        WM_LBUTTONDOWN => {
            if let Some(state) = state_of(hwnd) {
                let x = (lp & 0xFFFF) as i16 as i32;
                let y = ((lp >> 16) & 0xFFFF) as i16 as i32;
                // 已经选中过文本时，落到非文字区域这一下就取消选区（窗口内的点击才管）。
                if !(*state).text_sel.is_empty() {
                    let zoom = (*state).zoom.max(0.01);
                    let point = ((x as f32 / zoom) as i32, (y as f32 / zoom) as i32);
                    let inside_word = ready_text(&*state)
                        .map(|text| {
                            text.words
                                .iter()
                                .any(|word| word.contains(point.0, point.1))
                        })
                        .unwrap_or(false);
                    if !inside_word {
                        (*state).text_sel.clear();
                        (*state).text_anchor = None;
                        update_text_selection_view(hwnd, &mut *state);
                    }
                }
                if (*state).text_select && !(*state).annotating {
                    let zoom = (*state).zoom.max(0.01);
                    let point = ((x as f32 / zoom) as i32, (y as f32 / zoom) as i32);
                    // 窗口边缘留给缩放/拖动，不参与划词。
                    let mut client: RECT = std::mem::zeroed();
                    GetClientRect(hwnd, &mut client);
                    let near_edge = x < EDGE
                        || y < EDGE
                        || x >= client.right - EDGE
                        || y >= client.bottom - EDGE;
                    // 只有点中文字才进入划词；空白/图片区域仍然拖动窗口。
                    let hit = if near_edge {
                        None
                    } else {
                        ready_text(&*state).and_then(|text| {
                            text.words
                                .iter()
                                .position(|word| word.contains(point.0, point.1))
                        })
                    };
                    if let Some(index) = hit {
                        (*state).text_anchor = Some(index);
                        (*state).text_drag = Some(point);
                        (*state).text_sel.clear();
                        update_text_selection_view(hwnd, &mut *state);
                        SetCapture(hwnd);
                        return 0;
                    }
                    if ready_text(&*state).is_none() {
                        // 还没识别完：确认识别在跑，这一下按普通拖动处理。
                        ensure_ocr(hwnd, &mut *state, false, false);
                    }
                }
                if (*state).annotating {
                    // 工具栏在独立小窗里，这里的点击都落在画布上。
                    if (*state).line_menu_open || (*state).arrow_menu_open {
                        // 菜单外的这一下只负责收起菜单。
                        (*state).line_menu_open = false;
                        (*state).arrow_menu_open = false;
                        touch_annot(&mut *state);
                        toolbar_refresh(hwnd, &mut *state);
                        return 0;
                    }
                    let zoom = (*state).zoom.max(0.01);
                    let point = (
                        (x as f32 / zoom) as i32,
                        (y as f32 / zoom) as i32,
                    );
                    // 正在编辑文字时，点别处先提交当前文字。
                    if (*state).editing.is_some() {
                        finish_text_edit(hwnd, &mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    if (*state).delete_mode {
                        // 删除模式下点哪条删哪条。
                        if let Some(index) = (*state).doc.hit_test(point.0, point.1) {
                            (*state).doc.delete_at(index);
                            touch_annot(&mut *state);
                            InvalidateRect(hwnd, std::ptr::null(), 0);
                        }
                        return 0;
                    }
                    let Some(tool) = (*state).doc.tool() else {
                        // 没选工具时拖动仍然移动窗口。
                        begin_drag(hwnd, &mut *state, lp);
                        return 0;
                    };
                    if tool == Shape::Text {
                        start_text_edit(hwnd, &mut *state, point);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    if tool == Shape::Serial {
                        // 序号：单击落号，编号自增。
                        let number = (*state).doc.next_serial();
                        let mut item = annotation::Item::new(
                            Shape::Serial,
                            vec![point],
                            (*state).doc.color(),
                            (*state).doc.width(),
                        );
                        item.text = number.to_string();
                        (*state).doc.push(item);
                        touch_annot(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    if tool == Shape::Polyline {
                        // 折线与截图一致：单击逐个落折点，双击/右键/回车收尾。
                        if (*state).draft.is_empty() {
                            (*state).draft = vec![point];
                        } else {
                            (*state).draft.push(point);
                        }
                        (*state).draft_cursor = Some(point);
                        touch_annot(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    (*state).draft = vec![point];
                    (*state).draft_cursor = Some(point);
                    touch_annot(&mut *state);
                    SetCapture(hwnd);
                    return 0;
                }
                if GetKeyState(VK_CONTROL as i32) < 0 {
                    // Ctrl + 拖动 = 超级拖放：把这张图当文件拖给其它程序，窗口本身不动。
                    super_drag(hwnd, &*state);
                    // 拖放期间按 Esc 是「取消拖放」，结束后可能还会落到窗口上，先挡一下。
                    (*state).escape_guard = GetTickCount() + 400;
                } else {
                    begin_drag(hwnd, &mut *state, lp);
                }
            }
            0
        }
        WM_MOUSEMOVE => {
            if let Some(state) = state_of(hwnd) {
                let x = (lp & 0xFFFF) as i16 as i32;
                let y = ((lp >> 16) & 0xFFFF) as i16 as i32;
                if (*state).text_drag.is_some() {
                    let zoom = (*state).zoom.max(0.01);
                    (*state).text_drag = Some(((x as f32 / zoom) as i32, (y as f32 / zoom) as i32));
                    update_selection(&mut *state);
                    update_text_selection_view(hwnd, &mut *state);
                    return 0;
                }
                if !(*state).draft.is_empty() {
                    let zoom = (*state).zoom.max(0.01);
                    let point = ((x as f32 / zoom) as i32, (y as f32 / zoom) as i32);
                    let tool = (*state).doc.tool();
                    if matches!(tool, Some(Shape::Pencil | Shape::Highlighter)) {
                        // 铅笔/荧光笔：累积路径点，和截图一致。
                        let last = (*state).draft_cursor.unwrap_or(point);
                        if (point.0 - last.0).abs() + (point.1 - last.1).abs() >= 2 {
                            (*state).draft.push(point);
                        }
                    }
                    // 折线的折点由单击落下，这里只更新预览光标点。
                    // 草稿变化不动「已落图标注」缓存，只刷新「旧草稿 ∪ 新草稿」。
                    (*state).draft_cursor = Some(point);
                    let mut client: RECT = std::mem::zeroed();
                    GetClientRect(hwnd, &mut client);
                    let next = draft_client_rect(&*state, client);
                    let region = union_rect((*state).draft_rect, next);
                    (*state).draft_rect = next;
                    let ptr = region
                        .as_ref()
                        .map_or(std::ptr::null(), |rect| rect as *const RECT);
                    InvalidateRect(hwnd, ptr, 0);
                } else if (*state).drag.is_some() {
                    update_drag(hwnd, &mut *state);
                }
            }
            0
        }
        WM_LBUTTONUP => {
            if let Some(state) = state_of(hwnd) {
                let state_ref = &mut *state;
                // 文本选择：松手即定稿，选中内容直接进剪贴板。
                if state_ref.text_drag.take().is_some() {
                    update_selection(state_ref);
                    update_text_selection_view(hwnd, state_ref);
                    ReleaseCapture();
                    // 「划词后自动复制」关闭时只留选区，用户自己按 Ctrl+C。
                    if auto_copy_text() {
                        copy_selection(hwnd, state_ref);
                    }
                    return 0;
                }
                // 折线不在这里收尾（双击/右键收尾）；其它工具松手即落图。
                if !state_ref.draft.is_empty()
                    && state_ref.doc.tool() != Some(Shape::Polyline)
                {
                    finish_draft(state_ref, true);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
                (*state).drag = None;
            }
            ReleaseCapture();
            0
        }
        WM_LBUTTONDBLCLK => {
            if let Some(state) = state_of(hwnd) {
                // 折线双击收尾；其余情况保持原有的双击动作。
                if (*state).annotating
                    && (*state).doc.tool() == Some(Shape::Polyline)
                    && !(*state).draft.is_empty()
                {
                    finish_draft(&mut *state, false);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                    return 0;
                }
            }
            run_double_click(hwnd);
            0
        }
        WM_RBUTTONUP => {
            if let Some(state) = state_of(hwnd) {
                // 文字编辑中右键先提交，避免编辑框卡在那里。
                if (*state).editing.is_some() {
                    finish_text_edit(hwnd, &mut *state);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                    return 0;
                }
                // 折线画到一半时右键先收尾，不弹菜单（与截图一致）；
                // 右键只负责结束，右键落点不计入折点。
                if (*state).annotating
                    && (*state).doc.tool() == Some(Shape::Polyline)
                    && !(*state).draft.is_empty()
                {
                    finish_draft(&mut *state, false);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                    return 0;
                }
                // 选中任何标注工具时，右键菜单禁用（避免与标注操作抢右键）。
                if (*state).annotating && (*state).doc.tool().is_some() {
                    return 0;
                }
                (*state).drag = None;
                (*state).text_drag = None;
                ReleaseCapture();
                show_menu(hwnd, &*state);
            }
            0
        }
        WM_COMMAND => {
            // 右键菜单项：低 16 位是命令 id。
            if let Some(state) = state_of(hwnd) {
                handle_menu(hwnd, &mut *state, (wp & 0xFFFF) as usize);
            }
            0
        }
        WM_PIN_OCR => {
            // 后台识别线程的结果：过期请求直接丢掉。
            let outcome = *Box::from_raw(lp as *mut OcrOutcome);
            if let Some(state) = state_of(hwnd) {
                if (*state).ocr_seq == outcome.seq {
                    let select_all = (*state).ocr_copy_all;
                    (*state).ocr_copy_all = false;
                    match outcome.result {
                        Ok(text) => finish_ocr(hwnd, &mut *state, text, select_all),
                        Err(message) => {
                            (*state).ocr = OcrLayer::Failed;
                            show_hint(hwnd, &mut *state, &message);
                            InvalidateRect(hwnd, std::ptr::null(), 0);
                        }
                    }
                }
            }
            0
        }
        WM_MEASUREITEM => measure_menu_item(hwnd, lp),
        WM_DRAWITEM => draw_menu_item(hwnd, lp),
        WM_MOUSEWHEEL => {
            // 选中标注工具时滚轮不给贴图缩放（避免画图时误缩放）；
            // 数值项调节由工具栏小窗自己处理。
            if let Some(state) = state_of(hwnd) {
                if (*state).annotating && (*state).doc.tool().is_some() {
                    return 0;
                }
                let delta = ((wp >> 16) & 0xFFFF) as u16 as i16 as i32;
                apply_zoom(hwnd, &mut *state, delta);
            }
            0
        }
        WM_SETCURSOR => {
            if let Some(state) = state_of(hwnd) {
                let mut point: POINT = std::mem::zeroed();
                GetCursorPos(&mut point);
                let mut rect: RECT = std::mem::zeroed();
                GetWindowRect(hwnd, &mut rect);
                let edges = if (*state).lock.allows_resize() {
                    hit_edges(
                        rect.right - rect.left,
                        rect.bottom - rect.top,
                        point.x - rect.left,
                        point.y - rect.top,
                    )
                } else {
                    0
                };
                // 文本可选择时，只有落在文字上才用 I 形光标；窗口边缘仍优先缩放。
                if edges == 0 && (*state).text_select && !(*state).annotating {
                    let zoom = (*state).zoom.max(0.01);
                    let image_point = (
                        ((point.x - rect.left) as f32 / zoom) as i32,
                        ((point.y - rect.top) as f32 / zoom) as i32,
                    );
                    let over_text = (*state).text_drag.is_some()
                        || ready_text(&*state)
                            .map(|text| {
                                text.words
                                    .iter()
                                    .any(|word| word.contains(image_point.0, image_point.1))
                            })
                            .unwrap_or(false);
                    if over_text {
                        SetCursor(LoadCursorW(std::ptr::null_mut(), IDC_IBEAM));
                        return 1;
                    }
                }
                let cursor = match edges {
                    1 | 2 => IDC_SIZEWE,
                    4 | 8 => IDC_SIZENS,
                    5 | 10 => IDC_SIZENWSE,
                    6 | 9 => IDC_SIZENESW,
                    _ => {
                        if (*state).lock.allows_move() {
                            IDC_SIZEALL
                        } else {
                            IDC_ARROW
                        }
                    }
                };
                SetCursor(LoadCursorW(std::ptr::null_mut(), cursor));
                return 1;
            }
            0
        }
        WM_TIMER if wp == TIMER_ZOOM => {
            if let Some(state) = state_of(hwnd) {
                if GetTickCount() >= (*state).zoom_until {
                    KillTimer(hwnd, TIMER_ZOOM);
                }
                let tag = RECT {
                    left: 0,
                    top: 0,
                    right: 160,
                    bottom: 44,
                };
                InvalidateRect(hwnd, &tag, 0);
            }
            0
        }
        WM_TIMER if wp == TIMER_GLOW => {
            if let Some(state) = state_of(hwnd) {
                if GetTickCount() >= (*state).glow_until {
                    KillTimer(hwnd, TIMER_GLOW);
                }
                shadow_sync(hwnd, &mut *state);
            }
            0
        }
        WM_TIMER if wp == TIMER_HINT => {
            if let Some(state) = state_of(hwnd) {
                let expired = (*state)
                    .hint
                    .as_ref()
                    .map(|(_, until)| GetTickCount() >= *until)
                    .unwrap_or(true);
                if expired {
                    (*state).hint = None;
                    KillTimer(hwnd, TIMER_HINT);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
            }
            0
        }
        WM_ACTIVATE => {
            if let Some(state) = state_of(hwnd) {
                let active = (wp & 0xFFFF) as u32 != WA_INACTIVE;
                if (*state).focused != active {
                    (*state).focused = active;
                    // 焦点态决定阴影颜色：焦点淡蓝、失焦灰。
                    shadow_sync(hwnd, &mut *state);
                }
            }
            0
        }
        WM_KEYDOWN => {
            let key = wp as u16;
            if let Some(state) = state_of(hwnd) {
                // 文字编辑中：回车提交、Esc 取消、退格删字，其余按键交给输入法。
                if (*state).editing.is_some() {
                    if key == VK_RETURN {
                        finish_text_edit(hwnd, &mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                    } else if key == VK_ESCAPE {
                        cancel_text_edit(hwnd, &mut *state);
                        touch_annot(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                    } else if key == VK_BACK {
                        let composing = composing_active(&*state);
                        if !composing {
                            if let Some(editing) = (*state).editing.as_mut() {
                                editing.text.pop();
                            }
                            (*state).caret_on = true;
                            SetTimer(hwnd, TIMER_CARET, 530, None);
                            update_ime_position(hwnd, &*state);
                            InvalidateRect(hwnd, std::ptr::null(), 0);
                        }
                    }
                    return 0;
                }
                if (*state).annotating {
                    let ctrl = GetKeyState(VK_CONTROL as i32) < 0;
                    if key == VK_ESCAPE {
                        // 标注时 Esc 只退出标注模式，不关窗口。
                        exit_annotating(&mut *state);
                        touch_annot(&mut *state);
                        toolbar_destroy(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    // 撤销/重做快捷键，与截图标注一致。
                    if ctrl && key == VK_Z {
                        (*state).doc.undo();
                        touch_annot(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                    if ctrl && key == VK_Y {
                        (*state).doc.redo();
                        touch_annot(&mut *state);
                        InvalidateRect(hwnd, std::ptr::null(), 0);
                        return 0;
                    }
                } else if key == VK_C
                    && GetKeyState(VK_CONTROL as i32) < 0
                    && !(*state).text_sel.is_empty()
                {
                    // 文本选择态下的 Ctrl+C 只复制选中的文字。
                    copy_selection(hwnd, &mut *state);
                    return 0;
                } else if key == VK_ESCAPE
                    && GetTickCount() >= (*state).escape_guard
                    && confirm_close(hwnd, &*state)
                {
                    DestroyWindow(hwnd);
                }
            }
            0
        }
        WM_CHAR => {
            if let Some(state) = state_of(hwnd) {
                if (*state).editing.is_some() && !composing_active(&*state) {
                    if let Some(c) = char::from_u32(wp as u32) {
                        if !c.is_control() {
                            (*state).caret_on = true;
                            SetTimer(hwnd, TIMER_CARET, 530, None);
                            if let Some(editing) = (*state).editing.as_mut() {
                                editing.text.push(c);
                            }
                            update_ime_position(hwnd, &*state);
                            InvalidateRect(hwnd, std::ptr::null(), 0);
                        }
                    }
                }
            }
            0
        }
        WM_IME_CHAR => 0,
        WM_IME_STARTCOMPOSITION => {
            if let Some(state) = state_of(hwnd) {
                if let Some(editing) = (*state).editing.as_mut() {
                    editing.composing.clear();
                }
                update_ime_position(hwnd, &*state);
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
            0
        }
        WM_IME_ENDCOMPOSITION => {
            if let Some(state) = state_of(hwnd) {
                if let Some(editing) = (*state).editing.as_mut() {
                    editing.composing.clear();
                }
                update_ime_position(hwnd, &*state);
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
            0
        }
        WM_IME_COMPOSITION => {
            let flags = lp as u32;
            if let Some(state) = state_of(hwnd) {
                if (*state).editing.is_some() {
                    if flags & 0x800 != 0 {
                        if let Some(result) = ime_string(hwnd, 0x800) {
                            (*state).caret_on = true;
                            SetTimer(hwnd, TIMER_CARET, 530, None);
                            if let Some(editing) = (*state).editing.as_mut() {
                                editing.text.push_str(&result);
                                // 上屏后清空组合串，否则会显示成「你好nihao」。
                                editing.composing.clear();
                            }
                        }
                    }
                    if flags & 0x8 != 0 {
                        let composing = ime_string(hwnd, 0x8).unwrap_or_default();
                        if let Some(editing) = (*state).editing.as_mut() {
                            editing.composing = composing;
                        }
                    }
                    update_ime_position(hwnd, &*state);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
            }
            0
        }
        WM_TIMER if wp == TIMER_CARET => {
            if let Some(state) = state_of(hwnd) {
                if (*state).editing.is_some() {
                    (*state).caret_on = !(*state).caret_on;
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                } else {
                    KillTimer(hwnd, TIMER_CARET);
                }
            }
            0
        }
        WM_CLOSE => {
            if let Some(state) = state_of(hwnd) {
                if confirm_close(hwnd, &*state) {
                    DestroyWindow(hwnd);
                }
            } else {
                DestroyWindow(hwnd);
            }
            0
        }
        WM_NCDESTROY => {
            let state = state_of(hwnd);
            if let Some(state) = state {
                cancel_text_edit(hwnd, &mut *state);
                shadow_destroy(&mut *state);
                toolbar_destroy(&mut *state);
                // 记下关闭前的样子，供「恢复上次关闭的贴图」使用。
                // 只共享 original 的 Arc（不复制像素），队列上限压到 3 份。
                let rect = window_rect(hwnd);
                if let Ok(mut last) = LAST_CLOSED.lock() {
                    last.push_back((Arc::clone(&(*state).original), rect));
                    while last.len() > 3 {
                        last.pop_front();
                    }
                }
                drop(Box::from_raw(state));
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            }
            let remaining = if let Ok(mut pins) = PINS.lock() {
                pins.retain(|item| *item != hwnd as isize);
                pins.len()
            } else {
                0
            };
            if remaining == 0 {
                // 「全部穿透 / 全部隐藏」是贴图窗口的临时状态，没有窗口了就必须复位：
                // 否则会一直留在全局标志里，之后新建的贴图继承穿透（点不动）或被隐藏（看不见）。
                PASSTHROUGH.store(0, Ordering::SeqCst);
                HIDDEN.store(0, Ordering::SeqCst);
            }
            DefWindowProcW(hwnd, msg, wp, lp)
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

/// 一次贴图窗口创建指令是否成功投递。
pub(crate) fn warm_up() {
    // 预热：提前起贴图线程并注册窗口类，按下贴图时不用再等线程启动。
    let _ = host();
}

/// 建一个贴图窗口；`rect` 是屏幕坐标下的初始位置与大小。
pub(crate) fn create(image: Arc<PinImage>, rect: RECT, options: PinOptions) -> bool {
    send(PinCommand::Create {
        image,
        rect,
        options,
    })
}

/// 关闭全部贴图窗口。
pub(crate) fn close_all() {
    let _ = send(PinCommand::CloseAll);
}

/// 隐藏 / 显示全部贴图窗口。
pub(crate) fn toggle_visible() {
    let _ = send(PinCommand::ToggleVisible);
}

/// 切换全部贴图窗口的鼠标穿透。
pub(crate) fn toggle_passthrough() {
    let _ = send(PinCommand::TogglePassthrough);
}

/// 重新贴出上一次关闭的贴图（没有则退回历史里最新的一张）。
pub(crate) fn restore_last(history_dir: &Path, options: PinOptions) -> bool {
    let last = LAST_CLOSED.lock().ok().and_then(|mut last| last.pop_back());
    if let Some((image, rect)) = last {
        return create(image, rect, options);
    }
    let Some(path) = newest_history(history_dir) else {
        return false;
    };
    match decode_png(&path) {
        Some(image) => {
            let rect = RECT {
                left: 120,
                top: 120,
                right: 120 + image.width,
                bottom: 120 + image.height,
            };
            create(Arc::new(image), rect, options)
        }
        None => false,
    }
}

/// 工具被停用时调用：关掉所有贴图窗口。
pub(crate) fn stop_all() {
    close_all();
}

/// 贴图历史目录：`<存储目录>/screenshot/pins`。
pub(crate) fn history_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("pins")
}

/// 往历史里追加一张贴图，并按保留数量清理最旧的。
pub(crate) fn record_history(data_dir: &Path, image: &PinImage, limit: usize) -> Option<PathBuf> {
    let dir = history_dir(data_dir);
    std::fs::create_dir_all(&dir).ok()?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let name = format!("pin_{stamp}.png");
    let path = dir.join(&name);
    let png = super::save::encode_png(&image.top_down, image.width as u32, image.height as u32).ok()?;
    std::fs::write(&path, png).ok()?;
    let meta = format!(
        "{{\"file\":\"{name}\",\"width\":{},\"height\":{},\"created_at\":{stamp}}}",
        image.width, image.height
    );
    let _ = std::fs::write(dir.join(format!("pin_{stamp}.meta")), meta);
    prune(&dir, limit.max(1));
    Some(path)
}

/// 只保留最新的 `limit` 张，其余图片与 .meta 一起删掉。
fn prune(dir: &Path, limit: usize) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut shots: Vec<PathBuf> = read
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "png"))
        .collect();
    if shots.len() <= limit {
        return;
    }
    shots.sort();
    let remove = shots.len() - limit;
    for path in shots.into_iter().take(remove) {
        if let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) {
            let _ = std::fs::remove_file(dir.join(format!("{stem}.meta")));
        }
        let _ = std::fs::remove_file(path);
    }
}

fn newest_history(dir: &Path) -> Option<PathBuf> {
    let mut shots: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "png"))
        .collect();
    shots.sort();
    shots.pop()
}

/// 读历史 PNG 并转成贴图用的两种像素排布。
fn decode_png(path: &Path) -> Option<PinImage> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = png::Decoder::new(file).read_info().ok()?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buffer).ok()?;
    let (width, height) = (info.width as i32, info.height as i32);
    let mut top_down = Vec::with_capacity((width * height * 4) as usize);
    match info.color_type {
        png::ColorType::Rgba => top_down.extend_from_slice(&buffer),
        png::ColorType::Rgb => {
            for chunk in buffer.chunks(3) {
                top_down.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
        }
        _ => return None,
    }
    Some(PinImage {
        width,
        height,
        top_down,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        ghost_thumbnail, hit_edges, resize_rect, shadow_tone, wheel_zoom, DoubleClick, PinLock,
        ShadowTone,
    };
    use windows_sys::Win32::Foundation::RECT;

    fn rect() -> RECT {
        RECT {
            left: 100,
            top: 100,
            right: 300,
            bottom: 200,
        }
    }

    #[test]
    fn edges_hit_only_near_borders() {
        assert_eq!(hit_edges(200, 100, 100, 50), 0);
        assert_eq!(hit_edges(200, 100, 2, 50), 1);
        assert_eq!(hit_edges(200, 100, 198, 50), 2);
        assert_eq!(hit_edges(200, 100, 100, 1), 4);
        assert_eq!(hit_edges(200, 100, 198, 98), 10);
    }

    #[test]
    fn resize_keeps_fixed_opposite_edge() {
        let next = resize_rect(rect(), 2, 40, 0);
        assert_eq!((next.left, next.right), (100, 340));
    }

    #[test]
    fn resize_flips_when_crossing() {
        // 拖右边往左推过左边界：被拖的边成为新左边界，对边固定。
        let next = resize_rect(rect(), 2, -260, 0);
        assert_eq!((next.left, next.right), (40, 100));
        // 继续往左推时跟随光标，对边仍然固定在 100。
        let flipped = resize_rect(rect(), 2, -350, 0);
        assert_eq!((flipped.left, flipped.right), (-50, 100));
    }

    #[test]
    fn wheel_zoom_is_bounded() {
        assert!((wheel_zoom(1.0, 120) - 1.1).abs() < 0.001);
        assert!(wheel_zoom(1.0, -120) < 1.0);
        assert!((wheel_zoom(1000.0, 120) - 8.0).abs() < 0.001);
        assert!(wheel_zoom(0.0001, -120) >= 0.1);
    }

    #[test]
    fn locks_gate_operations() {
        assert!(PinLock::None.allows_move() && PinLock::None.allows_resize());
        assert!(!PinLock::Position.allows_move() && PinLock::Position.allows_resize());
        assert!(!PinLock::All.allows_move() && !PinLock::All.allows_resize());
    }

    #[test]
    fn double_click_parses() {
        assert_eq!(DoubleClick::parse("close"), DoubleClick::Close);
        assert_eq!(DoubleClick::parse("copy"), DoubleClick::Copy);
        assert_eq!(DoubleClick::parse(""), DoubleClick::None);
    }

    #[test]
    fn ghost_thumbnail_scales_and_keeps_image_opaque() {
        // 400x200 纯红图 → 缩略到 100x50，四周留 6px 阴影。
        let width = 400;
        let height = 200;
        let mut source = vec![0u8; (width * height * 4) as usize];
        for pixel in source.chunks_exact_mut(4) {
            pixel[0] = 0;
            pixel[1] = 0;
            pixel[2] = 255;
            pixel[3] = 0;
        }
        let (thumb_w, thumb_h, margin) = (100, 50, 6);
        let layer_width = thumb_w + margin * 2;
        let layer_height = thumb_h + margin * 2;
        let layer = ghost_thumbnail(&source, width, height, thumb_w, thumb_h, margin);
        assert_eq!(layer.len(), (layer_width * layer_height * 4) as usize);
        // 图像区域：不透明且保留原色（拆成 BGRA 后 B 分量取自源像素的蓝）。
        let center = (((margin + 20) * layer_width + margin + 20) * 4) as usize;
        assert_eq!(layer[center + 3], 255);
        assert_eq!(layer[center + 2], 255);
        // 阴影边缘：不透明区域之外 alpha 为 0。
        let corner = 0;
        assert_eq!(layer[corner + 3], 0);
        // 紧贴图像的阴影像素有部分 alpha（距离图像左边 1px 的那一列）。
        let shadow = (((margin / 2) * layer_width + (margin - 1)) * 4) as usize;
        assert!(layer[shadow + 3] > 0);
    }

    #[test]
    fn shadow_tone_follows_focus_and_lock() {
        // 失焦（也没泛光）一律灰。
        assert_eq!(shadow_tone(false, false, false), ShadowTone::Gray);
        assert_eq!(shadow_tone(false, false, true), ShadowTone::Gray);
        // 焦点态：未锁定蓝、锁定金。
        assert_eq!(shadow_tone(true, false, false), ShadowTone::Blue);
        assert_eq!(shadow_tone(true, false, true), ShadowTone::Gold);
        // 出现泛光也算激活，颜色跟随锁定状态。
        assert_eq!(shadow_tone(false, true, false), ShadowTone::Blue);
        assert_eq!(shadow_tone(false, true, true), ShadowTone::Gold);
    }

    #[test]
    fn ghost_thumbnail_without_scaling_keeps_size() {
        // 小图按原尺寸放进分层窗口（不放大）。
        let (width, height) = (20, 10);
        let source = vec![255u8; (width * height * 4) as usize];
        let layer = ghost_thumbnail(&source, width, height, width, height, 4);
        assert_eq!(layer.len(), (((width + 8) * (height + 8)) * 4) as usize);
        let center = (((4 + 5) * (width + 8) + 4 + 10) * 4) as usize;
        assert_eq!(layer[center + 3], 255);
    }
}
