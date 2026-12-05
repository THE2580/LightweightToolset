# 活跃风险与约束

- **不要按进程名杀 `lightweight-toolset.exe`（2026-12-02 教训）**：正式版与开发版 exe 同名，`Get-Process` / 任务管理器无法靠进程名区分。开发版 identifier 为 `com.the.lightweight-toolset.dev`、窗口类名 `com.the.lightweight-toolset.dev-*`、路径在 `%TEMP%\lwt-dev`；正式版是 `com.the.lightweight-toolset-*`（无 `.dev`）、路径在安装目录（如 `D:\轻量化工具集\`）。我曾把用户正在用的安装版进程（窗口类名 `com.the.lightweight-toolset-siw`）当成开发版旧实例杀掉。以后：① 杀进程前必须核对窗口类名或可执行路径；② 用户正在运行的安装版一律不动；③ 重启开发环境只用 `%TEMP%\lwt-dev\stop_dev.ps1` 按路径结束，不按进程名批量 kill。

- **帧协议升级后两端必须整体替换（2026-12-01）**：LAN 传输帧从「4 字节长度 + JSON」升级为「4 字节长度 + 1 字节类型 + 载荷」。安卓端 `handleIncoming`/`writeAck`/`writeFileAck`/`sendText` 曾残留旧格式（没有类型字节），表现为电脑端发文件报 `读取失败: failed to fill whole buffer`、电脑→手机剪贴板同步失效。改帧格式时务必全局搜索 `in.readInt()` / `out.writeInt(payload.length)`，统一走 `readJsonFrame` / `writeJsonFrame`。

- **安卓端主题必须用 NoActionBar（2026-12-01 修复）**：`Theme.Material.Light` 自带 ActionBar 并占据屏幕顶部约 336px，会把布局最上面的标题与状态行完全盖住（用户报「设备上方一行字看不见」）。固定口径：`android/app/src/main/AndroidManifest.xml` 用 `@android:style/Theme.Material.Light.NoActionBar`，并在 `MainActivity.buildUi()` 里给根 `ScrollView` 调 `setFitsSystemWindows(true)` 留出状态栏高度；不要改回带 ActionBar 的主题。

- **USB 网络共享 / 网卡变化必须动态重新枚举（2026-12-02 已验证）**：Windows 端发现线程启动时只按当时本地 IPv4 建发送 socket / join 组播，USB 共享后新网卡（vivo 实测 `10.17.133.x`，不是 192.168.42.x）不在列表里 → 必须重启工具才扫得到。修法：`discovery_loop` 每轮 `local_ipv4_addresses()` 对比，变化就重建 `send_sockets` 并对新地址 `join_multicast_v4`。手机端配合：收到 announce 向来源单播回应、心跳对已知设备单播，覆盖 USB/热点下组播到不了对端网卡的情况。

- **全屏独占游戏截图后最小化，外部无法可靠拉回前台（2026-12-05 实测）**：原神全屏模式下截图（覆盖层抢焦点），退出后游戏停在任务栏；`ShowWindow(SW_RESTORE)`、`SetForegroundWindow`、`SwitchToThisWindow`、`AttachThreadInput` 加延迟重试全部无效——游戏自身拒绝被外部激活。唯一根治是覆盖层不抢焦点（`WS_EX_NOACTIVATE`），但会失去键盘操作（Esc/Ctrl+S/标注快捷键），用户决定不处理。结论：不要在这条路上继续加 API 尝试。

- **Win32 `COLORREF` 是 0x00BBGGRR（BGR 顺序），不是 RGB（2026-12-04 踩过）**：截图询问浮窗里按 `#5B8EF7` 写成 `COLORREF(0x005B8EF7)`，渲染出来是橙色；正确写法 `0x00F78E5B`。任何 `CreateSolidBrush/CreatePen/SetTextColor` 的颜色都要按 BGR 拼。

