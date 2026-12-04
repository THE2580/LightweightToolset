# Goal

局域网互传（Windows ↔ 安卓独立 App LanShare）已发布桌面端 v0.9.2（含截图快捷互传联动）；当前处于维护阶段。

# Current Focus（2026-12-04 晚）

- v0.9.2 已发布：tag `v0.9.2`、提交 `e3f7053`；资产 `LightweightToolset_0.9.2_x64-setup.exe`。
- 本轮完成：截图快捷互传（Ctrl+S 触发、自动/无焦点浮窗询问、贴图右键发送与置灰）、成功/失败通知、失败提示文案统一人话、互传页面错误行删除。
- 开发环境已关闭并清理。
- 无进行中任务。

# Remaining

- 屏幕扫码（占位，需求未定义）。
- 设备性能指标检测（占位，需求未定义）。
- 传输 / PIN 文案打磨（低优先级，本轮已做一部分）。
- 手机端中断与错误提示打磨。
- 停用工具后是否中止传输（待用户决定）。
- 核心迁移到前台服务（专项，暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、`npm run tauri build` 均通过；发布包 SHA-256 记录在 `context.md` 发布索引。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 若继续开发：`npm run dev` + 复制 debug exe 到 `%TEMP%\lwt-dev` 启动开发版；手机端 `cd android && ./gradlew assembleRelease` 装 `10CEAL024A000JR`。
3. 发版流程见 `AGENTS.md`「分支、提交与发布」：桌面端三处版本号同步 + README/简介；手机端独立版本与 `LanShare_Android_<版本>.apk` 资产名。
