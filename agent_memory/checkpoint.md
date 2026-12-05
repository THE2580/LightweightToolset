# Goal

局域网互传（Windows ↔ 安卓独立 App LanShare）+ 截图联动：桌面端 v0.9.3、手机端 1.0.1 已发布；当前处于维护阶段。

# Current Focus（2026-12-05）

- v0.9.3 已发布：tag `v0.9.3`、提交 `26d92f6`；资产 `LightweightToolset_0.9.3_x64-setup.exe` + `LanShare_Android_1.0.1.apk`。
- 本轮完成：截图 Ctrl 快速保存（设置开关控制）、保存异步化、退出恢复原焦点；手机端前后台接收打开策略、设置按钮顺序。
- 已决定不处理：全屏独占游戏截图后最小化（外部 API 无法可靠恢复）。
- 开发环境已关闭并清理。
- 无进行中任务。

# Remaining

- 截图扩展：扫码（口径已定，未实现）。
- 设备性能指标检测（口径讨论中，未实现）。
- 传输 / PIN 文案打磨（低优先级）。
- 手机端中断与错误提示打磨。
- 停用工具后是否中止传输（待用户决定）。
- 核心迁移到前台服务（专项，暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、`npm run tauri build`、Android release 构建均通过；发布包 SHA-256 记录在 `context.md` 发布索引。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 若继续开发：`npm run dev` + 复制 debug exe 到 `%TEMP%\lwt-dev` 启动开发版；手机端 `cd android && ./gradlew assembleRelease` 装 `10CEAL024A000JR`。
3. 发版流程见 `AGENTS.md`「分支、提交与发布」：桌面端三处版本号同步 + README/简介；手机端独立版本与 `LanShare_Android_<版本>.apk` 资产名。