- **Windows 通知点击/按钮回调收不到（2026-12-04 实测）**：`notify-rust` 的 `wait_for_action` 在点击通知主体或按钮时只返回 `__closed`（Dismissed），也没有唤起应用——原因是应用未注册 COM 激活器（`INotificationActivationCallback`），Windows 不把 toast 激活路由给进程。结论：需要“点击即执行”的场景不要依赖系统通知，改用应用内**无焦点浮窗**（`WS_EX_NOACTIVATE | WS_EX_LAYERED` + `SetLayeredWindowAttributes` 淡入淡出，点击卡片直接执行）。

- **异步发送失败在调用点拿不到（2026-12-04 修复）**：`send_files` 同步返回 Ok（发送线程异步），截图联动的失败提示要在发送线程的失败路径（`set_transfer_error`）里做；用一个全局「待提示设备」标记，成功结束（`finish_transfer` 后）发成功通知、失败时发失败通知，避免同步返回误判。

- **vivo 通知图标显示成默认机器人：根因是系统图标主题服务，不是应用代码（2026-12-03 排查结论）**：通知左侧大图一直是紫格栅机器人，`dumpsys notification` 显示我们已正确设置 `smallIcon`（应用资源）与 `largeIcon`（位图），`aapt2 dump badging` 也确认 manifest 图标指向 PNG；最终发现是 vivo 的图标主题服务（`com.vivo.simpleiconthemeres`）缓存了应用图标占位，**重启手机后恢复正常**。经验：① 应用图标优先用 PNG 位图，不要只给 `mipmap-anydpi-v26` 自适应 XML（部分系统通知渲染会失败回退默认）；② 排查通知图标先 `dumpsys notification` 看实际 `icon`/`largeIcon`，再怀疑系统主题服务，不要盲目改布局。

- **不要用自定义通知布局去“修”图标问题（2026-12-03 踩过）**：为解决机器人图标改成 `DecoratedCustomViewStyle` + RemoteViews 后，系统通知头部仍显示应用名，导致标题重复；且自绘图标会与系统大图重复。结论：系统默认通知外观最稳，图标问题从应用图标资源与系统缓存侧解决；自定义布局只在确有必要时用，并注意去掉标题行。

- **Android 按钮阴影被父布局裁掉（2026-12-03 修复）**：按钮设了 `elevation`，但所在横向 `LinearLayout` 高度刚好等于按钮高度，阴影向下溢出被默认裁剪，表现为按钮下沿像被削平。加 padding 不能解决（阴影仍在父边界外），正确做法是对按钮行与父容器设 `setClipChildren(false)` + `setClipToPadding(false)`（只设行不够，父容器也会裁）。

- **停用工具时在会话锁内 join 线程会让界面无响应（2026-12-03 修复）**：`lan_share::stop()` 持锁 join 接收线程，接收中要等 socket 超时，期间 snapshot/命令全部阻塞、窗口卡死；改为立即释放锁 + 后台异步 join。同类问题：任何 stop/关闭路径都不要在共享锁内做阻塞等待。

- **发送文件夹是「拒绝访问」错误的来源（2026-12-03 用户决定整体去除）**：选择文件夹发送时递归读取目录，遇到被占用/无权限文件会整批失败（os error 5）；现已整体移除发送文件夹（前端入口、后端目录展开、接收「文件夹」分类目录、历史文件夹记录），只允许发送文件。

