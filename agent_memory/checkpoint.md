# Goal

局域网互传（Windows ↔ 安卓自研 App）持续迭代：电脑端已完成，手机端 UI 进行中。

# Current Focus（2026-12-02）

- 电脑端 UI 与交互已完整验收并提交：整页布局 + 右上角历史/设置图标弹窗、设备卡片（hover 备注/绑定、备注小标签、系统图标）、备注弹窗、统一 Toast、底部吸附进度条（结束 8 秒消失）、事件驱动提示（Tauri event）、PIN 20 秒倒计时 + 断开探测、文件传输历史（接收/发送分段、删除/清空、批次展开、图标、打开所在位置）。
- 下一步：**手机端 UI**，参照电脑端。

# Remaining

- 手机端 UI（整页 + 右上角历史/设置弹窗 + 底部操作行）。
- 手机端 PIN 20 秒超时 + 倒计时同步（`progress.md` 待办）。
- 传输/PIN 文案打磨（低优先级）；后续功能（加密/通知/右键发送到）；Windows 拖放（暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`、两端构建均通过；电脑端功能与 UI 已真机验收。

# Resume Here

1. 读 `working_state.md` / `progress.md` 恢复现场。
2. 从手机端 UI 开始（`MainActivity.java` 纯框架控件，无 AndroidX）。
3. 改完 `cd android && ./gradlew assembleDebug` 或 `assembleRelease`，安装到 `10CEAL024A000JR` 验证。
