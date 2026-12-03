# 当前现场

- 2026-12-02 晚：**开发暂停（用户关机）**。手机端 UI 第一版已提交（df40f9c）；手机端已同步电脑端这批改动（PIN 20 秒 + 倒计时、发送方读超时 25s、PIN 等待期断开探测、读取错误文案归一、文件历史接收/发送分段 + 长按删除 + 清空 + SharedPreferences 持久化），已编译并安装到 `10CEAL024A000JR`（APK 23:09），**等用户明天验证，改动未提交**。
- 开发版运行中（`%TEMP%\lwt-dev`，端口 1420/53321）；安卓 release 已装 `10CEAL024A000JR`。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓自研 App）。
- 已移除：传输取消 / 中断。

# Git / Working Tree

- 分支 `master`；最新提交 `df40f9c feat: rework Android LAN share UI layout with cards and dialogs`；工作树有 `MainActivity.java`（手机端同步改动，未提交）与 `window_pinner.rs` 换行差异、`.codex/`。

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

1. 明天先验证手机端同步改动（PIN 倒计时/超时、慢慢输 PIN、断开提示、历史删除/清空/重启保留）。
2. 验证通过后提交 `MainActivity.java` 与记忆更新。
