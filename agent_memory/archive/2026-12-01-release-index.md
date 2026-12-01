# 发布索引归档（v0.7.0 及更早，2026-12-01）

- `v0.7.0` / `b5775dc`：新增工具「截图与贴图」——区域截图（覆盖层、放大镜取色、辅助线、可配置压暗）、12 种标注与二级栏、贴图窗口（拖动/缩放/锁定/穿透/阴影/右键图像处理）、贴图标注（窗口外伴生工具栏）、本地 OCR 文本选择（PP-OCRv6，离线、用后释放内存、「选中后自动复制」可关）、超级拖放与跟随缩略图、锁定态金色阴影；安装包含 30MB 离线模型，体积增至 33,846,940 字节。资产 `LightweightToolset_0.7.0_x64-setup.exe`，SHA-256 `705D550D7330C54F6BAB7EC15C49F6294DF66FD007D87FF07706D9C0645AB4EE`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.7.0`。
- `v0.6.4` / `fa580e8`：「快捷键提示」改用专用图标（键盘 + 提示气泡），修复侧栏兜底扳手与页头键盘不一致；侧栏、工具页头部、编辑弹窗、空状态统一。资产 `轻量化工具集_0.6.4_x64-setup.exe`（2,677,923 字节），SHA-256 `34C167F700B288B40D0384718804265C2387F83981632FEB90EB0D4898FAB5CD`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.6.4`。
- `v0.6.3` / `ed31f94`：静默启动时的启动通知（含实际快捷键、注册失败降级）；开发版专属默认值（静默启动/置顶/开发者模式默认开、工具全关、自启关并锁定、存储路径不可改）；开发版标题追加「（开发版）」；托盘与通知应用名改中文产品名（开发版带标识）。资产 `轻量化工具集_0.6.3_x64-setup.exe`（2,677,488 字节），SHA-256 `3A02BC5B13FECEC35D7AB68732F860AEE3B180676E24D4444AE5A7C37848C6C4`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.6.3`。
- `v0.6.2` / `9b5257e`：开机自启改计划任务（登录触发 + HighestAvailable + InteractiveToken + PT0S，清理旧 Run 键）；开发版 identifier 完全隔离（数据/WebView2/单实例/AUMID/开始菜单快捷方式/自启项）；开发版自启开关固定关闭并置灰；新增「静默启动」设置（主窗口 `visible:false` + setup 条件 show）。资产 `轻量化工具集_0.6.2_x64-setup.exe`（2,675,727 字节），SHA-256 `F3ADC3CFFF9807A490580C51074021E3EF210E27D864062E1A184173C88AB601`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.6.2`。
- `v0.6.0` / `5f12c12`：新增工具「快捷键提示」（预设 24 条 + 本软件快捷键 + 自定义录制）、独立采键子进程（`--shortcut-tip-helper` + 回环 TCP）、浮窗内容自适应与显示期间持续压顶；剪贴板移除真实按键通知与剪贴板确认，条目点击提示改调新工具。资产 `LightweightToolset_0.6.0_x64-setup.exe`，SHA-256 `93D2315A30BDEDF01C7AAF0817EA102245DAC4734456776A4CB3E64C9F447499`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.6.0`。

- `v0.5.1` / `1d4e65d`：装机回归修复——「关于」页版号改读 `package.json`；软件内 `Ctrl+C / Ctrl+X / Ctrl+V` 改页面上报（WebView2 聚焦时全局钩子漏派发），0.5s 节流 + 跨来源去重；应用内复制/剪切立即提示；通知浮窗每次显示重压置顶层。资产 `LightweightToolset_0.5.1_x64-setup.exe`，SHA-256 `0D37D40604CC46D5EC09CABFB97C0E1F1A7A3F57EB2E3FA2C34B230279AEAC53`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.5.1`。

- `v0.5.0` / `8c68e2b`：剪贴板七项（回收站全部清空、Ctrl+A、快捷弹窗分段/全局搜索/过渡/焦点驻留、分词重构、系统通知）、整体提权（`requireAdministrator`）、移除管理员输入 helper。资产 `LightweightToolset_0.5.0_x64-setup.exe`，SHA-256 `4E1CE15BD8836E2332032732AAE7F2EF2DA5936E184C84A86F98DDD3EA36CD6F`，Release `https://github.com/THE2580/LightweightToolset/releases/tag/v0.5.0`。

- `v0.4.4` / `7f9d66d`：AppState 提前注册、首次快照后后台初始化 watchdog/helper/tools/hotkeys、移除 state-not-managed 轮询并增加 runtime 状态反馈。安装包 SHA-256 `8570AED8E3E34B156F33BA9A1349AC14A20F51216B6DEB846277F59162C738B9`。
- `v0.4.3` / `f3e47e6`：AppState 首次快照有限重试；该方案现确认未解决 P0 根因。安装包 SHA-256 `15CD38C33C121DD468849BABB1AD484C40AC68B4CDB712297F17F1207E1800E0`。
- `v0.4.2` / `2a464cc`：主题实时同步、窗口置顶 watchdog/通知声音、管理员输入 helper、修饰符去重。SHA-256 `78C287260E1FB3796A60F9D69F26CAA0B8742A60E3A0A9A3FF91772527FB7D73`。
- `v0.4.1` / `1096e21`：全局深色主题、跨窗口主题、窗口置顶通知。SHA-256 `4894EC1DD583BBD1FD05FC960A3C0D96E0F1B5766E7BAF6FA06251BC2F4C7EC7`。
- `v0.4.0` / `a3b625b`：窗口置顶第一版与分段控件统一。SHA-256 `E26729492908A0F1C4B2F941C61F3C1DAD3D759EDF2878C4B56568607DBADCC6`。
