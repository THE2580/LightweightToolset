# Goal

局域网互传（Windows ↔ 安卓自研 App）持续迭代，功能优先、UI 从简。

# Current Focus（2026-12-01，开发暂停）

- 已整体移除传输取消/中断。
- 已新增：剪贴板自动同步（仅绑定设备，手机后台直写、失败回退）、接收方分类存储、清理临时文件、热点双向发现、电脑端数据目录 `lan_share/received` + `settings.json`、手机端 MediaStore 写公共 `Downloads/局域网互传/`、两端「打开接收目录」、设备备注、PIN/接收确认。
- 本轮改动未提交；验收发现的 3 个问题见 `progress.md` 最高优先级待办。

# Remaining

- **最高优先级（本轮未完成）**：`progress.md` 的「最高优先级」三条——备注/PIN 设置即时生效、手机端「打开接收目录」权限、PIN 拒绝提示。
- 其他待办：速度偏低（环境）、手机/电脑列表展示、加密、历史、通知、右键发送到、Windows 拖放（暂缓）。

# Verification

- `npm run build`、`cargo check`、`cargo test --lib -- --test-threads=1` 通过；两端构建并安装。
- 数据目录迁移已验证（`lan_share/received` 分类目录、旧目录已清）。

# Resume Here

1. 读 `working_state.md` 恢复现场；直接做 `progress.md` 里「最高优先级：本轮未完成」的三条。
2. 改完起开发环境：`npm run dev` + 复制 debug exe 到 `%TEMP%\lwt-dev` 管理员启动；安卓 `cd android && ./gradlew assembleDebug`。
3. 提交前按 AGENTS 检查（status / build / check / test）。
