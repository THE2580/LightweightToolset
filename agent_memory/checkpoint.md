# Goal

局域网互传（Windows ↔ 安卓自研 App）：功能与两端 UI 基本完成，正在补手机端后台传输能力。

# Current Focus（2026-12-03）

- 两端功能与 UI 已基本完整可用并验收：后台保活、双向绑定免 PIN、接收通知/自动打开、文本写剪贴板、失败保留列表、历史批次合并与展开、发送文件夹功能已整体去除。
- 下一步：**手机端 App 图标**。

# Remaining

- 手机端 App 图标。
- 文案打磨（低优先级）。
- 核心迁移到前台服务（专项，暂缓）。
- 停用工具后是否中止传输（待用户决定）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；真机验证电脑端与手机端 UI 及传输。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 实现手机端后台传输：`MainActivity` 改为前台服务（通知常驻）+ `BOOT_COMPLETED` 自启动 + 设置项「开机自启动」+ PIN 请求时 `startActivity` 拉前台。
3. `cd android && ./gradlew assembleDebug`，安装到 `10CEAL024A000JR` 真机验证（退后台、锁屏、划掉最近任务、重启）。
