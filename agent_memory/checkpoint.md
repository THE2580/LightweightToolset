# Goal

局域网互传（Windows ↔ 安卓独立 App LanShare）已完成并发布：桌面端 v0.9.1、手机端独立 1.0.0；当前处于维护阶段，按需处理遗留优化。

# Current Focus（2026-12-03 晚）

- v0.9.1 已发布：tag `v0.9.1`、提交 `659ec0a`；电脑端 `LightweightToolset_0.9.1_x64-setup.exe` + 手机端 `LanShare_Android_1.0.0.apk` 同一 Release。
- 手机端自本版起为独立 App：包名 `com.the.lwt.lanshare`、版本号独立（1.x）、安装包名 `LanShare_Android_<版本>.apk`。
- 本轮完成：状态信息三行、按钮布局（桌面一行四按钮/手机两行 2×2）、打开最近移到设置、应用图标 PNG 化修复 vivo 通知图标、通知恢复系统默认、按钮阴影裁剪修复。
- 无进行中任务。

# Remaining

- 文案打磨（低优先级）。
- 手机端中断与错误提示打磨。
- 停用工具后是否中止传输（待用户决定）。
- 核心迁移到前台服务（专项，暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端 release 构建均通过；发布包 SHA-256 记录在 `context.md` 发布索引。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 若继续开发：起开发版（Vite + `%TEMP%\lwt-dev` 的 exe）或直接 `cd android && ./gradlew assembleRelease` 装 `10CEAL024A000JR`。
3. 发版流程见 `AGENTS.md`「分支、提交与发布」；桌面端三处版本号同步，手机端只改 `android/app/build.gradle.kts` 的 `versionName`/`versionCode`，并更新 README/仓库简介。
