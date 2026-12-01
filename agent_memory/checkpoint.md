# Goal

局域网互传（Windows ↔ 安卓自研 App）持续迭代，功能优先、UI 从简。

# Current Focus（2026-12-01）

- 已整体移除传输取消/中断。
- 已新增：剪贴板自动同步（仅绑定设备，手机后台直写、失败回退）、接收方分类存储、清理临时文件。
- 开发版与安卓 release 均已更新，用户已确认剪贴板 / 分类 / 清理通过；本轮改动待提交。

# Remaining

- 待办见 `progress.md`：移除手机端单设备自动选中、热点单向发现、速度偏低、接收目录改 MediaStore、列表展示、PIN、断点续传、剪贴板双向、加密、历史、通知、右键发送到；Windows 拖放暂缓。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1`。
- 电脑端分类接收已验证；安卓 release 已安装启动。

# Resume Here

1. 读 `working_state.md` 恢复现场。
2. 继续开发：`npm run dev` + 复制 `src-tauri/target/debug/lightweight-toolset.exe` 到 `%TEMP%\lwt-dev` + 管理员启动；安卓 `cd android && ./gradlew assembleDebug`。
3. 提交前按 AGENTS 检查（status / build / check / test）。
