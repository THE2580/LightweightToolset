//! 局域网互传：第一阶段只做「同网设备发现」，不做文本/文件传输。
//!
//! 协议（`app = "lwt-lan"`，`proto = 1`，UDP 组播）：
//! - 固定端口 `53320`，组播组 `239.255.66.88`；
//! - 每 2 秒发一条 `announce`，字段 `id / name / os / port / type`；
//! - 收到 `announce` 更新设备表，超过 7 秒无更新视为离线；
//! - 停用时广播一次 `bye` 并立即清空设备表。
//!
//! 多网卡：逐本地 IPv4 加入组播组、并逐接口绑定源地址发送。这是必须的——
//! 本机存在 VPN/TUN 虚拟网卡（如 Clash 的 Meta）时，默认路由会被它抢走，
//! 只按默认接口收发会「手机收得到、电脑收不到」。

use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

pub const DISCOVERY_PORT: u16 = 53320;
pub const MULTICAST_GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 66, 88);
const PROTO_VERSION: u32 = 1;
const APP_TAG: &str = "lwt-lan";
const ANNOUNCE_INTERVAL: Duration = Duration::from_secs(2);
const DEVICE_TIMEOUT: Duration = Duration::from_secs(7);
const POLL_INTERVAL: Duration = Duration::from_millis(200);
const ID_FILE: &str = "lan_share_id.txt";
/// 文本传输的 TCP 端口（发现用 53320/UDP，传输用 53321/TCP）。
pub const TRANSFER_PORT: u16 = 53321;
const MAX_TEXT_BYTES: usize = 64 * 1024;
const MAX_FRAME_BYTES: usize = 256 * 1024;
const INBOX_LIMIT: usize = 100;
const TCP_POLL_INTERVAL: Duration = Duration::from_millis(80);
const TRANSPORT_TIMEOUT: Duration = Duration::from_secs(6);
/// 单文件大小上限（2GB）：超过直接拒绝，避免误传超大文件占满磁盘。
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 一次批次最多包含的文件数。
const MAX_BATCH_FILES: usize = 2000;
/// 一次批次的总大小上限（10GB）。
const MAX_BATCH_BYTES: u64 = 10 * 1024 * 1024 * 1024;
/// 文件流分块大小。
const FILE_CHUNK_BYTES: usize = 64 * 1024;
/// 文件数据读取超时（比文本宽松，避免慢速网络误判失败）。
const FILE_TIMEOUT: Duration = Duration::from_secs(60);
const DATA_DIR_NAME: &str = "lan_share";
const RECEIVED_DIR_NAME: &str = "received";
const RECEIVED_LIMIT: usize = 100;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDevice {
    pub id: String,
    pub name: String,
    pub os: String,
    pub ip: String,
    pub port: u16,
    pub last_seen_ms: u128,
    /// 本机给该设备起的备注（只存本机，不参与协议）。
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanTextMessage {
    pub from_id: String,
    pub from_name: String,
    pub text: String,
    pub received_at_ms: u128,
}

/// 传输进度（发送或接收），供前端轮询显示。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferState {
    pub active: bool,
    /// `send` | `recv`
    pub direction: String,
    pub peer_name: String,
    pub file_name: String,
    pub total_bytes: u64,
    pub done_bytes: u64,
    /// 本次传输开始时间（毫秒时间戳）。
    pub started_at_ms: u128,
    /// 已用时间（毫秒）。
    pub elapsed_ms: u128,
    /// 当前平均速度（字节/秒）。
    pub speed_bps: u64,
    /// 批次内文件总数 / 已完成数 / 当前文件名。
    pub files_total: usize,
    pub files_done: usize,
    pub current_file: String,
    pub error: Option<String>,
}

impl TransferState {
    fn begin(direction: &str, peer_name: &str, file_name: &str, total: u64) -> Self {
        Self {
            active: true,
            direction: direction.to_owned(),
            peer_name: peer_name.to_owned(),
            file_name: file_name.to_owned(),
            total_bytes: total,
            done_bytes: 0,
            started_at_ms: now_ms(),
            elapsed_ms: 0,
            speed_bps: 0,
            files_total: 0,
            files_done: 0,
            current_file: String::new(),
            error: None,
        }
    }
}

/// 已接收的文件记录（仅本次运行内存保留）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceivedFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub from_name: String,
    pub received_at_ms: u128,
    /// 批次明细（单文件时为空）。
    #[serde(default)]
    pub entries: Vec<SentEntry>,
}

/// 本机发出的记录（文本或文件），用于「发送历史」。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub top: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentRecord {
    /// 唯一 id（时间戳-名称），用于删除。
    pub id: String,
    /// `file`
    pub kind: String,
    pub name: String,
    pub size: u64,
    pub target_id: String,
    pub target_name: String,
    pub sent_at_ms: u128,
    pub ok: bool,
    pub error: String,
    /// 批次明细（文件夹条目 isDir=true，文件夹内文件 top=false）。
    #[serde(default)]
    pub entries: Vec<SentEntry>,
}

/// 历史持久化文件（`lan_share/history.json`）。
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct HistoryFile {
    inbox: Vec<LanTextMessage>,
    received: Vec<ReceivedFile>,
    sent: Vec<SentRecord>,
}

/// 每类历史最多保留条数。
const HISTORY_LIMIT: usize = 200;

static HISTORY_PATH: OnceLock<std::path::PathBuf> = OnceLock::new();

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

/// 向后端推送事件（前端监听 `lan-share-event`，避免轮询错过快速完成的传输）。
fn emit_event(payload: serde_json::Value) {
    if let Some(app) = APP_HANDLE.get() {
        let _ = app.emit("lan-share-event", payload);
    }
}

fn transfer_event(state: &TransferState) -> serde_json::Value {
    serde_json::json!({
        "kind": "transfer",
        "active": state.active,
        "direction": state.direction,
        "fileName": state.file_name,
        "doneBytes": state.done_bytes,
        "totalBytes": state.total_bytes,
        "elapsedMs": state.elapsed_ms,
        "speedBps": state.speed_bps,
        "error": state.error.clone().unwrap_or_default(),
    })
}

fn load_history(dir: &std::path::Path) -> HistoryFile {
    fs::read(dir.join("history.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<HistoryFile>(&bytes).ok())
        .map(|mut file| {
            truncate_history(&mut file.inbox, HISTORY_LIMIT);
            truncate_history(&mut file.received, HISTORY_LIMIT);
            truncate_history(&mut file.sent, HISTORY_LIMIT);
            file
        })
        .unwrap_or_default()
}

fn truncate_history<T>(list: &mut Vec<T>, limit: usize) {
    if list.len() > limit {
        let overflow = list.len() - limit;
        list.drain(0..overflow);
    }
}

/// 把当前内存里的三类历史写回 `history.json`（先拷贝再写，避免长时间持锁）。
fn persist_history() {
    let data = {
        let Ok(guard) = session().lock() else { return };
        let Some(current) = guard.as_ref() else { return };
        let inbox = current.inbox.lock().map(|list| list.clone()).unwrap_or_default();
        let received = current.received.lock().map(|list| list.clone()).unwrap_or_default();
        let sent = current.sent.lock().map(|list| list.clone()).unwrap_or_default();
        HistoryFile { inbox, received, sent }
    };
    let Some(path) = HISTORY_PATH.get() else { return };
    if let Ok(bytes) = serde_json::to_vec(&data) {
        let _ = fs::write(path, bytes);
    }
}

/// 记录一条发送历史并持久化。
fn record_sent(
    kind: &str,
    name: &str,
    size: u64,
    target_id: &str,
    target_name: &str,
    ok: bool,
    error: &str,
    entries: Vec<SentEntry>,
) {
    let Ok(guard) = session().lock() else { return };
    let Some(current) = guard.as_ref() else { return };
    let sent_at_ms = now_ms();
    if let Ok(mut list) = current.sent.lock() {
        list.push(SentRecord {
            id: format!("{sent_at_ms}-{name}"),
            kind: kind.to_owned(),
            name: name.to_owned(),
            size,
            target_id: target_id.to_owned(),
            target_name: target_name.to_owned(),
            sent_at_ms,
            ok,
            error: error.to_owned(),
            entries,
        });
        truncate_history(&mut list, HISTORY_LIMIT);
    }
    drop(guard);
    persist_history();
}

/// 历史记录删除（`received` / `sent`，按 id 或 `name|timestamp` 匹配）。
pub fn delete_history(kind: &str, ids: Vec<String>) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    match kind {
        "received" => {
            if let Ok(mut list) = current.received.lock() {
                list.retain(|file| {
                    !ids.contains(&format!("{}|{}", file.name, file.received_at_ms))
                });
            }
        }
        "sent" => {
            if let Ok(mut list) = current.sent.lock() {
                list.retain(|record| !ids.contains(&record.id));
            }
        }
        _ => return Err("未知的历史类型".to_owned()),
    }
    drop(guard);
    persist_history();
    Ok(())
}

/// 清空历史（`received` / `sent`）。
pub fn clear_history(kind: &str) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    match kind {
        "received" => {
            if let Ok(mut list) = current.received.lock() {
                list.clear();
            }
        }
        "sent" => {
            if let Ok(mut list) = current.sent.lock() {
                list.clear();
            }
        }
        _ => return Err("未知的历史类型".to_owned()),
    }
    drop(guard);
    persist_history();
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanShareSnapshot {
    pub running: bool,
    pub self_id: String,
    pub self_name: String,
    pub local_ips: Vec<String>,
    pub devices: Vec<LanDevice>,
    pub inbox: Vec<LanTextMessage>,
    pub transfer: Option<TransferState>,
    pub received: Vec<ReceivedFile>,
    /// 发送历史（文本/文件）。
    pub sent: Vec<SentRecord>,
    /// 绑定的设备 id（仅对绑定设备自动同步/自动发送）。
    pub bound_device_id: Option<String>,
    /// 剪贴板自动同步开关。
    pub clipboard_sync: bool,
    /// 本机 PIN（空表示不启用接收确认）。
    pub pin: String,
    /// 接收目录绝对路径（供「打开接收目录」按钮展示）。
    pub received_dir: String,
    /// 正在等待接收方输入 PIN 的请求。
    pub pending_pin: Option<PendingPinView>,
    /// 最近一次 PIN 结果：`ok` / `rejected` / `timeout` / `wrong`。
    pub last_pin_result: Option<String>,
    /// 截图快捷互传方式：`off` / `auto` / `ask`。
    pub screenshot_share_mode: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPinView {
    pub device_id: String,
    pub device_name: String,
}

impl Default for LanShareSnapshot {
    fn default() -> Self {
        Self {
            running: false,
            self_id: String::new(),
            self_name: String::new(),
            local_ips: Vec::new(),
            devices: Vec::new(),
            inbox: Vec::new(),
            transfer: None,
            received: Vec::new(),
            sent: Vec::new(),
            bound_device_id: None,
            clipboard_sync: false,
            pin: String::new(),
            received_dir: String::new(),
            pending_pin: None,
            last_pin_result: None,
            screenshot_share_mode: "off".to_owned(),
            error: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Packet {
    app: String,
    proto: u32,
    id: String,
    name: String,
    os: String,
    port: u16,
    #[serde(rename = "type")]
    kind: String,
}

struct Session {
    stop: Arc<AtomicBool>,
    devices: Arc<Mutex<BTreeMap<String, LanDevice>>>,
    error: Arc<Mutex<Option<String>>>,
    inbox: Arc<Mutex<Vec<LanTextMessage>>>,
    transfer: Arc<Mutex<Option<TransferState>>>,
    received: Arc<Mutex<Vec<ReceivedFile>>>,
    sent: Arc<Mutex<Vec<SentRecord>>>,
    received_dir: std::path::PathBuf,
    storage_dir: std::path::PathBuf,
    data_dir: std::path::PathBuf,
    settings: Arc<Mutex<LanShareSettings>>,
    bound_device_id: Arc<Mutex<Option<String>>>,
    clipboard_sync: Arc<AtomicBool>,
    skip_clipboard: Arc<Mutex<Option<String>>>,
    /// 等待接收方输入对方 PIN 的请求（设备 id、设备名、用户输入）。
    pending_pin: Arc<(Mutex<Option<PendingPin>>, std::sync::Condvar)>,
    last_pin_result: Arc<Mutex<Option<String>>>,
    send_sockets: Arc<Mutex<Vec<UdpSocket>>>,
    self_id: String,
    self_name: String,
    thread: Option<thread::JoinHandle<()>>,
    transfer_thread: Option<thread::JoinHandle<()>>,
    clipboard_thread: Option<thread::JoinHandle<()>>,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

fn session() -> &'static Mutex<Option<Session>> {
    &SESSION
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0)
}

fn generate_device_id() -> String {
    let nanos = now_ms();
    let mut state = (nanos as u64)
        ^ ((std::process::id() as u64) << 32)
        ^ 0x2545_F491_4F6C_DD1D;
    let mut out = String::with_capacity(32);
    for _ in 0..2 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.push_str(&format!("{state:016x}"));
    }
    out
}

fn load_or_create_id(storage_dir: &std::path::Path) -> Result<String, String> {
    let path = storage_dir.join(ID_FILE);
    if let Ok(text) = fs::read_to_string(&path) {
        let trimmed = text.trim();
        if trimmed.len() >= 16 && trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return Ok(trimmed.to_owned());
        }
    }
    let id = generate_device_id();
    let _ = fs::write(&path, &id);
    Ok(id)
}

fn windows_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Windows".to_owned())
}

/// 默认路由所在网卡的 IPv4（UDP connect 不会真的发包，只让系统选路）。
fn primary_local_ip() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    socket.connect(("8.8.8.8", 80)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip),
        IpAddr::V6(_) => None,
    }
}

