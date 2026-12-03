# Goal

局域网互传（Windows ↔ 安卓自研 App）：功能与两端 UI 基本完成，正在补手机端后台传输能力。

# Current Focus（2026-12-03）

- 电脑端与手机端 UI 已验收（整页布局、设备卡片、发送区、PIN/设置/备注/待发送/历史弹窗、按钮与图标样式）。
- 已完成：接收完成自动打开最后收到的文件（两端）、接收完成系统通知（点击打开最近）。
- 当前任务：**手机端后台传输**——自启动开关、前台服务（常驻通知）保持发现/传输、后台 PIN 请求自动跳前台、后台隐藏、清后台不丢。

# Remaining

- 后台传输实现与真机验证。
- 历史页面改造（方案已定：标题栏、分段控件、类型图标、批次展开、日期时间、选中删除、长按打开）。
- 发送失败保留待发送列表（两端）。
- 文案打磨（低优先级）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；真机验证电脑端与手机端 UI 及传输。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 实现手机端后台传输：`MainActivity` 改为前台服务（通知常驻）+ `BOOT_COMPLETED` 自启动 + 设置项「开机自启动」+ PIN 请求时 `startActivity` 拉前台。
3. `cd android && ./gradlew assembleDebug`，安装到 `10CEAL024A000JR` 真机验证（退后台、锁屏、划掉最近任务、重启）。
