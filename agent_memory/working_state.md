# 当前现场

- 2026-12-05：**v0.9.3 已发布并推送**（tag `v0.9.3`，提交 `26d92f6`）；桌面端截图新增 Ctrl 快速保存/保存异步化/退出恢复焦点；手机端 `LanShare 1.0.1`（前后台接收打开策略、设置顺序）。
- 开发环境已关闭并清理（开发版进程、Vite、`%TEMP%\lwt-dev`、开发版数据/缓存/快捷方式均已删除）；用户手机装的是 1.0.1（`10CEAL024A000JR`）。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓独立 App LanShare 1.x）+ 截图/贴图联动：桌面端 v0.9.3 已发布。
- 已移除：传输取消 / 中断、发送文件夹。
- 已决定不处理：全屏独占游戏截图后最小化恢复。

# Git / Working Tree

- 分支 `master`；最新提交 `26d92f6 chore: release v0.9.3 and Android 1.0.1`；tag `v0.9.3` 已推送；工作树仅剩 `window_pinner.rs` 与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、传输、历史、PIN、通知、事件、命令、截图联动入口。
- `src-tauri/src/screenshot_share_tip.rs`：截图询问无焦点浮窗。
- `src-tauri/src/screenshot/overlay.rs`：覆盖层（选区/标注/保存/Ctrl 快速保存/焦点恢复）。
- `src-tauri/src/windows_notification.rs`：系统通知与错误归类。
- `src/App.tsx`、`src/App.css`：电脑端 UI 与文案。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端（版本 1.0.1）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、`npm run tauri build`、`cd android && ./gradlew assembleRelease` 均通过；发布包 SHA-256 记录在 `context.md` 发布索引。

# Blockers

- 无。

# Next Action

1. 无进行中任务；待办见 `progress.md`（扫码扩展、性能工具口径、若干优化）。
2. 若继续开发：重新起 Vite + `%TEMP%\lwt-dev` 开发版，或 `cd android && ./gradlew assembleRelease` 装手机。