- **vivo/OriginOS 后台冻结：前台服务也拦不住（2026-12-03 真机验证）**：App 退后台约 3 分钟后心跳线程完全停跑（日志 `announce ok` 断流），切回前台瞬间恢复——系统 freezer 冻结了整个进程，`startForeground` + `WifiLock` + `MulticastLock` 都不够。真机放行只需两步：① App 内「忽略电池优化」允许（`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）；② 系统设置 → 电池 → 后台耗电管理 → 本应用「允许后台高耗电」。设备上的「自启动」「i管家后台运行」列表可能没有本应用条目，不影响。放行后后台/锁屏可长时间保持发现与传输。

- **Android AlertDialog 自定义标题不能与其他父容器共用 view（2026-12-03 踩过）**：`setCustomTitle(view)` 的 view 不能已经 addView 到别的容器，否则弹窗显示时抛 "The specified child already has a parent" 崩溃；正确做法是只把列表/输入框作为 `setView`，标题 view 独立创建。

- **待发送列表删除不要用旧下标（2026-12-03 闪退修复）**：列表项回调捕获的 index 在列表变化后会越界（`ArrayList.remove(index)` 抛 IndexOutOfBounds 直接闪退）；改为按 Uri 对象定位索引 + 长度保护，并在列表为空时关闭弹窗。

- **Tauri 弹窗高度：内联 style 会被 CSS `!important` 压过（2026-12-02 踩过）**：给弹窗设置 `style={{ height: N }}` 时，如果 CSS 里存在 `.x-dialog { height: M !important }`，内联值无效、始终是 M；改内联前先 `grep "!important"`。固定高度弹窗（历史/设置/待发送）最终用内联 `height`，不再在 CSS 里写 `!important`。

- **快速传输的提示不要靠 1 秒轮询（2026-12-02 已改）**：小文件可能在两次轮询之间完成，进度条/完成提示/PIN 成功都会漏。已改为后端 `app.emit("lan-share-event", payload)` + 前端 `listen`，轮询只用于列表/进度数值。

- **开发版前端「改了没变化」先排查加载缓存（2026-12-02 踩过）**：Vite 源码已更新（`curl http://localhost:1420/src/App.tsx` 可验证），但 WebView2 页面仍渲染旧代码；处理：重启开发版，必要时删 `%LOCALAPPDATA%\com.the.lightweight-toolset.dev` 后重启。加临时测试文案（如副标题写 TEST）可快速判断页面是否新代码。

- **Python 批量改 TSX 的风险（2026-12-02 误删组件）**：用 `find` 锚点做整段替换时，锚点若在多处出现会误伤（曾把 `ToolPage`/`LanShareToolPage` 整段删掉，只能回滚重做）。规则：每次替换都断言、打印命中片段；大段重写前先提交或备份；优先 `edit` 工具精确替换。

- **局域网互传的三个网络坑（2026-11-30，均已修复并真机验证，改 `lan_share` 前务必先读）**：
  1. **Clash/TUN 劫持局域网 TCP 出站**：开代理时到手机 IP 的 TCP 连接会被虚拟网卡接管并立刻关闭（不绑定源地址时）；此时 ping 与 UDP 组播都正常，最容易误判成防火墙问题。修法：`connect_with_local_source` 逐本地 IPv4 绑定源地址再 connect，私网地址优先。
  2. **Windows 非阻塞 listener 的连接继承非阻塞**：`TcpListener::set_nonblocking(true)` 后 accept 出的 `TcpStream` 仍是非阻塞，`read_exact` 立刻返回 `WSAEWOULDBLOCK(10035)`，被当成错误关闭连接 → 对端手机报 `java.io.EOFException`。修法：accept 后 `stream.set_nonblocking(false)` 再设 `read_timeout`/`write_timeout`。
  3. **组播发现必须逐本地 IPv4 join + 逐接口绑定源地址发送**：只按默认接口会出现「手机收得到、电脑收不到」（本机虚拟网卡多时必现）。

- **热点（手机作为 AP）下组播不回传，必须加广播兜底（2026-12-01 已验证）**：Android SoftAP 通常不把组播回传给 AP 接口，导致手机开热点时手机端扫不到电脑。修法：两端 announce 在组播之外额外发 `255.255.255.255:53320` 受限广播（接收端绑定 `0.0.0.0:53320` 即可收到），热点下双向发现正常。同一 AP 内网实测：QUT-POL 下电脑→手机仅约 2.1 MB/s（ping 平均 96ms），手机热点直连可达电脑→手机 22.5 MB/s、手机→电脑 35.5 MB/s——慢是 AP 客户端间转发/限速，不是软件问题。

