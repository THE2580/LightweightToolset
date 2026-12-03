# 当前现场

- 2026-12-03：两端 UI 基本完成并验收；手机端后台保活（前台服务、电池优化、后台高耗电、不出现在最近任务、划掉重启服务）已完成可用版本；**接下来按顺序：将核心迁到前台服务（专项，暂缓）→ 历史页面改造 → 双向绑定免 PIN**。
- 开发版运行中（`%TEMP%\lwt-dev`，端口 1420/53321）；安卓 release 已装 `10CEAL024A000JR`。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓自研 App）。
- 已移除：传输取消 / 中断。

# Git / Working Tree

- 分支 `master`；最新提交 `8497885 feat: notify and open last received file after transfer`；工作树仅剩 `window_pinner.rs` 与 `.codex/`（另 `agent_memory` 本轮刷新待提交）。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、传输、历史、PIN、通知、事件推送、命令。
- `src-tauri/src/windows_notification.rs`：系统通知（接收完成通知 + 点击打开最近）。
- `src/App.tsx`、`src/App.css`：电脑端 UI。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端功能与 UI。
- `android/app/src/main/AndroidManifest.xml`：权限与组件。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；两端 UI 与功能已真机验收。

# Blockers

- 无。

# Next Action

1. 实现手机端后台传输（前台服务 + 自启动 + 后台 PIN 跳前台 + 清后台不丢）。
2. 然后做历史页面改造（方案已确认）。
3. 再做发送失败保留待发送列表。
