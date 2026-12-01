# 奇点音乐 · iPad 版

多音源音乐播放器的 iOS / iPadOS 端。前端与播放内核和安卓端完全共用，iOS 侧只提供一个原生外壳：
WKWebView 加载打包进来的页面，页面里跑同一套 JS 内核，跨域请求通过原生 URLSession 发出。

## 目录

```
ios/                     iOS 原生外壳（Swift）+ XcodeGen 工程描述
  QidianMusic/           AppDelegate / WebViewController / LocalServer / NativeBridges / NowPlaying ...
  project.yml            xcodegen generate 生成 QidianMusic.xcodeproj
  engine/entry.js        iOS 版内核入口，复用 android/engine
build/ios.js             把 web/ 复制进 ios/QidianMusic/web，并打出 engine.js
web/                     页面与前端逻辑（手机版 / 平板版 / 桌面版共用）
server/                  取流、搜索聚合、各音源实现
android/engine/          内嵌 JS 引擎（iOS 复用其中的 entry 与 shims）
.github/workflows/       macos-14 上不签名出 ipa
```

## 出包

没有 Mac 也能出包：推到 `main` 会自动触发 GitHub Actions，在 macOS 机器上编译出**未签名** ipa。

1. Actions → `build-ios` → 等完成后下载 `QidianMusic-iOS-ipa` 工件。
2. 解压得到 `QidianMusic-iOS.ipa`，用 Sideloadly / AltStore 配合自己的 Apple ID 重签后安装。
3. 免费 Apple ID 签名 7 天有效，到期重新签一次即可。

本地（有 Mac 时）：

```
npm install
node build/ios.js
cd ios && xcodegen generate
open QidianMusic.xcodeproj
```

## 实现要点

- 不用自定义 scheme 加载页面，而是在 `127.0.0.1` 上起一个极简 HTTP 服务：WKWebView 在自定义 scheme 下
  localStorage 不可靠、音频 Range 也难处理。
- 端口固定 47651–47655。WKWebView 的 localStorage 按「协议+主机+端口」隔离，端口一变等于换了站点，
  歌单和下载记录会读不到。
- `/api/stream` 边下边转，透传 206 与 `Content-Range`，并按音源注入 Referer/UA（防盗链）；
  `/api/img` 转发封面；`/api/local-file` 读沙盒里的下载文件。
- 后台播放靠 `UIBackgroundModes: audio` 加一段循环静音音频顶住音频会话；
  锁屏和控制中心走 `MPRemoteCommandCenter`，命令回灌页面的 `__qdMediaCmd`。
- 只接受来自回环地址的连接，避免在局域网里变成一个开放代理。

## 说明

- Bundle ID：`com.qidian.music.ios`，最低 iOS 15.0，iPad/iPhone 通用（`TARGETED_DEVICE_FAMILY 1,2`）。
- 下载的音乐存放在 App 沙盒 `Documents/QidianMusic/`，卸载即丢失。
- 允许任意 HTTP（`NSAllowsArbitraryLoads`），只适合自签自用，不进 App Store。