- **「符号键快捷键被当成呼出主窗口」已定位并修复（2026-11-21，提交 `f81a99e`，未推送；开发版实测通过、用户已确认）**：把剪贴板快捷键设成 `Ctrl+Win+/` 后按下去会弹出主窗口。根因是同一物理按键在两侧的名字不统一：
  - 存储值来自前端 `KeyboardEvent.key`（符号原样保留 → `CTRL+SUPER+/`），`Shortcut::from_str` 能解析（`/` → `Code::Slash`），所以键**注册成功、回调也会来**；
  - 回调文本来自 `Shortcut::to_string()`（`global-hotkey` 的 `into_string`，顺序 shift/control/alt/super + `Code` 的 Display），符号键输出 DOM code 名 → `control+super+Slash`，`normalize_hotkey` 后是 `CTRL+SUPER+SLASH`，与存储值 `CTRL+SUPER+/` 对不上；
  - 匹配失败 → `handled` 保持 false → 旧兜底分支 `else { show_main_window(app) }` 直接呼出主窗口。
  - 修复（共享入口）：`tools.rs` 新增 `canonical_hotkey` / `canonical_key_token`，`tool_for_shortcut` / `app_hotkey_for_shortcut` / `ensure_hotkey_available` 全部按规范化标识比较（符号 ↔ DOM code 名、`ESC/ESCAPE`、`UP/ARROWUP`、`PGUP/PAGEUP` 等），存储值与显示文案不变；`lib.rs` 兜底改为只在真正匹配到 `main_window` 时唤出主窗口，其余记 `hotkey.unmatched` 且不再弹窗。
  - 影响面比报告的大：所有符号/别名键快捷键（`/ . , ; ' [ ] = - \``）此前都匹配不上；`Ctrl+Alt+.` 当主窗口快捷键时也是靠兜底「碰巧」生效，现在走显式匹配。
  - 验证：`tools.rs` 两条新单测（含 `Shortcut::to_string()` 输出 `control+super+Slash` 的根因复现）；开发版注入 `Ctrl+Win+/` → `Clipboard` 弹窗出现、Esc 关闭；把主窗口快捷键设为 `CTRL+ALT+.`、关闭主窗口（隐藏到托盘）后按 `Ctrl+Alt+.` → 主窗口重新可见。

- ~~静默启动后主窗口「唤不出 / 整个软件像死的」~~ **已结案（`v0.7.2` 发布，`abe5441`）**：用户装完 `v0.7.1` 后第一次开机即复现——进程 `Responding=False`、所有窗口 `WM_NULL` 探测 HUNG、托盘菜单弹不出。抓主线程栈定位到**主线程嵌套建窗死锁**：
  - 栈底 `window_service::open_clipboard_popup` → `WebviewWindowBuilder::build` → tauri 的 `send_user_message` 在主线程**就地执行** `handle_user_message` → 窗口消息派发期间把排队的 `shortcut_tip::build_window` 也执行了 → 内层建窗再去拿同一把窗口锁 → `std::sync::Mutex::lock_contended` 永久阻塞。
  - 复现条件：剪贴板弹窗与快捷键提示浮窗**同时首次创建**（首次安装后第一次用剪贴板快捷键最易撞上）。
  - 修复：`window_service::begin_window_build()` / `window_build_busy()` 占位，后到建窗让路（浮窗退避重试 5 次、弹窗交给独立线程排队），覆盖剪贴板弹窗、计时器自由/时钟窗口、提示浮窗；让路写 `logs/window.log`（`window_build.busy defer=...`）。开发版复现时日志确证让路两次、两窗正常出现、进程持续响应。
  - 取证方法沉淀：`SendMessageTimeout(WM_NULL)` 探活 + `StackWalk64`/dbghelp 栈回溯（本机无 procdump/cdb，用 PowerShell 内嵌 C# 实现）。

- **工作树常态**：`M src-tauri/src/window_pinner.rs`（仅换行差异）与 `?? .codex/`（Codex 遗留本地配置，DSH 不读取）长期存在；除非用户授权，不处理、不回滚、不提交。（`window_service.rs` 已随 0.7.2 提交，不再是现场。）
- **窗口置顶边界**：管理员目标受 UIPI 限制可能返回 Win32 5；监护不覆盖开发终端关闭、系统同时杀死监护进程、关机等场景。
- **测试串行**：`input_monitor` 等测试共享全局按键状态，并行 `cargo test --lib` 会偶发失败；统一 `--test-threads=1`，并把 `TEMP`/`TMP` 指向 `src-tauri/target/test-tmp`（否则 `window_pinner` 三条测试因沙箱写 `%TEMP%` 失败）。
- **格式化**：全仓 `cargo fmt --check` 与严格 clippy 有既有告警，不作为准入条件；不要对仓库 Rust 文件跑 `rustfmt`。
- **OCR 模型目录**：运行时只认 exe 同级 `ocr/ppocr_v6_small`；release 无仓库兜底（否则安装测试假通过）。模型缺失时贴图菜单会提示「找不到 OCR 模型」，不影响其他功能。
- **系统级拖拽缩略图未解**：`778e0a4`（走 `IDragSourceHelper`）曾导致拖放崩溃并带崩接收方，根因未查；当前用自绘 ghost + 缩略图，四目标实测稳定，**不要贸然改回 helper 路径**。

