# 奇点音乐 · iPad / iPhone 版

苹果端和安卓端是同一套前端与内核，只是把原生外壳从 Java 换成了 Swift：
页面、`/api/*`、音频转发、下载落盘都在 App 内完成，不连任何服务器。

## 一、结构

```
ios/
  project.yml                 XcodeGen 工程描述（生成 .xcodeproj）
  engine/entry.js             复用安卓内核入口
  QidianMusic/
    AppDelegate.swift         音频会话（后台播放）
    WebViewController.swift   WKWebView + 原生桥注册
    LocalServer.swift         127.0.0.1 上的极简 HTTP 服务（页面/音频/封面/本地文件）
    NativeBridges.swift       内核 HTTP 桥 + 下载桥
    NowPlaying.swift          锁屏、控制中心、耳机线控
    AudioKeeper.swift         后台保音（静音循环顶住音频会话）
    BridgeScript.swift        注入页面的 QidianNet / QidianNative
    Info.plist                后台音频、iPad 方向、ATS
    web/                      由 node build/ios.js 生成
build/ios.js                  复制 web/ 并打包内核
.github/workflows/ios-build.yml  GitHub Actions 云端出包
```

## 二、没有 Mac 怎么出 ipa

苹果的 App 只能在 macOS + Xcode 里编译，Windows 无法直接生成 ipa。这里用 GitHub 的
macOS 机器来完成编译，签名和安装仍在你本机做。

1. 把整个工程推到自己的 GitHub 仓库（私有库即可）。
2. 仓库 → Actions → `build-ios` → Run workflow。
3. 等 3～6 分钟，在运行结果的 Artifacts 里下载 `QidianMusic-iOS-ipa`，解压得到
   `QidianMusic-iOS.ipa`。
4. Windows 上装 [Sideloadly](https://sideloadly.io/)：
   - 数据线连接 iPad，信任此电脑；
   - 把 ipa 拖进 Sideloadly，Apple ID 填自己的（免费账号即可）；
   - 点 Start，输入 Apple ID 密码（用于生成 7 天有效的开发证书，不会上传密码）；
   - 装完到 iPad 设置 → 通用 → VPN与设备管理 → 信任你的开发者证书。
5. 之后每 7 天重复第 4 步续签一次（免费账号的限制）。

## 三、有 Mac 时

```bash
npm install
node build/ios.js
cd ios && xcodegen generate       # brew install xcodegen
open QidianMusic.xcodeproj
```

Xcode 里选自己的 Team，连 iPad 直接 Run。

## 四、和安卓版的差异

- 页面仍然是同一套，设备形态标记为 `pad`（平板布局：侧边栏收抽屉、卡片多列）。
- 下载保存在 App 沙盒 `Documents/QidianMusic/`，卸载 App 会一起删除；
  安卓那边是写系统音乐库，卸载后文件还在。
- 没有 Android 的通知栏媒体卡，改为 iOS 的锁屏 / 控制中心播放面板。
- 首次启动需要在 设置 → 通用 → VPN与设备管理 里信任证书（免费签名必然如此）。

## 五、已知限制

- 免费 Apple ID 签名的 App 7 天后过期，且最多同时装 3 个。
- App Store 上架需要付费开发者账号，并且要处理音乐版权与 ATS 审查，
  当前配置（允许任意 http）只适合自用。