/// 枚举本机所有启用网卡的 IPv4 地址（排除回环、链路本地与 Clash 的 198.18.0.0/15 合成网段）。
#[cfg(windows)]
fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    const ERROR_BUFFER_OVERFLOW: u32 = 111;
    const IF_OPER_STATUS_UP: i32 = 1;

    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size: u32 = 16 * 1024;
    // 用 u64 承载保证 8 字节对齐，避免把 u8 缓冲强转成适配器结构体时对齐不足。
    let mut storage: Vec<u64> = vec![0; (size as usize).div_ceil(8)];
    let mut result = unsafe {
        GetAdaptersAddresses(
            AF_INET as u32,
            flags,
            std::ptr::null(),
            storage.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH,
            &mut size,
        )
    };
    if result == ERROR_BUFFER_OVERFLOW {
        storage = vec![0; (size as usize).div_ceil(8)];
        result = unsafe {
            GetAdaptersAddresses(
                AF_INET as u32,
                flags,
                std::ptr::null(),
                storage.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH,
                &mut size,
            )
        };
    }
    if result != 0 {
        return Vec::new();
    }

    let mut addresses = Vec::new();
    let mut adapter = storage.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    unsafe {
        while !adapter.is_null() {
            if (*adapter).OperStatus == IF_OPER_STATUS_UP {
                let mut unicast = (*adapter).FirstUnicastAddress;
                while !unicast.is_null() {
                    let sockaddr = (*unicast).Address.lpSockaddr;
                    if !sockaddr.is_null() && (*sockaddr).sa_family == AF_INET {
                        let sin = sockaddr as *const SOCKADDR_IN;
                        let raw = (*sin).sin_addr.S_un.S_addr;
                        let ip = Ipv4Addr::from(raw.to_ne_bytes());
                        if !ip.is_loopback()
                            && !ip.is_link_local()
                            && !ip.is_unspecified()
                            && !(ip.octets()[0] == 198 && (ip.octets()[1] & 0xfe) == 18)
                        {
                            addresses.push(ip);
                        }
                    }
                    unicast = (*unicast).Next;
                }
            }
            adapter = (*adapter).Next;
        }
    }
    addresses.sort_unstable();
    addresses.dedup();
    addresses
}

#[cfg(not(windows))]
fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    primary_local_ip().into_iter().collect()
}

/// 接收 socket：绑定发现端口，并逐个本地地址加入组播组（单个网卡失败不影响其它）。
fn build_receive_socket(addresses: &[Ipv4Addr]) -> Result<UdpSocket, String> {
    let socket = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT))
        .map_err(|error| format!("绑定发现端口 {DISCOVERY_PORT} 失败: {error}"))?;
    socket
        .set_read_timeout(Some(POLL_INTERVAL))
        .map_err(|error| format!("设置接收超时失败: {error}"))?;
    let _ = socket.set_multicast_loop_v4(true);

    let mut joined_any = false;
    for address in addresses {
        if socket.join_multicast_v4(&MULTICAST_GROUP, address).is_ok() {
            joined_any = true;
        }
    }
    if !joined_any {
        socket
            .join_multicast_v4(&MULTICAST_GROUP, &Ipv4Addr::UNSPECIFIED)
            .map_err(|error| format!("加入组播组失败: {error}"))?;
    }
    Ok(socket)
}

/// 每个本地地址一个发送 socket：绑定源地址后发送组播，出口接口由源地址决定，
/// 不受默认路由被虚拟网卡抢占的影响。
fn build_send_sockets(addresses: &[Ipv4Addr]) -> Vec<UdpSocket> {
    addresses
        .iter()
        .filter_map(|address| {
            let socket = UdpSocket::bind((*address, 0)).ok()?;
            socket.set_multicast_loop_v4(true).ok()?;
            Some(socket)
        })
        .collect()
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    let mut guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    if guard.is_some() {
        return Ok(());
    }
    let storage_dir = app.state::<AppState>().storage_dir();
    let self_id = load_or_create_id(&storage_dir)?;
    let self_name = windows_device_name();

    let mut addresses = local_ipv4_addresses();
    if addresses.is_empty() {
        if let Some(ip) = primary_local_ip() {
            addresses.push(ip);
        }
    }
    let socket = build_receive_socket(&addresses)?;
    let send_sockets = Arc::new(Mutex::new(build_send_sockets(&addresses)));

    let devices: Arc<Mutex<BTreeMap<String, LanDevice>>> = Arc::new(Mutex::new(BTreeMap::new()));
    let error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let inbox: Arc<Mutex<Vec<LanTextMessage>>> = Arc::new(Mutex::new(Vec::new()));
    let transfer: Arc<Mutex<Option<TransferState>>> = Arc::new(Mutex::new(None));
    let received: Arc<Mutex<Vec<ReceivedFile>>> = Arc::new(Mutex::new(Vec::new()));
    let sent: Arc<Mutex<Vec<SentRecord>>> = Arc::new(Mutex::new(Vec::new()));
    let data_dir = storage_dir.join(DATA_DIR_NAME);
    migrate_legacy_layout(
        &storage_dir,
        &data_dir,
        &data_dir.join(RECEIVED_DIR_NAME),
    );
    let received_dir = data_dir.join(RECEIVED_DIR_NAME);
    let _ = fs::create_dir_all(&received_dir);
    let _ = HISTORY_PATH.set(data_dir.join("history.json"));
    let _ = APP_HANDLE.set(app.clone());
    let history = load_history(&data_dir);
    let stop = Arc::new(AtomicBool::new(false));
    let settings = Arc::new(Mutex::new(load_settings(&data_dir)));
    if let Ok(mut list) = inbox.lock() {
        *list = history.inbox;
    }
    if let Ok(mut list) = received.lock() {
        *list = history.received;
    }
    if let Ok(mut list) = sent.lock() {
        *list = history.sent;
    }
    let bound_device_id = Arc::new(Mutex::new(
        settings.lock().ok().and_then(|value| value.bound_device_id.clone()),
    ));
    let clipboard_sync = Arc::new(AtomicBool::new(
        settings
            .lock()
            .map(|value| value.clipboard_sync)
            .unwrap_or(false),
    ));
    let skip_clipboard: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let pending_pin: Arc<(Mutex<Option<PendingPin>>, std::sync::Condvar)> =
        Arc::new((Mutex::new(None), std::sync::Condvar::new()));
    let last_pin_result: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let packet = Packet {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        id: self_id.clone(),
        name: self_name.clone(),
        os: "windows".to_owned(),
        port: TRANSFER_PORT,
        kind: "announce".to_owned(),
    };

    let thread_devices = Arc::clone(&devices);
    let thread_error = Arc::clone(&error);
    let thread_stop = Arc::clone(&stop);
    let thread_packet = packet.clone();
    let thread_senders = Arc::clone(&send_sockets);
    let handle = thread::Builder::new()
        .name("lan-share-discovery".to_owned())
        .spawn(move || {
            discovery_loop(
                socket,
                thread_senders,
                thread_packet,
                thread_devices,
                thread_error,
                thread_stop,
            );
        })
        .map_err(|error| format!("启动发现线程失败: {error}"))?;

    let listener = TcpListener::bind(("0.0.0.0", TRANSFER_PORT))
        .map_err(|error| format!("绑定传输端口 {TRANSFER_PORT} 失败: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("设置传输监听失败: {error}"))?;
    let tcp_inbox = Arc::clone(&inbox);
    let tcp_error = Arc::clone(&error);
    let tcp_stop = Arc::clone(&stop);
    let tcp_self_id = self_id.clone();
    let tcp_transfer = Arc::clone(&transfer);
    let tcp_received = Arc::clone(&received);
    let tcp_received_dir = received_dir.clone();
    let tcp_skip = Arc::clone(&skip_clipboard);
    let tcp_pin = PinContext {
        pending: Arc::clone(&pending_pin),
        bound: Arc::clone(&bound_device_id),
        settings: Arc::clone(&settings),
        last_result: Arc::clone(&last_pin_result),
    };
    let transfer_thread = thread::Builder::new()
        .name("lan-share-transfer".to_owned())
        .spawn(move || {
            transfer_loop(
                listener,
                tcp_inbox,
                tcp_error,
                tcp_stop,
                tcp_self_id,
                tcp_transfer,
                tcp_received,
                tcp_received_dir,
                tcp_skip,
                tcp_pin,
            )
        })
        .map_err(|error| format!("启动传输线程失败: {error}"))?;

    let clip_devices = Arc::clone(&devices);
    let clip_bound = Arc::clone(&bound_device_id);
    let clip_sync = Arc::clone(&clipboard_sync);
    let clip_skip = Arc::clone(&skip_clipboard);
    let clip_stop = Arc::clone(&stop);
    let clip_self_id = self_id.clone();
    let clip_self_name = self_name.clone();
    let clipboard_thread = thread::Builder::new()
        .name("lan-share-clipboard".to_owned())
        .spawn(move || {
            clipboard_loop(
                clip_devices,
                clip_bound,
                clip_sync,
                clip_skip,
                clip_stop,
                clip_self_id,
                clip_self_name,
            )
        })
        .map_err(|error| format!("启动剪贴板同步线程失败: {error}"))?;

    *guard = Some(Session {
        stop,
        devices,
        error,
        inbox,
        transfer,
        received,
        sent,
        received_dir,
        storage_dir,
        data_dir,
        settings,
        bound_device_id,
        clipboard_sync,
        skip_clipboard,
        pending_pin,
        last_pin_result,
        send_sockets,
        self_id,
        self_name,
        thread: Some(handle),
        transfer_thread: Some(transfer_thread),
        clipboard_thread: Some(clipboard_thread),
    });
    Ok(())
}

fn discovery_loop(
    socket: UdpSocket,
    send_sockets: Arc<Mutex<Vec<UdpSocket>>>,
    packet: Packet,
    devices: Arc<Mutex<BTreeMap<String, LanDevice>>>,
    error: Arc<Mutex<Option<String>>>,
    stop: Arc<AtomicBool>,
) {
    let mut last_announce = Instant::now()
        .checked_sub(ANNOUNCE_INTERVAL)
        .unwrap_or_else(Instant::now);
    let mut buffer = [0_u8; 2048];
    let mut known_addresses = local_ipv4_addresses();

    while !stop.load(Ordering::Acquire) {
        // 网卡变化（USB 共享开关、插拔、Wi-Fi 切换）后重新绑定发送 socket 并加入组播。
        let current = local_ipv4_addresses();
        if current != known_addresses {
            if let Ok(mut slot) = send_sockets.lock() {
                *slot = build_send_sockets(&current);
            }
            for address in &current {
                let _ = socket.join_multicast_v4(&MULTICAST_GROUP, address);
            }
            known_addresses = current;
        }

        let now = Instant::now();
        if now.duration_since(last_announce) >= ANNOUNCE_INTERVAL {
            if let Ok(slot) = send_sockets.lock() {
                send_packet(&slot, &packet);
            }
            last_announce = now;
        }

        match socket.recv_from(&mut buffer) {
            Ok((length, source)) => {
                if length > 0 {
                    handle_datagram(&buffer[..length], source, &packet.id, &devices);
                }
            }
            Err(ref err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut => {}
            Err(err) => {
                if let Ok(mut slot) = error.lock() {
                    *slot = Some(format!("接收组播失败: {err}"));
                }
            }
        }

        prune_devices(&devices);
    }

    // 尽力通知对方「我下线了」。
    let mut bye = packet.clone();
    bye.kind = "bye".to_owned();
    if let Ok(slot) = send_sockets.lock() {
        send_packet(&slot, &bye);
    }
}

fn send_packet(sockets: &[UdpSocket], packet: &Packet) {
    let Ok(bytes) = serde_json::to_vec(packet) else {
        return;
    };
    for socket in sockets {
        let _ = socket.send_to(&bytes, (MULTICAST_GROUP, DISCOVERY_PORT));
        // 手机作为 AP 时组播通常不回传到 AP 接口，再用受限广播兜底一次。
        if socket.set_broadcast(true).is_ok() {
            let _ = socket.send_to(&bytes, (Ipv4Addr::BROADCAST, DISCOVERY_PORT));
        }
    }
}

fn handle_datagram(
    bytes: &[u8],
    source: SocketAddr,
    self_id: &str,
    devices: &Arc<Mutex<BTreeMap<String, LanDevice>>>,
) {
    let Ok(packet) = serde_json::from_slice::<Packet>(bytes) else {
        return;
    };
    if packet.app != APP_TAG || packet.proto != PROTO_VERSION || packet.id.trim().is_empty() {
        return;
    }
    if packet.id == self_id {
        return;
    }
    let Ok(mut table) = devices.lock() else {
        return;
    };
    if packet.kind == "bye" {
        table.remove(&packet.id);
        return;
    }
    if packet.kind != "announce" {
        return;
    }
    table.insert(
        packet.id.clone(),
        LanDevice {
            id: packet.id,
            name: packet.name,
            os: packet.os,
            ip: source.ip().to_string(),
            port: packet.port,
            last_seen_ms: now_ms(),
            note: String::new(),
        },
    );
}

fn prune_devices(devices: &Arc<Mutex<BTreeMap<String, LanDevice>>>) {
    let cutoff = now_ms().saturating_sub(DEVICE_TIMEOUT.as_millis());
    if let Ok(mut table) = devices.lock() {
        table.retain(|_, device| device.last_seen_ms >= cutoff);
    }
}

// ---- 文本传输：TCP + 4 字节大端长度前缀 + UTF-8 JSON 帧 ----

/// 一次 TCP 连接内的控制帧。文本走 `text` / `ack`，文件走
/// `file`（发起）→ `file_ack`（是否接收）→ 裸字节流 → `file_done`。
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Frame {
    app: String,
    proto: u32,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    from: String,
    #[serde(rename = "fromName", default)]
    from_name: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    error: String,
    /// 文件名（file / file_ack / file_done）。
    #[serde(default)]
    name: String,
    /// 文件字节数（file / file_ack / file_done / batch）。
    #[serde(default)]
    size: u64,
    /// 批次文件清单（batch）。
    #[serde(default)]
    files: Vec<BatchFile>,
    /// 文件在批次中的序号（file / file_ack / file_done）。
    #[serde(default)]
    index: usize,
    /// 文件相对路径（可能包含子目录，用于保留文件夹结构）。
    #[serde(rename = "relPath", default)]
    rel_path: String,
    /// 文本来源：空 = 普通文本，`clipboard` = 剪贴板同步。
    #[serde(default)]
    source: String,
    /// 未绑定设备传输时需要接收方输入对方 PIN。
    #[serde(rename = "pinRequired", default)]
    pin_required: bool,
    /// 发送方是否绑定了接收方（双向绑定才免 PIN）。
    #[serde(rename = "boundToYou", default)]
    bound_to_you: bool,
    /// PIN 帧携带的值。
    #[serde(default)]
    pin: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct BatchFile {
    #[serde(rename = "relPath")]
    rel_path: String,
    size: u64,
}

fn ack_frame(ok: bool, error: &str) -> Frame {
    Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: "ack".to_owned(),
        from: String::new(),
        from_name: String::new(),
        text: String::new(),
        ok,
        error: error.to_owned(),
        name: String::new(),
        size: 0,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required: false,
        bound_to_you: false,
        pin: String::new(),
    }
}

fn file_result_frame(kind: &str, name: &str, size: u64, ok: bool, error: &str) -> Frame {
    Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: kind.to_owned(),
        from: String::new(),
        from_name: String::new(),
        text: String::new(),
        ok,
        error: error.to_owned(),
        name: name.to_owned(),
        size,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required: false,
        bound_to_you: false,
        pin: String::new(),
    }
}

fn batch_frame(files: &[BatchFile], total_size: u64) -> Frame {
    Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: "batch".to_owned(),
        from: String::new(),
        from_name: String::new(),
        text: String::new(),
        ok: true,
        error: String::new(),
        name: String::new(),
        size: total_size,
        files: files.to_vec(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required: false,
        bound_to_you: false,
        pin: String::new(),
    }
}

const FRAME_CONTROL: u8 = 0;
const FRAME_DATA: u8 = 1;

fn write_typed_frame(stream: &mut TcpStream, kind: u8, payload: &[u8]) -> Result<(), String> {
    let length = u32::try_from(payload.len() + 1).map_err(|_| "报文过长".to_owned())?;
    stream
        .write_all(&length.to_be_bytes())
        .and_then(|_| stream.write_all(&[kind]))
        .and_then(|_| stream.write_all(payload))
        .and_then(|_| stream.flush())
        .map_err(|error| friendly_io_error("发送", &error))
}

fn write_frame(stream: &mut TcpStream, payload: &[u8]) -> Result<(), String> {
    write_typed_frame(stream, FRAME_CONTROL, payload)
}

fn write_data_frame(stream: &mut TcpStream, payload: &[u8]) -> Result<(), String> {
    write_typed_frame(stream, FRAME_DATA, payload)
}

/// 把底层 IO 错误转成用户能看懂的提示，而不是直接抛系统错误码。
fn friendly_io_error(action: &str, error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::TimedOut | ErrorKind::WouldBlock => {
            format!("{action}失败: 等待对方响应超时")
        }
        ErrorKind::ConnectionReset
        | ErrorKind::ConnectionAborted
        | ErrorKind::BrokenPipe
        | ErrorKind::UnexpectedEof => format!("{action}失败: 对方已断开连接"),
        _ => format!("{action}失败: {error}"),
    }
}

fn read_typed_frame(stream: &mut TcpStream) -> Result<(u8, Vec<u8>), String> {
    let mut length_buffer = [0_u8; 4];
    stream
        .read_exact(&mut length_buffer)
        .map_err(|error| friendly_io_error("读取", &error))?;
    let length = u32::from_be_bytes(length_buffer) as usize;
    if length == 0 || length > MAX_FRAME_BYTES + 1 {
        return Err("报文长度非法".to_owned());
    }
    let mut kind = [0_u8; 1];
    stream
        .read_exact(&mut kind)
        .map_err(|error| friendly_io_error("读取", &error))?;
    let mut payload = vec![0_u8; length - 1];
    stream
        .read_exact(&mut payload)
        .map_err(|error| friendly_io_error("读取", &error))?;
    Ok((kind[0], payload))
}

fn read_frame(stream: &mut TcpStream) -> Result<Vec<u8>, String> {
    let (kind, payload) = read_typed_frame(stream)?;
    if kind != FRAME_CONTROL {
        return Err("期望控制帧".to_owned());
    }
    Ok(payload)
}

/// 传输线程：接受连接，按帧类型分派（文本 / 文件）。
fn transfer_loop(
    listener: TcpListener,
    inbox: Arc<Mutex<Vec<LanTextMessage>>>,
    error: Arc<Mutex<Option<String>>>,
    stop: Arc<AtomicBool>,
    self_id: String,
    transfer: Arc<Mutex<Option<TransferState>>>,
    received: Arc<Mutex<Vec<ReceivedFile>>>,
    received_dir: std::path::PathBuf,
    skip_clipboard: Arc<Mutex<Option<String>>>,
    pin_ctx: PinContext,
) {
    while !stop.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                if let Err(message) = handle_incoming(
                    stream,
                    &inbox,
                    &self_id,
                    &transfer,
                    &received,
                    &received_dir,
                    &skip_clipboard,
                    &pin_ctx,
                ) {
                    if let Ok(mut slot) = error.lock() {
                        *slot = Some(message);
                    }
                }
            }
            Err(ref err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(TCP_POLL_INTERVAL);
            }
            Err(err) => {
                if let Ok(mut slot) = error.lock() {
                    *slot = Some(format!("传输监听失败: {err}"));
                }
                thread::sleep(TCP_POLL_INTERVAL);
            }
        }
    }
}