# 已知限制（已接受）

- 分词提取：序号 `1.` `2.` 会带句点成词、`×N` 只剩 `N`、单字虚词保留；用户已确认接受。
- `Ctrl+Alt+Del`、`Win+L` 等内核/安全层热键无法捕获或拦截。
- 浮窗只出现在主显示器；UAC 安全桌面与 System 完整性进程的按键不可见。
- 双版本并存时全局快捷键系统级独占，后启动一方可能注册失败（预期行为，不处理）。
- 截图：多屏不作为验收/优化目标（代码按虚拟桌面并集实现）；马赛克/模糊是矩形区域，不是 PixPin 的笔刷涂抹。
- 贴图文本选择：复杂版面/极小字号仍可能识别出错；每次识别重新加载模型（约 0.1–0.3s，含在「正在检测文本」里）。

# 环境坑（本机）

- **迁移后的 release 构建缓存会带旧绝对路径**：项目从 `E:\codex_agent_project\LightweightToolset` 迁移过来后，`src-tauri/target/release` 里的 build-script `output` 仍记录旧路径；`npm run tauri build` 会因为 `failed to read ...\codex_agent_project\...\out\permissions\...` 失败（cargo 复用了“新鲜”的构建脚本输出）。修法：删除 `target/release/build/{tauri-,tauri-plugin-,lightweight-toolset-}*` 与对应的 `.fingerprint` 目录后重建（只清构建缓存，不动 release 产物/安装包，不要用 `cargo clean`）。

- **npm 路径**：Git Bash 的 PATH 里没有 `npm`；用 `E:\devtools\node\v24.12.0\npm.cmd` 或 PowerShell 执行。
- **`npm run tauri dev` 不可用**：`requireAdministrator` 清单在 cargo 拉起 debug exe 时报 `os error 740`；按 `AGENTS.md` 的「启动开发版」流程走。
- **测试临时目录**：见上文「测试串行」。
- **布局**：本机缩放 135%，主窗口 CSS 视口比物理尺寸小，固定高度弹窗用 `100vh` 兜底。
- **Release 资产中文名被截断**：必须上传 ASCII 英文名副本，再用 `gh release view` 核对。
- **PowerShell 5.1 读写 `settings.json` 会毁配置**：读无 BOM UTF-8 按 ANSI 解码、写回加 BOM；改配置一律用 node。

# 已确认经验

- 2026-11-27（快捷键触发类型 / 批次 A/B，v0.8.4）：① 工具热键注册失败若用 `?` 传上去，会让「启用工具」整体失败并回滚，工具因此打不开——注册失败只能提示，不能阻塞启用；`resume_shortcuts` 同理要逐条尽力恢复，不能因单个键失败回滚全部。② 前端读状态时 `hotkeyError ?? tool.hotkeyError` 会把后端的 `null`（正常）当成空值回退到导航旧快照，表现为改键/清空后红标残留——状态字段要读实时快照，不能用 `??` 回退旧值。③ 方向键录制被侧栏导航抢：导航是 `window` 捕获阶段监听，录制框的冒泡 `onKeyDown` 永远晚；给录制框加 `data-hotkey-capture`，并让四个方向键导航处理器识别后让路。④ 快捷键提示有独立按键命名表（钩子 `key_name` / 后端 `normalize_key_name` / 页面 `KEY_NAMES`），补键必须三处同步，否则 CapsLock 等键录不进去（详见上文 2026-11-26 条）。⑤ 鼠标侧键提示：主进程装 `WH_MOUSE_LL` 即可全局覆盖（Chromium 不会抑制鼠标低级钩子）；录制时吞 XBUTTON 防 WebView 前进/后退。⑥ 提示条目本质是“监听后弹提示”，不适合 `RegisterHotKey`；最终交互选自动识别（按键形态），主快捷键行保留显式触发类型切换。

