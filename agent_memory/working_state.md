# 当前现场

- 2026-12-04：**截图 ↔ 互传联动已完成**（Ctrl+S 触发、贴图菜单发送、自动/询问浮窗、成功/失败通知、文案统一），本地提交若干；当前为发版前现场（v0.9.2 发布中）。
- 开发版已按发版流程停止并清理（`%TEMP%\lwt-dev` 与开发版数据目录已删除）；用户手机装的是 1.0.0（`10CEAL024A000JR`）。正式版进程由用户管理，**不要动**。
- 工作树只剩既有 `window_pinner.rs` 换行差异与 `.codex/`，不处理。

# Scope

- 局域网互传（Windows ↔ 安卓独立 App LanShare 1.x），桌面端 v0.9.1 已发布。
- 已移除：传输取消 / 中断、发送文件夹。

# Git / Working Tree

- 分支 `master`；此前最新发布 `v0.9.1`（`659ec0a`）；截图联动改动已提交（`036f120`、`691a5d2` 等）待随 v0.9.2 推送。

# Active Files

- `src-tauri/src/lan_share.rs`：发现、传输、历史、PIN、通知、事件推送、命令。
- `src-tauri/src/windows_notification.rs`：系统通知（接收完成 + 点击打开最近）。
- `src/App.tsx`、`src/App.css`：电脑端 UI。
- `android/app/src/main/java/com/the/lwt/lanshare/MainActivity.java`：手机端功能与 UI。
- `android/app/build.gradle.kts`：手机端独立版本号（`versionName = "1.0.0"`）。
- `android/app/src/main/AndroidManifest.xml`、`android/app/src/main/res/mipmap-*`：权限、组件与图标。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端 release 构建均通过；两端功能真机验收；发布包 SHA-256 已记录在 `context.md` 发布索引。

# Blockers

- 无。

# Next Action

1. 无进行中任务；按需处理 `progress.md` 待办（文案打磨优先）。
2. 如需继续后台核心迁移（专项）先与用户确认范围。