fn handle_incoming(
    mut stream: TcpStream,
    inbox: &Arc<Mutex<Vec<LanTextMessage>>>,
    self_id: &str,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    received: &Arc<Mutex<Vec<ReceivedFile>>>,
    received_dir: &std::path::Path,
    skip_clipboard: &Arc<Mutex<Option<String>>>,
    pin_ctx: &PinContext,
) -> Result<(), String> {
    // Windows 上非阻塞 listener accept 出的连接会继承非阻塞模式，
    // 直接读会立刻返回 WSAEWOULDBLOCK；必须显式设回阻塞，读超时才生效。
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(TRANSPORT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(TRANSPORT_TIMEOUT));
    let payload = read_frame(&mut stream)?;
    let frame = serde_json::from_slice::<Frame>(&payload)
        .map_err(|error| format!("报文解析失败: {error}"))?;
    if frame.app != APP_TAG || frame.proto != PROTO_VERSION {
        return Err("未知协议的报文".to_owned());
    }
    if frame.from == self_id {
        return Ok(());
    }
    if frame.pin_required && !(pin_ctx.is_bound(&frame.from) && frame.bound_to_you) {
        if let Err(message) = pin_ctx.confirm(&mut stream, &frame) {
            // 接收端（提交 PIN 的一方）也要有提示：写入传输状态，前端会显示错误。
            set_transfer_error(transfer, "recv", &frame.from_name, "", 0, &message);
            return Err(message);
        }
    }
    match frame.kind.as_str() {
        "text" => receive_text(stream, frame, inbox, skip_clipboard),
        "file" => receive_file(stream, frame, transfer, received, received_dir),
        "batch" => receive_batch(stream, frame, transfer, received, received_dir),
        other => Err(format!("未知报文类型 {other}")),
    }
}

fn receive_text(
    mut stream: TcpStream,
    frame: Frame,
    inbox: &Arc<Mutex<Vec<LanTextMessage>>>,
    skip_clipboard: &Arc<Mutex<Option<String>>>,
) -> Result<(), String> {
    let is_clipboard = frame.source == "clipboard";
    let text = frame.text;
    if is_clipboard {
        if text.trim().is_empty() || text.len() > MAX_TEXT_BYTES {
            let ack = ack_frame(false, "剪贴板文本非法");
            let bytes = serde_json::to_vec(&ack).map_err(|error| error.to_string())?;
            write_frame(&mut stream, &bytes)?;
            return Ok(());
        }
        if let Ok(mut slot) = skip_clipboard.lock() {
            *slot = Some(text.clone());
        }
        write_clipboard_text(&text);
        let ack = ack_frame(true, "");
        let bytes = serde_json::to_vec(&ack).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;
        return Ok(());
    }
    let rejection = if text.trim().is_empty() {
        Some("文本为空")
    } else if text.len() > MAX_TEXT_BYTES {
        Some("文本过长")
    } else {
        None
    };
    if let Some(reason) = rejection {
        let ack = ack_frame(false, reason);
        let bytes = serde_json::to_vec(&ack).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;
        return Ok(());
    }

    let from_name_for_event = frame.from_name.clone();
    {
        let mut list = inbox.lock().map_err(|_| "收件箱不可用".to_owned())?;
        list.push(LanTextMessage {
            from_id: frame.from,
            from_name: frame.from_name,
            text: text.clone(),
            received_at_ms: now_ms(),
        });
        if list.len() > INBOX_LIMIT {
            let drop_count = list.len() - INBOX_LIMIT;
            list.drain(0..drop_count);
        }
    }
    persist_history();
    // 文本历史已废弃：收到的文本直接写入剪贴板，方便立即粘贴。
    write_clipboard_text(&text);
    emit_event(serde_json::json!({
        "kind": "text",
        "fromName": from_name_for_event,
    }));

    let ack = ack_frame(true, "");
    let bytes = serde_json::to_vec(&ack).map_err(|error| error.to_string())?;
    write_frame(&mut stream, &bytes)
}

/// 接收文件：先回 `file_ack`，再按声明的字节数收裸流，落盘后回 `file_done`。
fn receive_file(
    mut stream: TcpStream,
    frame: Frame,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    received: &Arc<Mutex<Vec<ReceivedFile>>>,
    received_dir: &std::path::Path,
) -> Result<(), String> {
    let name = sanitize_file_name(&frame.name);
    let size = frame.size;
    if size == 0 || size > MAX_FILE_BYTES {
        let reject = file_result_frame("file_ack", &name, size, false, "文件大小非法");
        let bytes = serde_json::to_vec(&reject).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;
        return Ok(());
    }

    let category = received_dir.join(category_dir(&name));
    let _ = std::fs::create_dir_all(&category);
    let target = unique_path(&category, &name);
    let temp = target.with_extension("part");
    let accept = file_result_frame("file_ack", &name, size, true, "");
    let bytes = serde_json::to_vec(&accept).map_err(|error| error.to_string())?;
    write_frame(&mut stream, &bytes)?;

    set_transfer(
        transfer,
        TransferState::begin("recv", &frame.from_name, &name, size),
    );
    let _ = stream.set_read_timeout(Some(FILE_TIMEOUT));

    let mut done_total = 0u64;
    match write_incoming_file(&mut stream, &temp, size, transfer, &mut done_total) {
        Ok(done) => {
            if let Err(error) = std::fs::rename(&temp, &target) {
                let _ = std::fs::remove_file(&temp);
                let message = format!("保存文件失败: {error}");
                let fail = file_result_frame("file_done", &name, 0, false, &message);
                let _ = write_frame(&mut stream, &serde_json::to_vec(&fail).unwrap_or_default());
                set_transfer_error(transfer, "recv", &frame.from_name, &name, size, &message);
                return Err(message);
            }
            let done_frame = file_result_frame("file_done", &name, done, true, "");
            let _ = write_frame(&mut stream, &serde_json::to_vec(&done_frame).unwrap_or_default());
            if let Ok(mut list) = received.lock() {
                list.push(ReceivedFile {
                    name: name.clone(),
                    path: target.to_string_lossy().to_string(),
                    size: done,
                    from_name: frame.from_name.clone(),
                    received_at_ms: now_ms(),
                    entries: Vec::new(),
                });
                if list.len() > RECEIVED_LIMIT {
                    let drop_count = list.len() - RECEIVED_LIMIT;
                    list.drain(0..drop_count);
                }
            }
            persist_history();
            finish_transfer(transfer, done);
            crate::windows_notification::notify_lan_received(&format!(
                "已接收 {} · 来自 {}",
                name, frame.from_name
            ));
            #[cfg(windows)]
            {
                // 接收完成后自动打开所在位置并选中。
                let _ = open_folder_and_select(&target.to_string_lossy());
            }
            Ok(())
        }
        Err(message) => {
            let _ = std::fs::remove_file(&temp);
            let fail = file_result_frame("file_done", &name, 0, false, &message);
            let _ = write_frame(&mut stream, &serde_json::to_vec(&fail).unwrap_or_default());
            set_transfer_error(transfer, "recv", &frame.from_name, &name, size, &message);
            Err(message)
        }
    }
}

