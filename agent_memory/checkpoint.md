# Goal

局域网互传（Windows ↔ 安卓自研 App）：功能与两端 UI 基本完成，正在补手机端后台传输能力。

# Current Focus（2026-12-03）

- 两端 UI 与功能基本完成并验收；后台保活（前台服务、电池优化、后台高耗电、不出现在最近任务）、双向绑定免 PIN、接收通知/自动打开均已完成。
- 当前任务：**发送失败/中断时保留待发送列表**（两端），之后历史页面改造，核心迁移专项暂缓。

# Remaining

- 发送失败保留待发送列表（进行中）。
- 历史页面改造（方案已定：标题栏、分段控件、类型图标、批次展开、日期时间、选中删除、长按打开）。
- 核心迁移到前台服务（专项，暂缓）。
- 文案打磨（低优先级）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；真机验证电脑端与手机端 UI 及传输。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 实现手机端后台传输：`MainActivity` 改为前台服务（通知常驻）+ `BOOT_COMPLETED` 自启动 + 设置项「开机自启动」+ PIN 请求时 `startActivity` 拉前台。
3. `cd android && ./gradlew assembleDebug`，安装到 `10CEAL024A000JR` 真机验证（退后台、锁屏、划掉最近任务、重启）。
