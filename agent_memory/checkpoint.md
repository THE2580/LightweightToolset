# Goal

局域网互传（Windows ↔ 安卓自研 App）已完成并发布 v0.9.0；当前处于维护阶段，按需处理遗留优化。

# Current Focus（2026-12-03 晚）

- v0.9.0 已发布：tag `v0.9.0`、提交 `ebe98be`；电脑端安装包 + 安卓 APK 同一 Release。
- 功能与两端 UI 已完整验收：发现/传输/PIN（20 秒倒计时、双向绑定才免）/历史（批次合并展开）/接收通知与自动打开/文本写剪贴板/后台保活与最近任务隐藏。
- 无进行中任务。

# Remaining

- 文案打磨（低优先级）。
- 手机端中断与错误提示打磨。
- 停用工具后是否中止传输（待用户决定）。
- 核心迁移到前台服务（专项，暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；发布包 SHA-256 记录在 `context.md` 发布索引。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 若继续开发：起开发版（Vite + `%TEMP%\lwt-dev` 的 exe）或直接 `cd android && ./gradlew assembleDebug` 装 `10CEAL024A000JR`。
3. 发版流程见 `AGENTS.md`「分支、提交与发布」；升级版本号需三处同步并更新 README/仓库简介。