/// 读取一个文件的全部数据帧。
fn receive_file_stream(
    stream: &mut TcpStream,
    mut remaining: u64,
    file: &mut std::fs::File,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    done_total: &mut u64,
) -> Result<(), String> {
    while remaining > 0 {
        let (kind, payload) = read_typed_frame(stream)?;
        match kind {
            FRAME_DATA => {
                file.write_all(&payload)
                    .map_err(|error| format!("写入文件失败: {error}"))?;
                remaining = remaining.saturating_sub(payload.len() as u64);
                *done_total += payload.len() as u64;
                advance_transfer(transfer, *done_total);
            }
            FRAME_CONTROL => {}
            _ => return Err("未知帧类型".to_owned()),
        }
    }
    Ok(())
}

/// 发送一个文件的数据（分块数据帧）。
fn send_file_stream(
    stream: &mut TcpStream,
    file: &mut std::fs::File,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    done_total: &mut u64,
) -> Result<(), String> {
    let mut buffer = vec![0_u8; FILE_CHUNK_BYTES];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取文件失败: {error}"))?;
        if read == 0 {
            break;
        }
        write_data_frame(stream, &buffer[..read])?;
        *done_total += read as u64;
        advance_transfer(transfer, *done_total);
    }
    Ok(())
}

fn write_incoming_file(
    stream: &mut TcpStream,
    temp: &std::path::Path,
    size: u64,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    done_total: &mut u64,
) -> Result<u64, String> {
    let mut file =
        std::fs::File::create(temp).map_err(|error| format!("创建文件失败: {error}"))?;
    receive_file_stream(stream, size, &mut file, transfer, done_total)?;
    file.flush().map_err(|error| format!("写入文件失败: {error}"))?;
    Ok(size)
}

fn set_transfer(transfer: &Arc<Mutex<Option<TransferState>>>, state: TransferState) {
    if let Ok(mut slot) = transfer.lock() {
        *slot = Some(state);
        if let Some(current) = slot.as_ref() {
            emit_event(transfer_event(current));
        }
    }
}

/// 传输中更新已传字节，并按开始时间重算平均速度。
fn advance_transfer(transfer: &Arc<Mutex<Option<TransferState>>>, done: u64) {
    if let Ok(mut slot) = transfer.lock() {
        if let Some(state) = slot.as_mut() {
            state.done_bytes = done;
            update_transfer_rate(state);
        }
    }
}

/// 传输结束：保留开始时间，结算总耗时与平均速度。
fn finish_transfer(transfer: &Arc<Mutex<Option<TransferState>>>, done: u64) {
    if let Ok(mut slot) = transfer.lock() {
        if let Some(state) = slot.as_mut() {
            state.active = false;
            state.done_bytes = done;
            state.error = None;
            update_transfer_rate(state);
            emit_event(transfer_event(state));
        }
    }
}

fn update_transfer_rate(state: &mut TransferState) {
    let elapsed = now_ms().saturating_sub(state.started_at_ms);
    state.elapsed_ms = elapsed;
    state.speed_bps = if elapsed > 0 {
        ((state.done_bytes as u128) * 1000 / elapsed) as u64
    } else {
        0
    };
}

/// LAN 互传的本地设置（绑定、剪贴板开关、PIN、设备备注），存 `<数据目录>/lan_share/settings.json`。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct LanShareSettings {
    #[serde(default, rename = "boundDeviceId")]
    bound_device_id: Option<String>,
    #[serde(default, rename = "clipboardSync")]
    clipboard_sync: bool,
    #[serde(default)]
    pin: String,
    #[serde(default, rename = "screenshotShareMode")]
    screenshot_share_mode: String,
    #[serde(default)]
    notes: BTreeMap<String, String>,
}

fn settings_path(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("settings.json")
}

fn load_settings(data_dir: &std::path::Path) -> LanShareSettings {
    fs::read_to_string(settings_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_settings(data_dir: &std::path::Path, settings: &LanShareSettings) -> Result<(), String> {
    let text = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
    fs::write(settings_path(data_dir), text).map_err(|error| format!("保存设置失败: {error}"))
}

/// 把旧布局（数据目录根的 `lan_share_received/` 与两个 txt）迁移到 `lan_share/`。
fn migrate_legacy_layout(
    storage_dir: &std::path::Path,
    data_dir: &std::path::Path,
    received_dir: &std::path::Path,
) {
    let _ = fs::create_dir_all(received_dir);
    let legacy_received = storage_dir.join("lan_share_received");
    if legacy_received.is_dir() {
        if let Ok(entries) = fs::read_dir(&legacy_received) {
            for entry in entries.flatten() {
                let target = received_dir.join(entry.file_name());
                if !target.exists() {
                    let _ = fs::rename(entry.path(), &target);
                }
            }
        }
        let _ = fs::remove_dir(&legacy_received);
    }
    if !settings_path(data_dir).exists() {
        let mut legacy = LanShareSettings::default();
        if let Ok(value) = fs::read_to_string(storage_dir.join("lan_share_bound.txt")) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                legacy.bound_device_id = Some(trimmed.to_owned());
            }
        }
        if let Ok(value) = fs::read_to_string(storage_dir.join("lan_share_clipboard_sync.txt")) {
            legacy.clipboard_sync = value.trim() == "1";
        }
        let _ = save_settings(data_dir, &legacy);
    }
    let _ = fs::remove_file(storage_dir.join("lan_share_bound.txt"));
    let _ = fs::remove_file(storage_dir.join("lan_share_clipboard_sync.txt"));
}

#[derive(Clone, Debug)]
struct PendingPin {
    device_id: String,
    device_name: String,
    input: Option<String>,
    rejected: bool,
    /// 拒绝时给接收端显示的文案（默认「您已拒绝接收」）。
    reason: Option<String>,
}

const PIN_WAIT_SECONDS: u64 = 20;
/// 发送方等待 PIN 回执的读超时（覆盖接收方 20 秒输入时间 + 余量）。
const PIN_ACK_TIMEOUT_SECONDS: u64 = 25;

/// PIN / 绑定相关的共享状态（接收线程与发送线程都要用）。
#[derive(Clone)]
struct PinContext {
    pending: Arc<(Mutex<Option<PendingPin>>, std::sync::Condvar)>,
    bound: Arc<Mutex<Option<String>>>,
    settings: Arc<Mutex<LanShareSettings>>,
    /// 最近一次 PIN 结果：`ok` / `rejected` / `timeout` / `wrong`。
    last_result: Arc<Mutex<Option<String>>>,
}

impl PinContext {
    fn set_last_result(&self, value: &str) {
        if let Ok(mut slot) = self.last_result.lock() {
            *slot = Some(value.to_owned());
        }
        if value == "ok" {
            emit_event(serde_json::json!({ "kind": "pin", "result": "ok" }));
        }
    }

    fn is_bound(&self, device_id: &str) -> bool {
        self.bound
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .map(|id| id == device_id)
            .unwrap_or(false)
    }

    fn own_pin(&self) -> String {
        self.settings
            .lock()
            .map(|value| value.pin.clone())
            .unwrap_or_default()
    }

    /// 目标未绑定且本机设置了 PIN 时，需要对方接收方输入本机 PIN。
    fn needs_pin(&self, _device_id: &str) -> bool {
        // 发送方只要本机 PIN 非空就要求校验；是否免校验由接收方按双向绑定判断。
        !self.own_pin().is_empty()
    }

    /// 接收方：等待用户输入对方 PIN，然后发给发送方校验。
    fn confirm(&self, stream: &mut TcpStream, frame: &Frame) -> Result<(), String> {
        let (lock, cvar) = &*self.pending;
        if let Ok(mut slot) = lock.lock() {
            *slot = Some(PendingPin {
                device_id: frame.from.clone(),
                device_name: frame.from_name.clone(),
                input: None,
                rejected: false,
                reason: None,
            });
            cvar.notify_all();
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(PIN_WAIT_SECONDS);
        // 等待输入期间探测对端是否断开：断开后立即结束等待并提示。
        let stop_probe = Arc::new(AtomicBool::new(false));
        if let Ok(mut probe) = stream.try_clone() {
            let _ = probe.set_read_timeout(Some(std::time::Duration::from_millis(200)));
            let probe_pending = Arc::clone(&self.pending);
            let probe_stop = Arc::clone(&stop_probe);
            thread::spawn(move || {
                let mut buffer = [0_u8; 1];
                loop {
                    if probe_stop.load(Ordering::Acquire) {
                        break;
                    }
                    let disconnected = match probe.peek(&mut buffer) {
                        Ok(0) => true,
                        Ok(_) => false,
                        Err(ref error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                || error.kind() == std::io::ErrorKind::TimedOut =>
                        {
                            false
                        }
                        Err(_) => true,
                    };
                    if disconnected {
                        if let Ok(mut slot) = probe_pending.0.lock() {
                            if let Some(pending) = slot.as_mut() {
                                pending.rejected = true;
                                pending.reason = Some("对方已断开连接".to_owned());
                            }
                        }
                        probe_pending.1.notify_all();
                        break;
                    }
                    thread::sleep(std::time::Duration::from_millis(100));
                }
            });
        }
        let mut slot = lock.lock().map_err(|_| "PIN 状态不可用".to_owned())?;
        let outcome: Option<Option<String>> = loop {
            if let Some(pending) = slot.as_ref() {
                if pending.rejected {
                    break Some(None);
                }
                if let Some(value) = pending.input.clone() {
                    break Some(Some(value));
                }
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                break None;
            }
            let (next, _) = cvar
                .wait_timeout(slot, deadline - now)
                .map_err(|_| "PIN 等待失败".to_owned())?;
            slot = next;
        };
        let rejected_text = slot.as_ref().and_then(|pending| pending.reason.clone());
        *slot = None;
        cvar.notify_all();
        drop(slot);
        stop_probe.store(true, Ordering::Release);
        let pin = match outcome {
            Some(Some(value)) if !value.is_empty() => value,
            rejected => {
                // 显式回失败结果，避免发送方只看到连接关闭；发送方统一看「对方未确认接收」。
                let mut result = control_frame("pin_result");
                result.ok = false;
                result.error = "对方未确认接收".to_owned();
                let _ = write_frame(stream, &serde_json::to_vec(&result).unwrap_or_default());
                self.set_last_result(if rejected.is_some() { "rejected" } else { "timeout" });
                return Err(match rejected {
                    Some(None) => rejected_text.unwrap_or_else(|| "您已拒绝接收".to_owned()),
                    _ => "等待 PIN 超时".to_owned(),
                });
            }
        };
        let mut pin_frame = control_frame("pin");
        pin_frame.pin = pin;
        let bytes = serde_json::to_vec(&pin_frame).map_err(|error| error.to_string())?;
        write_frame(stream, &bytes)?;
        let payload = read_frame(stream)?;
        let result = serde_json::from_slice::<Frame>(&payload)
            .map_err(|error| format!("PIN 回执解析失败: {error}"))?;
        if result.kind != "pin_result" || !result.ok {
            self.set_last_result("wrong");
            return Err(if result.error.is_empty() {
                "PIN 错误".to_owned()
            } else {
                result.error
            });
        }
        self.set_last_result("ok");
        Ok(())
    }

    /// 发送方：读取对端回执；若对端先发 PIN 帧则校验并回结果，再读真正的 ack。
    fn await_ack(&self, stream: &mut TcpStream, expected_kind: &str) -> Result<Frame, String> {
        // PIN 等待期间接收方可能停在输入弹窗（最长 20 秒），这里放宽读超时。
        let original = stream.read_timeout().ok().flatten();
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(
            PIN_ACK_TIMEOUT_SECONDS,
        )));
        let result = self.await_ack_inner(stream, expected_kind);
        if let Some(timeout) = original {
            let _ = stream.set_read_timeout(Some(timeout));
        }
        result
    }

