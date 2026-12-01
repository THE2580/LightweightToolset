# 当前现场

- 2026-12-01：**局域网互传开发中**（未发布）。上一提交 `d80e889`（发现 / 文本 / 单多文件 / 批次 / 绑定 / 分享入口 / 后台在线）；其后新增：剪贴板自动同步（仅绑定设备）、接收方分类存储、清理临时文件，并整体移除传输取消功能。本轮改动**尚未提交**（用户已授权，待记忆刷新后提交）。
- 开发版运行中（`%TEMP%\lwt-dev`，Vite 1420、TCP 53321 已监听）；安卓 release 已安装到 `10CEAL024A000JR` 并启动。
- 测试临时文件：`%TEMP%\lwt-dev\test-20mb.bin`、`batch_test\`；`android/tools/test_classify.py` 用于分类接收验证。

# Scope

- 当前阶段：局域网互传（Windows ↔ 安卓自研 App），只做功能、UI 从简。
- 已完成：设备发现、文本、单文件/多文件/文件夹、绑定设备、剪贴板自动同步（仅绑定设备）、接收方分类存储、临时文件清理、安卓分享入口、手机后台在线。
- 已移除：传输取消/中断（用户决定不做）。

# Git / Working Tree

- 分支 `master`；最新提交 `a05cfff feat: add clipboard sync, categorized receiving and temp cleanup to LAN share`；工作树仅剩既有 `window_pinner.rs` 换行差异与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、文本、文件/批次、剪贴板同步、分类存储、清理临时文件。
- `src-tauri/src/lib.rs`：`lan_share_snapshot` / `send_text` / `send_file` / `send_files` / `set_bound_device` / `set_clipboard_sync` / `clean_temp`。
- `src/App.tsx`：`LanShareToolPage`（设备、绑定、剪贴板开关、待发送列表、进度、收到文本/文件、清理按钮）。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：发现、文本、文件、分享入口、剪贴板、分类、清理。
- `android/tools/`：`mock_peer.py`、`send_text.py`、`send_file.py`、`send_batch.py`、`test_classify.py`。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1` 通过。
- 电脑端分类接收已用模拟对端验证：`图片/b.png`、`文档/a.txt`、`文件夹/照片集/1.jpg`、`文件夹/照片集/sub/2.mp4`。
- 用户已确认：剪贴板后台写、分类存储、清理临时文件全部通过。

# Blockers

- 无。

# Next Action

1. 提交本轮改动（用户已授权）。
2. 之后按 `progress.md` 待办推进（PIN/断点续传/右键发送到等）。
