# 当前现场

- 2026-12-04 晚：**v0.9.2 已发布并推送**（tag `v0.9.2`，提交 `e3f7053`）；新增「截图快捷互传」联动；手机端沿用独立 App `LanShare 1.0.0`（无改动）。
- 开发环境已关闭并清理（开发版进程、Vite、`%TEMP%\lwt-dev`、开发版数据/缓存/快捷方式均已删除）；用户手机装的是 LanShare 1.0.0（`10CEAL024A000JR`）。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓独立 App LanShare 1.x）：桌面端 v0.9.2 已发布。
- 已移除：传输取消 / 中断、发送文件夹。

# Git / Working Tree

- 分支 `master`；最新提交 `e3f7053 chore: release v0.9.2 with screenshot share link`；tag `v0.9.2` 已推送；工作树仅剩 `window_pinner.rs` 与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、传输、历史、PIN、通知、事件、命令、截图联动入口（`on_screenshot_saved`）。
- `src-tauri/src/screenshot_share_tip.rs`：截图询问的无焦点浮窗卡片（滑入/淡出）。
- `src-tauri/src/windows_notification.rs`：系统通知（接收完成、截图成功/失败、错误归类）。
- `src-tauri/src/screenshot/overlay.rs`、`pin.rs`：Ctrl+S 保存联动、贴图右键「发送到绑定设备」。
- `src/App.tsx`、`src/App.css`：电脑端 UI 与提示文案。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端（本版无改动）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`（73 passed）、`npm run tauri build` 均通过；v0.9.2 发布包 SHA-256 记录在 `context.md` 发布索引。

# Blockers

- 无。

# Next Action

1. 无进行中任务；按需处理 `progress.md` 待办（截图联动已完成）。
2. 若继续开发：重新起 Vite + `%TEMP%\lwt-dev` 开发版，或 `cd android && ./gradlew assembleDebug` 装手机。