    fn await_ack_inner(&self, stream: &mut TcpStream, expected_kind: &str) -> Result<Frame, String> {
        let own_pin = self.own_pin();
        let mut payload = read_frame(stream)?;
        let mut reply = serde_json::from_slice::<Frame>(&payload)
            .map_err(|error| format!("回执解析失败: {error}"))?;
        if reply.kind == "pin" {
            let ok = !own_pin.is_empty() && reply.pin == own_pin;
            let mut result = control_frame("pin_result");
            result.ok = ok;
            result.error = if ok { String::new() } else { "PIN 错误".to_owned() };
            let bytes = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
            write_frame(stream, &bytes)?;
            if !ok {
                return Err("对方 PIN 校验失败".to_owned());
            }
            payload = read_frame(stream)?;
            reply = serde_json::from_slice::<Frame>(&payload)
                .map_err(|error| format!("回执解析失败: {error}"))?;
        }
        if reply.kind == "pin_result" && !reply.ok {
            return Err(if reply.error.is_empty() {
                "对方未确认接收".to_owned()
            } else {
                reply.error
            });
        }
        if reply.kind != expected_kind {
            return Err(format!("期望 {expected_kind}，收到 {}", reply.kind));
        }
        Ok(reply)
    }
}

fn control_frame(kind: &str) -> Frame {
    Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: kind.to_owned(),
        from: String::new(),
        from_name: String::new(),
        text: String::new(),
        ok: false,
        error: String::new(),
        name: String::new(),
        size: 0,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required: false,
        bound_to_you: false,
        pin: String::new(),
    }
}

/// 接收方提交输入的 PIN（前端调用）。
pub fn submit_pin(pin: String) -> Result<(), String> {
    let trimmed = pin.trim().to_owned();
    if trimmed.is_empty() {
        return Err("请输入 PIN".to_owned());
    }
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let (lock, cvar) = &*current.pending_pin;
    if let Ok(mut slot) = lock.lock() {
        if let Some(pending) = slot.as_mut() {
            pending.input = Some(trimmed);
            cvar.notify_all();
        }
    }
    Ok(())
}

/// 接收方拒绝本次接收（reason 用于接收端自己的提示文案）。
pub fn reject_pin(reason: Option<String>) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let (lock, cvar) = &*current.pending_pin;
    if let Ok(mut slot) = lock.lock() {
        if let Some(pending) = slot.as_mut() {
            pending.rejected = true;
            pending.reason = reason.filter(|value| !value.trim().is_empty());
            cvar.notify_all();
        }
    }
    Ok(())
}

fn set_transfer_error(
    transfer: &Arc<Mutex<Option<TransferState>>>,
    direction: &str,
    peer_name: &str,
    file_name: &str,
    total: u64,
    error: &str,
) {
    if direction == "send" {
        if let Some(device_name) = take_screenshot_share_pending() {
            crate::windows_notification::notify_screenshot_share_failed(&device_name, error);
        }
    }
    // 失败/取消时保留已传输进度，不要把进度清零。
    let (done, files_total, files_done) = transfer
        .lock()
        .ok()
        .and_then(|slot| {
            slot.as_ref()
                .map(|state| (state.done_bytes, state.files_total, state.files_done))
        })
        .unwrap_or((0, 0, 0));
    set_transfer(
        transfer,
        TransferState {
            active: false,
            direction: direction.to_owned(),
            peer_name: peer_name.to_owned(),
            file_name: file_name.to_owned(),
            total_bytes: total,
            done_bytes: done.min(total),
            started_at_ms: now_ms(),
            elapsed_ms: 0,
            speed_bps: 0,
            files_total,
            files_done,
            current_file: String::new(),
            error: Some(error.to_owned()),
        },
    );
}

fn sanitize_file_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = base
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim().to_owned();
    if trimmed.is_empty() {
        "received_file".to_owned()
    } else {
        trimmed
    }
}

fn unique_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let path = std::path::Path::new(name);
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_owned());
    let extension = path.extension().map(|value| value.to_string_lossy().to_string());
    for index in 1..1000 {
        let file_name = match &extension {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(file_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.bin", now_ms()))
}

/// 接收一个批次：读文件清单 → 逐个收文件 → 按相对路径落盘。
/// 按文件后缀给接收方分类目录。
fn category_dir(file_name: &str) -> &'static str {
    let extension = std::path::Path::new(file_name)
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "heic" | "heif" | "svg" | "ico"
        | "tif" | "tiff" => "图片",
        "mp4" | "mov" | "avi" | "mkv" | "webm" | "flv" | "wmv" | "m4v" => "视频",
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" => "音频",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "csv"
        | "rtf" | "odt" | "ods" | "odp" | "epub" => "文档",
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst" => "压缩包",
        _ => "其他",
    }
}

/// 删除接收目录下所有 `.part` 残留，并顺带清理空目录；返回删除的文件数。
pub fn clean_temp_files() -> Result<usize, String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let mut removed = 0;
    clean_part_files(&current.received_dir, &mut removed, true)?;
    Ok(removed)
}

fn clean_part_files(
    dir: &std::path::Path,
    removed: &mut usize,
    is_root: bool,
) -> Result<(), String> {
    let entries = std::fs::read_dir(dir).map_err(|error| format!("读取目录失败: {error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("读取目录失败: {error}"))?;
        let path = entry.path();
        if path.is_dir() {
            clean_part_files(&path, removed, false)?;
            let empty = std::fs::read_dir(&path)
                .map(|mut iterator| iterator.next().is_none())
                .unwrap_or(false);
            if empty && !is_root {
                let _ = std::fs::remove_dir(&path);
            }
        } else if path
            .extension()
            .map(|value| value.eq_ignore_ascii_case("part"))
            .unwrap_or(false)
            && std::fs::remove_file(&path).is_ok()
        {
            *removed += 1;
        }
    }
    Ok(())
}

fn receive_batch(
    mut stream: TcpStream,
    frame: Frame,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    received: &Arc<Mutex<Vec<ReceivedFile>>>,
    received_dir: &std::path::Path,
) -> Result<(), String> {
    let files = frame.files;
    let total: u64 = files.iter().map(|file| file.size).sum();
    if files.is_empty() || files.len() > MAX_BATCH_FILES || total > MAX_BATCH_BYTES {
        let reject = file_result_frame("batch_ack", "", 0, false, "批次大小或数量非法");
        let bytes = serde_json::to_vec(&reject).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;
        return Ok(());
    }
    let accept = file_result_frame("batch_ack", "", total, true, "");
    let bytes = serde_json::to_vec(&accept).map_err(|error| error.to_string())?;
    write_frame(&mut stream, &bytes)?;

    {
        let mut state = TransferState::begin("recv", &frame.from_name, "", total);
        state.files_total = files.len();
        set_transfer(transfer, state);
    }
    let _ = stream.set_read_timeout(Some(FILE_TIMEOUT));

    let mut done_total = 0u64;
    let mut last_target: Option<std::path::PathBuf> = None;
    let mut last_display_name = String::new();
    let mut received_entries: Vec<SentEntry> = Vec::new();
    for (index, expected) in files.iter().enumerate() {
        let payload = read_frame(&mut stream)?;
        let file_frame = serde_json::from_slice::<Frame>(&payload)
            .map_err(|error| format!("报文解析失败: {error}"))?;
        if file_frame.kind != "file" {
            return Err(format!("批次内报文类型非法: {}", file_frame.kind));
        }
        let rel_raw = if file_frame.rel_path.is_empty() {
            expected.rel_path.clone()
        } else {
            file_frame.rel_path.clone()
        };
        let size = expected.size;
        let display_name = rel_raw
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(&rel_raw)
            .to_owned();

        // 仍校验相对路径合法性（非法路径直接拒收），落盘只用文件名。
        let _relative = match sanitize_rel_path(&rel_raw) {
            Some(path) => path,
            None => {
                let reject =
                    file_result_frame("file_ack", &display_name, size, false, "非法文件路径");
                let bytes = serde_json::to_vec(&reject).map_err(|error| error.to_string())?;
                write_frame(&mut stream, &bytes)?;
                return Err("非法文件路径".to_owned());
            }
        };
        // 接收文件统一按后缀分类（不再有「文件夹」分类目录）。
        let base = received_dir.join(category_dir(&display_name));
        let _ = std::fs::create_dir_all(&base);
        let target = unique_path(&base, &display_name);
        let temp = target.with_extension("part");
        let accept = file_result_frame("file_ack", &display_name, size, true, "");
        let bytes = serde_json::to_vec(&accept).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;

        if let Ok(mut slot) = transfer.lock() {
            if let Some(state) = slot.as_mut() {
                state.current_file = rel_raw.clone();
                state.files_done = index;
            }
        }

        let mut file =
            std::fs::File::create(&temp).map_err(|error| format!("创建文件失败: {error}"))?;
        let stream_result =
            receive_file_stream(&mut stream, size, &mut file, transfer, &mut done_total);
        let flush_result = file.flush();
        drop(file);
        if let Err(message) = stream_result {
            let _ = std::fs::remove_file(&temp);
            set_transfer_error(
                transfer,
                "recv",
                &frame.from_name,
                &display_name,
                total,
                &message,
            );
            return Err(message);
        }
        if let Err(error) = flush_result {
            let _ = std::fs::remove_file(&temp);
            let message = format!("写入文件失败: {error}");
            set_transfer_error(
                transfer,
                "recv",
                &frame.from_name,
                &display_name,
                total,
                &message,
            );
            return Err(message);
        }
        std::fs::rename(&temp, &target).map_err(|error| format!("保存文件失败: {error}"))?;
        last_target = Some(target.clone());
        last_display_name = display_name.clone();
        received_entries.push(SentEntry {
            name: display_name.clone(),
            size,
            is_dir: false,
            top: true,
        });

        let done = file_result_frame("file_done", &display_name, size, true, "");
        let bytes = serde_json::to_vec(&done).map_err(|error| error.to_string())?;
        write_frame(&mut stream, &bytes)?;
    }

    if let Some(target) = &last_target {
        if let Ok(mut list) = received.lock() {
            if files.len() == 1 {
                list.push(ReceivedFile {
                    name: last_display_name.clone(),
                    path: target.to_string_lossy().to_string(),
                    size: total,
                    from_name: frame.from_name.clone(),
                    received_at_ms: now_ms(),
                    entries: Vec::new(),
                });
            } else {
                list.push(ReceivedFile {
                    name: format!("{} 个文件", received_entries.len()),
                    path: target.to_string_lossy().to_string(),
                    size: total,
                    from_name: frame.from_name.clone(),
                    received_at_ms: now_ms(),
                    entries: received_entries.clone(),
                });
            }
            if list.len() > RECEIVED_LIMIT {
                let drop_count = list.len() - RECEIVED_LIMIT;
                list.drain(0..drop_count);
            }
        }
        persist_history();
    }

    if let Ok(mut slot) = transfer.lock() {
        if let Some(state) = slot.as_mut() {
            state.files_done = files.len();
            state.current_file = String::new();
        }
    }
    finish_transfer(transfer, done_total);
    crate::windows_notification::notify_lan_received(&format!(
        "已接收 {} 个文件 · 来自 {}",
        files.len(),
        frame.from_name
    ));
    #[cfg(windows)]
    {
        // 接收完成后自动打开最后收到的文件所在位置并选中。
        if let Some(path) = &last_target {
            let _ = open_folder_and_select(&path.to_string_lossy());
        }
    }
    Ok(())
}

/// 把对端给的相对路径清洗成安全的本地相对路径（去掉 `..`、绝对路径与非法字符）。
fn sanitize_rel_path(raw: &str) -> Option<std::path::PathBuf> {
    let mut parts: Vec<String> = Vec::new();
    for part in raw.split(['/', '\\']) {
        let trimmed = part.trim();
        if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
            continue;
        }
        let cleaned: String = trimmed
            .chars()
            .map(|ch| {
                if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                    '_'
                } else {
                    ch
                }
            })
            .collect();
        let cleaned = cleaned.trim().trim_start_matches('.').trim().to_owned();
        if !cleaned.is_empty() {
            parts.push(cleaned);
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.iter().collect())
    }
}

fn unique_relative_path(dir: &std::path::Path, relative: &std::path::Path) -> std::path::PathBuf {
    let candidate = dir.join(relative);
    if !candidate.exists() {
        return candidate;
    }
    let parent = candidate.parent().unwrap_or(dir);
    let file_name = candidate
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_owned());
    let name_path = std::path::Path::new(&file_name);
    let stem = name_path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.clone());
    let extension = name_path
        .extension()
        .map(|value| value.to_string_lossy().to_string());
    for index in 1..1000 {
        let name = match &extension {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let next = parent.join(name);
        if !next.exists() {
            return next;
        }
    }
    parent.join(format!("{stem}-{}.bin", now_ms()))
}

