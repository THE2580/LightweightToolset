# 当前现场

- 2026-12-03 晚：**v0.9.0 已发布并推送**（tag `v0.9.0`，最新提交 `9ebbaac`）；局域网互传功能与两端 UI 完成验收，进入维护阶段。
- 开发版已按发版流程停止并清理（`%TEMP%\lwt-dev` 与开发版数据目录已删除）；用户手机已装 0.9.0 APK（`10CEAL024A000JR`）。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓自研 App），v0.9.0 已发布。
- 已移除：传输取消 / 中断、发送文件夹。

# Git / Working Tree

- 分支 `master`；最新提交 `9ebbaac docs: release notes for v0.9.0 and LAN share constraints`；tag `v0.9.0` 已推送；工作树仅剩 `window_pinner.rs` 与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、传输、历史、PIN、通知、事件推送、命令。
- `src-tauri/src/windows_notification.rs`：系统通知（接收完成 + 点击打开最近）。
- `src/App.tsx`、`src/App.css`：电脑端 UI。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端功能与 UI。
- `android/app/src/main/AndroidManifest.xml`、`android/app/src/main/res/mipmap-*`：权限、组件与图标。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；两端功能真机验收；发布包 SHA-256 已记录在 `context.md` 发布索引。

# Blockers

- 无。

# Next Action

1. 无进行中任务；按需处理 `progress.md` 待办（文案打磨优先）。
2. 如需继续后台核心迁移（专项）先与用户确认范围。
