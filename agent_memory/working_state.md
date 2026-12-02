# 当前现场

- 2026-12-02：**电脑端局域网互传 UI 与交互已完整验收**；下一步手机端 UI。
- 开发版运行中（`%TEMP%\lwt-dev`，端口 1420/53321）；安卓 release 已装 `10CEAL024A000JR`。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓自研 App）。
- 已移除：传输取消 / 中断。

# Git / Working Tree

- 分支 `master`；最新提交 `182ac8b fix: friendly disconnect errors and detect PIN wait disconnects`；工作树仅剩 `window_pinner.rs` 换行差异与 `.codex/`。

# Active Files

- `src-tauri/src/lan_share.rs`、`src-tauri/src/lib.rs`：发现、传输、历史、PIN、事件推送、命令。
- `src/App.tsx`、`src/App.css`：`LanShareToolPage`（电脑端 UI 全部）。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端功能与 UI。
- `android/tools/`：联调脚本。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；电脑端功能与 UI 已真机验收。

# Blockers

- 无。

# Next Action

1. 手机端 UI：整页布局 + 右上角历史/设置弹窗 + 底部操作行；PIN 同步 20 秒超时 + 倒计时。
2. 之后按 `progress.md` 待办推进。