/// 逐本地 IPv4 绑定源地址再连接目标。
///
/// 必须这样做：本机装了 Clash 等 TUN 代理时，默认路由会让到局域网 IP 的 TCP
/// 出站连接被虚拟网卡接管（表现为连接立即被关闭），绑定真实网卡地址后才能直连。
fn connect_with_local_source(target: SocketAddr) -> Result<TcpStream, String> {
    use socket2::{Domain, Protocol, Socket, Type};

    let mut candidates = local_ipv4_addresses();
    candidates.sort_by_key(|address| !is_private_lan(*address));
    let mut errors: Vec<String> = Vec::new();
    for source in candidates {
        let socket = match Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)) {
            Ok(socket) => socket,
            Err(error) => {
                errors.push(error.to_string());
                continue;
            }
        };
        if let Err(error) = socket.bind(&SocketAddr::from((source, 0)).into()) {
            errors.push(format!("{source}: {error}"));
            continue;
        }
        match socket.connect(&target.into()) {
            Ok(()) => return Ok(socket.into()),
            Err(error) => errors.push(format!("{source}: {error}")),
        }
    }
    if errors.is_empty() {
        return Err("本机没有可用网卡".to_owned());
    }
    Err(format!("连接设备失败: {}", errors.join("; ")))
}

fn is_private_lan(address: Ipv4Addr) -> bool {
    let octets = address.octets();
    octets[0] == 10
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 168)
}

/// 向已发现设备发送一段文本；先释放会话锁再连网，避免阻塞前端快照轮询。
pub fn send_text(device_id: &str, text: &str) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("文本为空".to_owned());
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err("文本过长".to_owned());
    }
    let (address, self_id, self_name, pin_ctx) = {
        let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
        let current = guard.as_ref().ok_or("局域网互传未开启")?;
        let table = current.devices.lock().map_err(|_| "设备表不可用")?;
        let device = table.get(device_id).ok_or("设备已离线")?;
        let ip = device
            .ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "设备地址无效")?;
        (
            SocketAddr::from((ip, TRANSFER_PORT)),
            current.self_id.clone(),
            current.self_name.clone(),
            PinContext {
                pending: Arc::clone(&current.pending_pin),
                bound: Arc::clone(&current.bound_device_id),
                settings: Arc::clone(&current.settings),
                last_result: Arc::clone(&current.last_pin_result),
            },
        )
    };

    let mut stream = connect_with_local_source(address)?;
    let _ = stream.set_read_timeout(Some(TRANSPORT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(TRANSPORT_TIMEOUT));

    let frame = Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: "text".to_owned(),
        from: self_id,
        from_name: self_name,
        text: text.to_owned(),
        ok: false,
        error: String::new(),
        name: String::new(),
        size: 0,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required: pin_ctx.needs_pin(device_id),
        bound_to_you: pin_ctx.is_bound(device_id),
        pin: String::new(),
    };
    let payload = serde_json::to_vec(&frame).map_err(|error| format!("序列化失败: {error}"))?;
    write_frame(&mut stream, &payload)?;

    let ack = pin_ctx.await_ack(&mut stream, "ack")?;
    if !ack.ok {
        return Err(if ack.error.is_empty() {
            "对方拒收".to_owned()
        } else {
            ack.error
        });
    }
    Ok(())
}

/// 向已发现设备发送一个文件；命令立即返回，进度通过 snapshot 轮询。
pub fn send_file(device_id: &str, path: &str) -> Result<(), String> {
    let metadata = fs::metadata(path).map_err(|error| format!("读取文件失败: {error}"))?;
    if !metadata.is_file() {
        return Err("只能发送单个文件".to_owned());
    }
    let size = metadata.len();
    if size == 0 {
        return Err("文件为空".to_owned());
    }
    if size > MAX_FILE_BYTES {
        return Err("文件超过 2GB 上限".to_owned());
    }
    let name = std::path::Path::new(path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "file.bin".to_owned());

    let (address, self_id, self_name, transfer, peer_name, pin_ctx, pin_required) = {
        let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
        let current = guard.as_ref().ok_or("局域网互传未开启")?;
        if let Ok(slot) = current.transfer.lock() {
            if slot.as_ref().is_some_and(|state| state.active) {
                return Err("已有传输进行中".to_owned());
            }
        }
        let table = current.devices.lock().map_err(|_| "设备表不可用")?;
        let device = table.get(device_id).ok_or("设备已离线")?;
        let ip = device.ip.parse::<Ipv4Addr>().map_err(|_| "设备地址无效")?;
        let pin_ctx = PinContext {
            pending: Arc::clone(&current.pending_pin),
            bound: Arc::clone(&current.bound_device_id),
            settings: Arc::clone(&current.settings),
            last_result: Arc::clone(&current.last_pin_result),
        };
        let pin_required = pin_ctx.needs_pin(device_id);
        (
            SocketAddr::from((ip, TRANSFER_PORT)),
            current.self_id.clone(),
            current.self_name.clone(),
            Arc::clone(&current.transfer),
            device.name.clone(),
            pin_ctx,
            pin_required,
        )
    };

    set_transfer(
        &transfer,
        TransferState::begin("send", &peer_name, &name, size),
    );

    let path = path.to_owned();
    let sender_transfer = Arc::clone(&transfer);
    let sender_pin = pin_ctx.clone();
    let sender_name = name.clone();
    let sender_peer = peer_name.clone();
    let sender_device = device_id.to_owned();
    let fail_transfer = Arc::clone(&transfer);
    let fail_name = name.clone();
    let fail_peer = peer_name;
    thread::Builder::new()
        .name("lan-share-send-file".to_owned())
        .spawn(move || {
            match do_send_file(
                address,
                &self_id,
                &self_name,
                &path,
                &sender_name,
                size,
                &sender_transfer,
                &sender_pin,
                pin_required,
                sender_pin.is_bound(&sender_device),
            ) {
                Ok(()) => {
                    record_sent(
                        "file",
                        &sender_name,
                        size,
                        &sender_device,
                        &sender_peer,
                        true,
                        "",
                        vec![SentEntry { name: sender_name.clone(), size, is_dir: false, top: true }],
                    );
                }
                Err(message) => {
                    set_transfer_error(
                        &sender_transfer,
                        "send",
                        &sender_peer,
                        &sender_name,
                        size,
                        &message,
                    );
                    record_sent(
                        "file",
                        &sender_name,
                        size,
                        &sender_device,
                        &sender_peer,
                        false,
                        &message,
                        vec![SentEntry { name: sender_name.clone(), size, is_dir: false, top: true }],
                    );
                }
            }
        })
        .map_err(move |error| {
            let message = format!("启动发送线程失败: {error}");
            set_transfer_error(&fail_transfer, "send", &fail_peer, &fail_name, size, &message);
            message
        })?;
    Ok(())
}

fn do_send_file(
    address: SocketAddr,
    self_id: &str,
    self_name: &str,
    path: &str,
    name: &str,
    size: u64,
    transfer: &Arc<Mutex<Option<TransferState>>>,
    pin_ctx: &PinContext,
    pin_required: bool,
    bound_to_you: bool,
) -> Result<(), String> {
    let mut stream = connect_with_local_source(address)?;
    let _ = stream.set_read_timeout(Some(FILE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(FILE_TIMEOUT));

    let offer = Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: "file".to_owned(),
        from: self_id.to_owned(),
        from_name: self_name.to_owned(),
        text: String::new(),
        ok: false,
        error: String::new(),
        name: name.to_owned(),
        size,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: String::new(),
        pin_required,
        bound_to_you,
        pin: String::new(),
    };
    let bytes = serde_json::to_vec(&offer).map_err(|error| format!("序列化失败: {error}"))?;
    write_frame(&mut stream, &bytes)?;

    let reply = pin_ctx.await_ack(&mut stream, "file_ack")?;
    if !reply.ok {
        return Err(if reply.error.is_empty() {
            "对方拒收".to_owned()
        } else {
            reply.error
        });
    }

    let mut file = std::fs::File::open(path).map_err(|error| format!("打开文件失败: {error}"))?;
    let mut done = 0u64;
    send_file_stream(&mut stream, &mut file, transfer, &mut done)?;
    stream
        .flush()
        .map_err(|error| format!("发送文件数据失败: {error}"))?;

    let done_payload = read_frame(&mut stream)?;
    let done_frame = serde_json::from_slice::<Frame>(&done_payload)
        .map_err(|error| format!("回执解析失败: {error}"))?;
    if done_frame.kind != "file_done" || !done_frame.ok {
        return Err(if done_frame.error.is_empty() {
            "对方未确认完成".to_owned()
        } else {
            done_frame.error
        });
    }

    finish_transfer(transfer, done);
    Ok(())
}

struct SendEntry {
    abs_path: std::path::PathBuf,
    rel_path: String,
    size: u64,
    /// 是否为用户直接选择的顶层项（目录内展开的文件为 false）。
    top: bool,
    /// 顶层项是否为文件夹。
    is_dir: bool,
}

/// 把用户选的路径展开成文件清单：目录递归，保留相对结构；多选文件各自为一项。
fn collect_send_entries(paths: &[String]) -> Result<Vec<SendEntry>, String> {
    let mut entries: Vec<SendEntry> = Vec::new();
    for raw in paths {
        let path = std::path::PathBuf::from(raw);
        if path.is_dir() {
            return Err("不支持发送文件夹，请选择文件".to_owned());
        } else if path.is_file() {
            let size = std::fs::metadata(&path)
                .map_err(|error| format!("读取文件失败: {error}"))?
                .len();
            let name = path
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| "file.bin".to_owned());
            entries.push(SendEntry {
                abs_path: path,
                rel_path: name,
                size,
                top: true,
                is_dir: false,
            });
        }
    }
    if entries.is_empty() {
        return Err("没有可发送的文件".to_owned());
    }
    if entries.len() > MAX_BATCH_FILES {
        return Err(format!("文件数量超过 {MAX_BATCH_FILES} 个上限"));
    }
    let total: u64 = entries.iter().map(|entry| entry.size).sum();
    if total > MAX_BATCH_BYTES {
        return Err("批次总大小超过 10GB 上限".to_owned());
    }
    Ok(entries)
}

fn collect_dir_entries(
    dir: &std::path::Path,
    prefix: &str,
    out: &mut Vec<SendEntry>,
) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|error| format!("读取目录失败: {error}"))? {
        let entry = entry.map_err(|error| format!("读取目录失败: {error}"))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = format!("{prefix}/{name}");
        if path.is_dir() {
            collect_dir_entries(&path, &rel, out)?;
        } else if path.is_file() {
            let size = entry
                .metadata()
                .map_err(|error| format!("读取文件失败: {error}"))?
                .len();
            out.push(SendEntry {
                abs_path: path,
                rel_path: rel,
                size,
                top: false,
                is_dir: false,
            });
        }
    }
    Ok(())
}

/// 目录总大小（仅用于历史展示的文件夹条目）。
fn dir_total_size(dir: &std::path::Path) -> u64 {
    let mut total = 0u64;
    let Ok(read) = std::fs::read_dir(dir) else { return 0 };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            total += dir_total_size(&path);
        } else if let Ok(meta) = entry.metadata() {
            total += meta.len();
        }
    }
    total
}

