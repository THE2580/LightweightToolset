# 当前现场

- 2026-12-02：**电脑端局域网互传 UI 与交互已完整通过（用户验收）**：整页布局 + 右上角历史/设置弹窗、统一按钮样式、设备卡片、备注弹窗、Toast、文件历史（分段/删除/清空/展开/图标/持久化）。用户在提交后继续验证 UI 缺陷。此前功能开发已全部验收通过（含 USB 网络共享/无网传输）；手机端 UI 尚未开始。完成项：数据目录整理（`lan_share/received` + `settings.json`）、手机端 MediaStore 公共 Downloads、两端打开目录/最近文件（含手机 SAF 授权目录）、设备备注、PIN/接收确认（拒绝/空 3 次/超时/成功提示）、文件夹结构保留、同名序号保留后缀、手机「选择文件」初始目录固定。
- 开发版运行中（`%TEMP%\lwt-dev`，端口 1420/53321）；安卓 release 已装 `10CEAL024A000JR`。电脑端 UI 完成，下一步手机端 UI。正式版进程（13352/17784）由用户管理，**不要动**。
- 本轮改动**已提交**（见下方 Git 段）。既有 `window_pinner.rs` 换行差异与 `.codex/` 不动。

# Scope

- 当前阶段：局域网互传（Windows ↔ 安卓自研 App），只做功能、UI 从简。
- 已移除：传输取消/中断。

# Git / Working Tree

- 分支 `master`；最新提交 `6ec5d4a feat: detect network changes for LAN discovery and add unicast fallback`；工作树仅剩既有 `window_pinner.rs` 换行差异与 `.codex/`。
- 不处理 `window_pinner.rs` 换行差异与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、文本、文件/批次、剪贴板、分类、`lan_share/` 数据目录、备注、PIN、打开目录/最近文件。
- `src-tauri/src/lib.rs`：`lan_share_*` 命令。
- `src/App.tsx`：`LanShareToolPage`（设备/备注/绑定/PIN/剪贴板/待发送/进度/收件箱/清理/打开按钮）。
- `android/.../MainActivity.java`：发现、文本、文件、分享、剪贴板、分类、MediaStore、备注、PIN、打开目录。
- `android/tools/`：联调脚本（新帧格式）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1` 通过；两端构建并安装；电脑端分类/迁移/备注/PIN 已真机验证。
- 用户已确认：备注即时刷新、PIN 设置即时生效、文件夹结构、PIN 交互（拒绝/空 3 次）通过。

# Blockers

- 无。

# Next Action

1. 完成进行中的两项（手机端两个按钮、电脑端定位修复），构建两端并验证。
2. 之后按 `progress.md` 其他待办推进（USB 网络共享、文案打磨等）。


# Scope

- 当前阶段：局域网互传（Windows ↔ 安卓自研 App），只做功能、UI 从简。
- 已完成：设备发现、文本、单文件/多文件/文件夹、绑定设备、剪贴板自动同步（仅绑定设备）、接收方分类存储、临时文件清理、安卓分享入口、手机后台在线、热点双向发现、数据目录独立（`lan_share/`）、手机端 MediaStore、打开接收目录、设备备注、PIN/接收确认（有 3 个已知问题待修）。
- 已移除：传输取消/中断（用户决定不做）。

# Git / Working Tree

- 分支 `master`；最新提交 `f39789b fix: add broadcast fallback for LAN discovery behind phone hotspot`；本轮改动（目录整理/MediaStore/打开目录/备注/PIN）**未提交**。
- 既有未处理项：`M src-tauri/src/window_pinner.rs`（换行差异）、`?? .codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、文本、文件/批次、剪贴板同步、分类存储、`lan_share/` 数据目录、备注、PIN 握手、打开目录、清理。
- `src-tauri/src/lib.rs`：`lan_share_*` 命令（含 `set_device_note` / `set_pin` / `submit_pin` / `open_received_dir`）。
- `src/App.tsx`：`LanShareToolPage`（设备+备注、绑定、剪贴板、PIN、待发送、进度、清理/打开目录）。
- `android/.../MainActivity.java`：发现、文本、文件、分享、剪贴板、分类、MediaStore、备注、PIN、打开目录。
- `android/tools/`：联调脚本（已同步新帧格式）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1` 通过；两端 release/debug 构建成功并已安装。
- 电脑端分类接收与数据目录迁移已验证（`lan_share/received` 分类目录、旧目录已清）。
- 用户验收发现的 3 个问题已记入 `progress.md` 待办 8/9/10。

# Blockers

- 无（暂停中）。

# Next Action

1. **从 `progress.md` 的「最高优先级：本轮未完成」三条开始**：8→1 备注/PIN 即时生效、9→2 手机端打开目录权限、10→3 PIN 拒绝提示；修完再按其他待办推进。
2. 修完这三条后提交本轮改动（用户已授权提交）。