- 2026-11-26（快捷键触发类型 / 键鼠监听）：四点必须记住。① **监听型不能靠注入事件自测**：`WH_KEYBOARD_LL`/`WH_MOUSE_LL` 回调里按设计忽略 `LLKHF_INJECTED` / `LLMHF_INJECTED`，所以 `SendInput`/`keybd_event` 永远不会触发监听快捷键，必须真人按键验证；② **录制鼠标侧键必须吞掉 XBUTTON**：否则 WebView2（Chromium）会把侧键当前进/后退导航，录制通道要只在「监听类型 + 录制态」生效并带超时兜底（当前 120s），避免界面异常时永久吞掉侧键；③ **低级钩子线程要先建消息队列**（`PeekMessageW(PM_NOREMOVE)`）再 `PostThreadMessage(WM_QUIT)`，否则停止时可能等不到 WM_QUIT 把 join 卡死；钩子回调里只取路由快照 + 拉线程派发，不能加锁做重活；④ **监听的按键映射表必须包含规范化标识的自映射**：`KeyboardEvent.key` 大写后就是 `SPACE`/`TAB`/`ENTER`/`ARROWUP`/`PAGEUP`…，只登记别名（`SPACEBAR`/`RETURN`/`UP`/`PGUP`）会让这些键在录制时被当成「不支持」而静默失败（已修）；⑤ **快捷键提示有自己独立的按键命名表**（钩子 `key_name`、后端 `normalize_key_name`、页面 `shortcutNotify.ts` 的 `KEY_NAMES`），与 `hotkey_listener` 那套不是一套——给快捷键补的 CapsLock/NumLock/ScrollLock/PrintScreen/Pause 不会自动出现在提示工具里，必须三处同时补，否则录制（钩子）、保存（normalize）、页面上报会分别断在不同层（CapsLock 录不进去就是这么来的，已修）；⑥ **方向键录制会被页面的 window 捕获阶段导航抢走**：侧栏上下导航是在 `window` 上以 `capture: true` 注册的，录制框自己的 `onKeyDown`（冒泡阶段）永远晚于它，`preventDefault` 也来不及；已给录制框加 `data-hotkey-capture` 标记，并让全部四个方向键导航处理器识别该标记后直接返回（录制之外导航行为不变）。

- 2026-11-23（托盘低内存改造，踩到三处）：① **销毁最后一个窗口会让进程静默退出**——Tauri 默认「窗口数归零即退出」，`destroy()` 主窗口后整个进程连同托盘消失；必须 `RunEvent::ExitRequested` + `ALLOW_EXIT` 标志拦下（只在托盘退出/关闭行为=直接退出时放行），并且关闭行为=直接退出那条分支要主动置位，否则真退出的路径反被拦住。② **销毁窗口不会自动回收工作集**——WebView2 进程退出后，本进程工作集仍停在 ~37MB；销毁后追加 `EmptyWorkingSet(GetCurrentProcess())` 才落到 ~10MB。③ **采键 helper 常驻 ~16MB**——它是独立进程，同样要 `EmptyWorkingSet`，实测 15.9MB → 1.3MB。另外：`tauri.conf.json` 的 `app.windows` 清空后，`get_webview_window("main")` 全部返回 `None`，所有依赖它的入口（托盘、快捷键、二次启动、设置项改标题/置顶）都必须走「按需创建」或空处理。

# 历史记录

- 贴图 COM 与拖放、贴图标注工具栏、拖放崩溃事故的完整记录（含 REA 取证）见 `archive/2026-11-11-bugs-history.md`。
- 更早的 P0/helper/通知/Chromium 证据链见 `archive/2026-11-02-bugs-compaction.md`。