/// 向已发现设备发送一批文件（多文件或文件夹）；命令立即返回，进度走 snapshot。
pub fn send_files(device_id: &str, paths: &[String]) -> Result<(), String> {
    let entries = collect_send_entries(paths)?;
    let total: u64 = entries.iter().map(|entry| entry.size).sum();
    let top_files = entries.iter().filter(|entry| entry.top && !entry.is_dir).count();
    let top_dirs = entries.iter().filter(|entry| entry.top && entry.is_dir).count();
    let label = if top_dirs == 0 {
        if top_files == 1 {
            entries
                .iter()
                .find(|entry| entry.top)
                .map(|entry| entry.rel_path.clone())
                .unwrap_or_else(|| "1 个文件".to_owned())
        } else {
            format!("{top_files} 个文件")
        }
    } else if top_files == 0 {
        if top_dirs == 1 {
            entries
                .iter()
                .find(|entry| entry.top && entry.is_dir)
                .map(|entry| entry.rel_path.clone())
                .unwrap_or_else(|| "1 个文件夹".to_owned())
        } else {
            format!("{top_dirs} 个文件夹")
        }
    } else {
        format!("{top_files} 个文件 {top_dirs} 个文件夹")
    };

    let (address, self_id, self_name, transfer, peer_name, pin_ctx, pin_required) = {
        let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
        let current = guard.as_ref().ok_or("局域网互传未开启")?;
        if let Ok(slot) = current.transfer.lock() {
            if slot.as_ref().is_some_and(|state| state.active) {
                return Err("已有传输进行中".to_owned());
            }
        }
        let table = current.devices.lock().map_err(|_| "设备表不可用")?;
        let device = table.get(device_id).ok_or("设备已离线")?;
        let ip = device.ip.parse::<Ipv4Addr>().map_err(|_| "设备地址无效")?;
        let pin_ctx = PinContext {
            pending: Arc::clone(&current.pending_pin),
            bound: Arc::clone(&current.bound_device_id),
            settings: Arc::clone(&current.settings),
            last_result: Arc::clone(&current.last_pin_result),
        };
        let pin_required = pin_ctx.needs_pin(device_id);
        (
            SocketAddr::from((ip, TRANSFER_PORT)),
            current.self_id.clone(),
            current.self_name.clone(),
            Arc::clone(&current.transfer),
            device.name.clone(),
            pin_ctx,
            pin_required,
        )
    };

    {
        let mut state = TransferState::begin("send", &peer_name, &label, total);
        state.files_total = entries.len();
        set_transfer(&transfer, state);
    }

    let sender_transfer = Arc::clone(&transfer);
    let sender_pin = pin_ctx.clone();
    let sender_peer = peer_name.clone();
    let sender_label = label.clone();
    let sender_device = device_id.to_owned();
    let fail_transfer = Arc::clone(&transfer);
    let fail_peer = peer_name;
    let fail_label = label;
    thread::Builder::new()
        .name("lan-share-send-files".to_owned())
        .spawn(move || {
            match do_send_files(
                address,
                &self_id,
                &self_name,
                &entries,
                &sender_transfer,
                &sender_pin,
                pin_required,
                sender_pin.is_bound(&sender_device),
            ) {
                Ok(()) => {
                    let history_entries: Vec<SentEntry> = entries
                        .iter()
                        .map(|entry| SentEntry {
                            name: entry.rel_path.clone(),
                            size: entry.size,
                            is_dir: entry.is_dir,
                            top: entry.top,
                        })
                        .collect();
                    record_sent(
                        "file",
                        &sender_label,
                        total,
                        &sender_device,
                        &sender_peer,
                        true,
                        "",
                        history_entries,
                    );
                }
                Err(message) => {
                    set_transfer_error(
                        &sender_transfer,
                        "send",
                        &sender_peer,
                        &sender_label,
                        total,
                        &message,
                    );
                    let history_entries: Vec<SentEntry> = entries
                        .iter()
                        .map(|entry| SentEntry {
                            name: entry.rel_path.clone(),
                            size: entry.size,
                            is_dir: entry.is_dir,
                            top: entry.top,
                        })
                        .collect();
                    record_sent(
                        "file",
                        &sender_label,
                        total,
                        &sender_device,
                        &sender_peer,
                        false,
                        &message,
                        history_entries,
                    );
                }
            }
        })
        .map_err(move |error| {
            let message = format!("启动发送线程失败: {error}");
            set_transfer_error(&fail_transfer, "send", &fail_peer, &fail_label, total, &message);
            message
        })?;
    Ok(())
}

fn do_send_files(
    address: SocketAddr,
    self_id: &str,
    self_name: &str,
    entries: &[SendEntry],
    transfer: &Arc<Mutex<Option<TransferState>>>,
    pin_ctx: &PinContext,
    pin_required: bool,
    bound_to_you: bool,
) -> Result<(), String> {
    // 发送前预检查文件可读性：无法打开的文件跳过，其余照常发送。
    let mut sendable: Vec<&SendEntry> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    for entry in entries {
        if std::fs::File::open(&entry.abs_path).is_ok() {
            sendable.push(entry);
        } else {
            skipped.push(entry.rel_path.clone());
        }
    }
    if sendable.is_empty() {
        return Err("所有文件都无法读取（可能被占用或没有权限）".to_owned());
    }
    let total: u64 = sendable.iter().map(|entry| entry.size).sum();
    let mut stream = connect_with_local_source(address)?;
    let _ = stream.set_read_timeout(Some(FILE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(FILE_TIMEOUT));

    let files: Vec<BatchFile> = sendable
        .iter()
        .map(|entry| BatchFile {
            rel_path: entry.rel_path.clone(),
            size: entry.size,
        })
        .collect();
    let mut batch = batch_frame(&files, total);
    batch.from = self_id.to_owned();
    batch.from_name = self_name.to_owned();
    batch.pin_required = pin_required;
    batch.bound_to_you = bound_to_you;
    let bytes = serde_json::to_vec(&batch).map_err(|error| format!("序列化失败: {error}"))?;
    write_frame(&mut stream, &bytes)?;

    let reply = pin_ctx.await_ack(&mut stream, "batch_ack")?;
    if !reply.ok {
        return Err(if reply.error.is_empty() {
            "对方拒收".to_owned()
        } else {
            reply.error
        });
    }

    let mut done_total = 0u64;
    for (index, entry) in sendable.iter().enumerate() {
        if let Ok(mut slot) = transfer.lock() {
            if let Some(state) = slot.as_mut() {
                state.current_file = entry.rel_path.clone();
                state.files_done = index;
            }
        }
        let frame = Frame {
            app: APP_TAG.to_owned(),
            proto: PROTO_VERSION,
            kind: "file".to_owned(),
            from: self_id.to_owned(),
            from_name: self_name.to_owned(),
            text: String::new(),
            ok: false,
            error: String::new(),
            name: entry.rel_path.clone(),
            size: entry.size,
            files: Vec::new(),
            index,
            rel_path: entry.rel_path.clone(),
            source: String::new(),
            pin_required: false,
        bound_to_you: false,
            pin: String::new(),
        };
        let bytes = serde_json::to_vec(&frame).map_err(|error| format!("序列化失败: {error}"))?;
        write_frame(&mut stream, &bytes)?;

        let ack_payload = read_frame(&mut stream)?;
        let ack = serde_json::from_slice::<Frame>(&ack_payload)
            .map_err(|error| format!("回执解析失败: {error}"))?;
        if ack.kind != "file_ack" || !ack.ok {
            return Err(if ack.error.is_empty() {
                "对方拒收文件".to_owned()
            } else {
                ack.error
            });
        }

        let mut file = std::fs::File::open(&entry.abs_path)
            .map_err(|error| format!("打开文件失败: {error}"))?;
        send_file_stream(&mut stream, &mut file, transfer, &mut done_total)?;

        let done_payload = read_frame(&mut stream)?;
        let done_frame = serde_json::from_slice::<Frame>(&done_payload)
            .map_err(|error| format!("回执解析失败: {error}"))?;
        if done_frame.kind != "file_done" || !done_frame.ok {
            return Err(if done_frame.error.is_empty() {
                "对方未确认完成".to_owned()
            } else {
                done_frame.error
            });
        }
    }

    if let Ok(mut slot) = transfer.lock() {
        if let Some(state) = slot.as_mut() {
            state.files_done = sendable.len();
            state.current_file = String::new();
        }
    }
    finish_transfer(transfer, done_total);
    if let Some(device_name) = take_screenshot_share_pending() {
        crate::windows_notification::notify_screenshot_share_success(&device_name);
    }
    if !skipped.is_empty() {
        emit_event(serde_json::json!({ "kind": "skipped", "files": skipped }));
    }
    Ok(())
}

pub fn clear_inbox() {
    if let Ok(guard) = session().lock() {
        if let Some(current) = guard.as_ref() {
            if let Ok(mut list) = current.inbox.lock() {
                list.clear();
            }
        }
    }
    persist_history();
}

// ---- 剪贴板同步（仅绑定设备） ----





pub fn set_bound_device(device_id: Option<String>) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let normalized = device_id
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if let Ok(mut slot) = current.bound_device_id.lock() {
        *slot = normalized.clone();
    }
    // 先写回内存（快照读内存），再落盘，避免设置要重启工具才生效。
    let snapshot = {
        let mut slot = current.settings.lock().map_err(|_| "设置不可用")?;
        slot.bound_device_id = normalized;
        slot.clone()
    };
    save_settings(&current.data_dir, &snapshot)
}

pub fn set_clipboard_sync(enabled: bool) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    current.clipboard_sync.store(enabled, Ordering::Release);
    let snapshot = {
        let mut slot = current.settings.lock().map_err(|_| "设置不可用")?;
        slot.clipboard_sync = enabled;
        slot.clone()
    };
    save_settings(&current.data_dir, &snapshot)
}

/// 设置本机 PIN（空字符串表示不启用接收确认）。
pub fn set_pin(pin: String) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let normalized = pin.trim().to_owned();
    let snapshot = {
        let mut slot = current.settings.lock().map_err(|_| "设置不可用")?;
        slot.pin = normalized;
        slot.clone()
    };
    save_settings(&current.data_dir, &snapshot)
}

/// 设置截图快捷互传方式：`off` / `auto` / `ask`。
pub fn set_screenshot_share_mode(mode: String) -> Result<(), String> {
    let normalized = mode.trim().to_lowercase();
    if !matches!(normalized.as_str(), "off" | "auto" | "ask") {
        return Err("未知的截图互传方式".to_owned());
    }
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let snapshot = {
        let mut slot = current.settings.lock().map_err(|_| "设置不可用")?;
        slot.screenshot_share_mode = normalized;
        slot.clone()
    };
    save_settings(&current.data_dir, &snapshot)
}

/// 截图联动发送的待定失败提示（设备名）；发送线程失败时用它发系统通知。
static SCREENSHOT_SHARE_HINT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// 贴图菜单用：当前是否满足「发送到绑定设备」的条件（运行中 + 已绑定 + 在线）。
pub fn screenshot_send_available() -> bool {
    let Ok(guard) = session().lock() else {
        return false;
    };
    let Some(current) = guard.as_ref() else {
        return false;
    };
    let bound = current.bound_device_id.lock().ok().and_then(|slot| slot.clone());
    let Some(bound) = bound else {
        return false;
    };
    current
        .devices
        .lock()
        .map(|table| table.contains_key(&bound))
        .unwrap_or(false)
}

fn mark_screenshot_share_pending(device_name: &str) {
    if let Ok(mut slot) = SCREENSHOT_SHARE_HINT.lock() {
        *slot = Some(device_name.to_owned());
    }
}

fn take_screenshot_share_pending() -> Option<String> {
    SCREENSHOT_SHARE_HINT.lock().ok().and_then(|mut slot| slot.take())
}

/// 截图保存成功后调用：按设置自动发送，或用系统通知询问是否发送。
pub fn on_screenshot_saved(path: &str) {
    let (mode, device_id, device_name) = {
        let Ok(guard) = session().lock() else {
            return;
        };
        let Some(current) = guard.as_ref() else {
            return;
        };
        let mode = current
            .settings
            .lock()
            .map(|value| value.screenshot_share_mode.clone())
            .unwrap_or_default();
        let mode = if mode.is_empty() { "off".to_owned() } else { mode };
        if mode == "off" {
            return;
        }
        let Some(device_id) = current.bound_device_id.lock().ok().and_then(|slot| slot.clone())
        else {
            crate::windows_notification::notify_screenshot_share_failed(
                "绑定设备",
                "尚未绑定设备，截图未发送",
            );
            return;
        };
        let device_name = current
            .devices
            .lock()
            .ok()
            .and_then(|table| table.get(&device_id).map(|device| device.name.clone()));
        let Some(device_name) = device_name else {
            crate::windows_notification::notify_screenshot_share_failed(
                "绑定设备",
                "绑定设备不在线，截图未发送",
            );
            return;
        };
        (mode, device_id, device_name)
    };
    if mode == "auto" {
        mark_screenshot_share_pending(&device_name);
        if let Err(error) = send_files(&device_id, &[path.to_owned()]) {
            let _ = take_screenshot_share_pending();
            crate::windows_notification::notify_screenshot_share_failed(&device_name, &error);
        }
    } else {
        crate::screenshot_share_tip::show(&device_name, path);
    }
}

/// 用当前绑定的在线设备发送一个文件（供贴图菜单复用）。
pub fn send_file_to_bound_device(path: &str) -> Result<(), String> {
    let device_id = bound_device_id()?;
    send_files(&device_id, &[path.to_owned()])
}

/// 截图通知点击后用绑定设备发送，并登记失败提示。
pub fn send_screenshot_file_to_bound_device(path: &str) -> Result<(), String> {
    let device_id = bound_device_id()?;
    let device_name = {
        let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
        let current = guard.as_ref().ok_or("局域网互传未开启")?;
        current
            .devices
            .lock()
            .ok()
            .and_then(|table| table.get(&device_id).map(|device| device.name.clone()))
            .unwrap_or_else(|| "绑定设备".to_owned())
    };
    mark_screenshot_share_pending(&device_name);
    let result = send_files(&device_id, &[path.to_owned()]);
    if result.is_err() {
        let _ = take_screenshot_share_pending();
    }
    result
}

fn bound_device_id() -> Result<String, String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    current
        .bound_device_id
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .ok_or_else(|| "尚未绑定设备".to_owned())
}

