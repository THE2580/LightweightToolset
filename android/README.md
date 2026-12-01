# 局域网互传 · 安卓端

与 Windows 端 `src-tauri/src/lan_share.rs` 配套的极简安卓 App：同一 Wi-Fi 下发现电脑、双向收发纯文本。

## 构建

```bash
cd android
./gradlew assembleDebug        # 产物：app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease      # 产物：app/build/outputs/apk/release/app-release.apk
```

日常迭代只跑 `assembleDebug`；release 会多跑 `lintVital`、资源优化与 ArtProfile 编译。
`gradle.properties` 已开启配置缓存，连续构建通常十几秒；建议把 `android/` 加入 Windows Defender 排除项，否则实时扫描会明显拖慢 build。

要求：JDK 17+、Android SDK（`local.properties` 的 `sdk.dir` 或环境变量 `ANDROID_HOME`），
Gradle 由 `gradlew` 自动下载。

## 签名

release 签名从**不入库**的 `keystore.properties` 读取：

```properties
storeFile=keystore.jks
storePassword=***
keyAlias=lwt
keyPassword=***
```

文件缺失时 release 自动退回 debug 签名（可安装，适合本地测试）。
首次生成密钥：

```bash
keytool -genkeypair -keystore keystore.jks -alias lwt -storepass android \
  -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=LWT LanShare, O=LWT, C=CN"
```

## 协议

- 发现：UDP 组播 `239.255.66.88:53320`，JSON 报文（`app=lwt-lan`、`proto=1`、`type=announce|bye`），2 秒心跳、7 秒超时；
- 文本：TCP `53321`，4 字节大端长度前缀 + UTF-8 JSON 帧，接收方回 `ack`。

## 结构

```
app/src/main/java/com/the/lwt/lanshare/MainActivity.java   单页：发现 / 发送 / 收件箱
app/src/main/AndroidManifest.xml                           权限与入口
tools/mock_peer.py                                         发现协议对端模拟器（联调用）
tools/send_text.py                                         文本协议对端模拟器（联调用）
```