/// 给在线设备设置备注（空字符串表示清除备注）。
pub fn set_device_note(device_id: String, note: String) -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let key = device_id.trim().to_owned();
    if key.is_empty() {
        return Err("设备 id 为空".to_owned());
    }
    let trimmed = note.trim();
    let snapshot = {
        let mut slot = current.settings.lock().map_err(|_| "设置不可用")?;
        if trimmed.is_empty() {
            slot.notes.remove(&key);
        } else {
            slot.notes.insert(key, trimmed.to_owned());
        }
        slot.clone()
    };
    save_settings(&current.data_dir, &snapshot)
}

/// 用资源管理器定位最近收到的文件。
pub fn open_latest_received() -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let latest = current
        .received
        .lock()
        .ok()
        .and_then(|list| list.iter().max_by_key(|file| file.received_at_ms).cloned());
    let Some(file) = latest else {
        return Err("还没有收到的文件".to_owned());
    };
    if !std::path::Path::new(&file.path).exists() {
        return Err("最近接收的文件已被移动或删除".to_owned());
    }
    #[cfg(windows)]
    {
        open_folder_and_select(&file.path)?;
    }
    #[cfg(not(windows))]
    {
        let _ = file;
    }
    Ok(())
}

/// 用资源管理器打开文件所在目录并选中该文件（explorer /select 的参数在进程调用下不稳定）。
#[cfg(windows)]
fn open_folder_and_select(path: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows_sys::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows_sys::Win32::UI::Shell::{ILFree, SHOpenFolderAndSelectItems, SHParseDisplayName};

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        let mut attributes = 0u32;
        let parsed = SHParseDisplayName(wide.as_ptr(), std::ptr::null_mut(), &mut pidl, 0, &mut attributes);
        if parsed < 0 || pidl.is_null() {
            CoUninitialize();
            return Err(format!("定位文件失败: 0x{:08X}", parsed as u32));
        }
        let opened = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
        ILFree(pidl);
        CoUninitialize();
        if opened < 0 {
            return Err(format!("打开文件位置失败: 0x{:08X}", opened as u32));
        }
    }
    Ok(())
}

/// 在资源管理器里定位接收目录中的指定文件；文件不存在时返回错误。
pub fn open_received_file(path: &str) -> Result<(), String> {
    if !std::path::Path::new(path).exists() {
        return Err("文件已被移动或删除".to_owned());
    }
    #[cfg(windows)]
    {
        open_folder_and_select(path)?;
    }
    Ok(())
}

/// 用资源管理器打开接收目录。
pub fn open_received_dir() -> Result<(), String> {
    let guard = session().lock().map_err(|_| "局域网互传状态不可用")?;
    let current = guard.as_ref().ok_or("局域网互传未开启")?;
    let dir = current.received_dir.clone();
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|error| format!("打开目录失败: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
    }
    Ok(())
}

fn clipboard_loop(
    devices: Arc<Mutex<BTreeMap<String, LanDevice>>>,
    bound: Arc<Mutex<Option<String>>>,
    sync: Arc<AtomicBool>,
    skip: Arc<Mutex<Option<String>>>,
    stop: Arc<AtomicBool>,
    self_id: String,
    self_name: String,
) {
    let mut last_text = String::new();
    while !stop.load(Ordering::Acquire) {
        thread::sleep(Duration::from_millis(700));
        if !sync.load(Ordering::Acquire) {
            continue;
        }
        let Some(text) = read_clipboard_text() else {
            continue;
        };
        if text.trim().is_empty() || text.len() > MAX_TEXT_BYTES {
            continue;
        }
        if let Ok(mut slot) = skip.lock() {
            if slot.as_deref() == Some(text.as_str()) {
                *slot = None;
                last_text = text;
                continue;
            }
        }
        if text == last_text {
            continue;
        }
        last_text = text.clone();

        let bound_id = bound.lock().ok().and_then(|slot| slot.clone());
        let Some(bound_id) = bound_id else {
            continue;
        };
        let device = devices
            .lock()
            .ok()
            .and_then(|table| table.get(&bound_id).cloned());
        let Some(device) = device else {
            continue;
        };
        let _ = send_text_to_device(&device.ip, &self_id, &self_name, &text, "clipboard");
    }
}

/// 直接向指定 IP 发一段文本（剪贴板同步用，不经过设备表查找）。
fn send_text_to_device(
    ip: &str,
    self_id: &str,
    self_name: &str,
    text: &str,
    source: &str,
) -> Result<(), String> {
    let address = SocketAddr::from((
        ip.parse::<Ipv4Addr>().map_err(|_| "设备地址无效")?,
        TRANSFER_PORT,
    ));
    let mut stream = connect_with_local_source(address)?;
    let _ = stream.set_read_timeout(Some(TRANSPORT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(TRANSPORT_TIMEOUT));
    let frame = Frame {
        app: APP_TAG.to_owned(),
        proto: PROTO_VERSION,
        kind: "text".to_owned(),
        from: self_id.to_owned(),
        from_name: self_name.to_owned(),
        text: text.to_owned(),
        ok: false,
        error: String::new(),
        name: String::new(),
        size: 0,
        files: Vec::new(),
        index: 0,
        rel_path: String::new(),
        source: source.to_owned(),
        pin_required: false,
        bound_to_you: false,
        pin: String::new(),
    };
    let bytes = serde_json::to_vec(&frame).map_err(|error| format!("序列化失败: {error}"))?;
    write_frame(&mut stream, &bytes)?;
    let ack_payload = read_frame(&mut stream)?;
    let ack = serde_json::from_slice::<Frame>(&ack_payload)
        .map_err(|error| format!("回执解析失败: {error}"))?;
    if !ack.ok {
        return Err(ack.error);
    }
    Ok(())
}

#[cfg(windows)]
fn read_clipboard_text() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return None;
        }
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return None;
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            CloseClipboard();
            return None;
        }
        let pointer = GlobalLock(handle);
        if pointer.is_null() {
            CloseClipboard();
            return None;
        }
        let mut length = 0usize;
        let wide = pointer as *const u16;
        while *wide.add(length) != 0 {
            length += 1;
        }
        let text = String::from_utf16_lossy(std::slice::from_raw_parts(wide, length));
        GlobalUnlock(handle);
        CloseClipboard();
        Some(text)
    }
}

#[cfg(not(windows))]
fn read_clipboard_text() -> Option<String> {
    None
}

#[cfg(windows)]
fn write_clipboard_text(text: &str) {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    const CF_UNICODETEXT: u32 = 13;
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return;
        }
        EmptyClipboard();
        let bytes = wide.len() * std::mem::size_of::<u16>();
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes);
        if !handle.is_null() {
            let pointer = GlobalLock(handle);
            if !pointer.is_null() {
                std::ptr::copy_nonoverlapping(wide.as_ptr() as *const u8, pointer as *mut u8, bytes);
                GlobalUnlock(handle);
                SetClipboardData(CF_UNICODETEXT, handle);
            }
        }
        CloseClipboard();
    }
}

#[cfg(not(windows))]
fn write_clipboard_text(_text: &str) {}

pub fn stop() {
    let Ok(mut guard) = session().lock() else {
        return;
    };
    let Some(mut current) = guard.take() else {
        return;
    };
    current.stop.store(true, Ordering::Release);
    // 立即释放会话锁并异步回收线程：接收中的线程可能要等到 socket 超时才退出，
    // 在锁内 join 会让 snapshot 等命令全部阻塞、界面无响应。
    drop(guard);
    let devices = Arc::clone(&current.devices);
    let threads = [
        current.thread.take(),
        current.transfer_thread.take(),
        current.clipboard_thread.take(),
    ];
    std::thread::spawn(move || {
        for handle in threads.into_iter().flatten() {
            let _ = handle.join();
        }
        if let Ok(mut table) = devices.lock() {
            table.clear();
        }
    });
}

pub fn snapshot() -> LanShareSnapshot {
    let Ok(guard) = session().lock() else {
        return LanShareSnapshot::default();
    };
    let Some(current) = guard.as_ref() else {
        return LanShareSnapshot::default();
    };
    let mut devices: Vec<LanDevice> = current
        .devices
        .lock()
        .map(|table| table.values().cloned().collect())
        .unwrap_or_default();
    let notes = current
        .settings
        .lock()
        .map(|value| value.notes.clone())
        .unwrap_or_default();
    for device in &mut devices {
        if let Some(note) = notes.get(&device.id) {
            device.note = note.clone();
        }
    }
    let error = current.error.lock().ok().and_then(|slot| slot.clone());
    let inbox = current
        .inbox
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    let transfer = current.transfer.lock().ok().and_then(|slot| slot.clone());
    let received = current
        .received
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    let sent = current.sent.lock().map(|list| list.clone()).unwrap_or_default();
    let mut local_ips: Vec<String> = current
        .send_sockets
        .lock()
        .map(|sockets| {
            sockets
                .iter()
                .filter_map(|socket| match socket.local_addr().ok()?.ip() {
                    IpAddr::V4(ip) => Some(ip.to_string()),
                    IpAddr::V6(_) => None,
                })
                .collect()
        })
        .unwrap_or_default();
    if local_ips.is_empty() {
        local_ips.push("127.0.0.1".to_owned());
    }
    let bound_device_id = current.bound_device_id.lock().ok().and_then(|slot| slot.clone());
    LanShareSnapshot {
        running: true,
        self_id: current.self_id.clone(),
        self_name: current.self_name.clone(),
        local_ips,
        devices,
        inbox,
        transfer,
        received,
        sent,
        bound_device_id,
        clipboard_sync: current.clipboard_sync.load(Ordering::Acquire),
        pin: current
            .settings
            .lock()
            .map(|value| value.pin.clone())
            .unwrap_or_default(),
        received_dir: current.received_dir.to_string_lossy().to_string(),
        pending_pin: current
            .pending_pin
            .0
            .lock()
            .ok()
            .and_then(|slot| {
                slot.as_ref().map(|pending| PendingPinView {
                    device_id: pending.device_id.clone(),
                    device_name: pending.device_name.clone(),
                })
            }),
        last_pin_result: current
            .last_pin_result
            .lock()
            .ok()
            .and_then(|slot| slot.clone()),
        screenshot_share_mode: current
            .settings
            .lock()
            .map(|value| {
                if value.screenshot_share_mode.is_empty() {
                    "off".to_owned()
                } else {
                    value.screenshot_share_mode.clone()
                }
            })
            .unwrap_or_else(|_| "off".to_owned()),
        error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_roundtrip_over_tcp() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _peer) = listener.accept().unwrap();
            let payload = read_frame(&mut stream).unwrap();
            write_frame(&mut stream, b"ack").unwrap();
            payload
        });
        let mut client = TcpStream::connect(address).unwrap();
        write_frame(&mut client, b"hello-frame").unwrap();
        let ack = read_frame(&mut client).unwrap();
        assert_eq!(ack, b"ack");
        assert_eq!(server.join().unwrap(), b"hello-frame");
    }

    #[test]
    fn device_id_is_hex_and_stable_length() {
        let id = generate_device_id();
        assert_eq!(id.len(), 32);
        assert!(id.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn datagram_ignores_self_and_foreign_packets() {
        let devices = Arc::new(Mutex::new(BTreeMap::new()));
        let packet = Packet {
            app: APP_TAG.to_owned(),
            proto: PROTO_VERSION,
            id: "peer".to_owned(),
            name: "Pixel".to_owned(),
            os: "android".to_owned(),
            port: DISCOVERY_PORT,
            kind: "announce".to_owned(),
        };
        let bytes = serde_json::to_vec(&packet).unwrap();
        let source = "192.168.1.7:53320".parse().unwrap();
        handle_datagram(&bytes, source, "me", &devices);
        assert_eq!(devices.lock().unwrap().len(), 1);

        // 自己的报文不进入设备表。
        let self_packet = Packet {
            id: "me".to_owned(),
            ..packet.clone()
        };
        let self_bytes = serde_json::to_vec(&self_packet).unwrap();
        handle_datagram(&self_bytes, source, "me", &devices);
        assert_eq!(devices.lock().unwrap().len(), 1);

        // 非本协议的报文忽略。
        let foreign = serde_json::to_vec(&serde_json::json!({"hello": "world"})).unwrap();
        handle_datagram(&foreign, source, "me", &devices);
        assert_eq!(devices.lock().unwrap().len(), 1);
    }

    #[test]
    fn bye_removes_device_immediately() {
        let devices = Arc::new(Mutex::new(BTreeMap::new()));
        let announce = Packet {
            app: APP_TAG.to_owned(),
            proto: PROTO_VERSION,
            id: "peer".to_owned(),
            name: "Pixel".to_owned(),
            os: "android".to_owned(),
            port: DISCOVERY_PORT,
            kind: "announce".to_owned(),
        };
        let source = "192.168.1.7:53320".parse().unwrap();
        let bytes = serde_json::to_vec(&announce).unwrap();
        handle_datagram(&bytes, source, "me", &devices);
        assert_eq!(devices.lock().unwrap().len(), 1);

        let bye = Packet {
            kind: "bye".to_owned(),
            ..announce
        };
        let bye_bytes = serde_json::to_vec(&bye).unwrap();
        handle_datagram(&bye_bytes, source, "me", &devices);
        assert!(devices.lock().unwrap().is_empty());
    }
}
