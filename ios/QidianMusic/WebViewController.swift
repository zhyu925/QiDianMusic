import UIKit
import WebKit

/// 奇点音乐 iPad / iPhone 版。
///
/// 结构与安卓端一致：页面与内核都在本机，没有任何外部服务。
///  - 静态页、/api/stream、/api/img、/api/local-file 由 LocalServer 响应
///  - /api/* 的其它接口由打包进页面的 engine.js 在 WebView 内直接处理
///  - 内核的跨域请求走 NetBridge（URLSession）
final class WebViewController: UIViewController {

    private var web: WKWebView!
    private let netBridge = NetBridge()
    private let downloads = DownloadBridge()
    private let fatalLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()

        let background = UIColor(red: 0.055, green: 0.063, blue: 0.078, alpha: 1)
        view.backgroundColor = background

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.suppressesIncrementalRendering = false

        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(source: BridgeScript.source,
                                             injectionTime: .atDocumentStart,
                                             forMainFrameOnly: true))
        controller.add(self, name: "net")
        controller.add(self, name: "native")
        config.userContentController = controller

        let web = WKWebView(frame: view.bounds, configuration: config)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = background
        web.scrollView.backgroundColor = background
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        view.addSubview(web)
        self.web = web

        netBridge.attach(web)

        do {
            try LocalServer.shared.start()
        } catch {
            showFatal("本地服务启动失败：\(error.localizedDescription)")
            return
        }

        let address = "http://127.0.0.1:\(LocalServer.shared.port)/"
        guard let url = URL(string: address) else {
            showFatal("地址无效：\(address)")
            return
        }
        web.load(URLRequest(url: url))
    }

    override var prefersStatusBarHidden: Bool { false }

    /// true = 深色状态栏文字（浅色皮肤），false = 白色文字（深色皮肤）
    private var statusBarLight = false

    override var preferredStatusBarStyle: UIStatusBarStyle {
        if statusBarLight {
            return .lightContent
        }
        if #available(iOS 13.0, *) {
            return .darkContent
        }
        return .default
    }

    private func showFatal(_ message: String) {
        fatalLabel.text = message
        fatalLabel.textColor = .white
        fatalLabel.font = .systemFont(ofSize: 15, weight: .medium)
        fatalLabel.numberOfLines = 0
        fatalLabel.textAlignment = .center
        fatalLabel.frame = view.bounds.insetBy(dx: 32, dy: 0)
        fatalLabel.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(fatalLabel)
    }
}

// MARK: - 原生桥

extension WebViewController: WKScriptMessageHandler {

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        switch message.name {
        case "net":
            netBridge.handle(message.body)
        case "native":
            handleNative(message.body)
        default:
            break
        }
    }

    private func handleNative(_ body: Any) {
        guard let dict = body as? [String: Any], let command = dict["cmd"] as? String else { return }
        switch command {
        case "download":
            downloads.start(taskId: dict["taskId"] as? String ?? "",
                            url: dict["url"] as? String ?? "",
                            source: dict["source"] as? String,
                            filename: dict["filename"] as? String,
                            ext: dict["ext"] as? String,
                            record: dict["rec"] as? String,
                            folder: dict["folder"] as? String,
                            web: web)
        case "live":
            if let json = dict["json"] as? String {
                NowPlaying.shared.update(json: json, web: web)
            }
        case "stop":
            NowPlaying.shared.stop()
        case "delete":
            if let uri = dict["uri"] as? String {
                downloads.delete(uri: uri)
            }
        case "appearance":
            // 页面切深浅色时同步状态栏；浅色界面用深色字，避免白字压在浅底上看不见
            statusBarLight = (dict["mode"] as? String) != "light"
            setNeedsStatusBarAppearanceUpdate()
        default:
            break
        }
    }
}

// MARK: - 导航

extension WebViewController: WKNavigationDelegate, WKUIDelegate {

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 桌面无边框窗口的窗控按钮在移动端要隐藏（与安卓端同一段注入）
        let js = """
        (function(){
          if (document.getElementById('__qd_ios_boot')) return;
          var style = document.createElement('style');
          style.id = '__qd_ios_boot';
          style.textContent = '.win-controls{display:none!important}';
          document.head.appendChild(style);
        })();
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url.host == "127.0.0.1" || url.scheme == "about" || url.scheme == "data" {
            decisionHandler(.allow)
            return
        }
        // 外部链接交给系统浏览器，别把应用变成内置浏览器
        if navigationAction.navigationType == .linkActivated {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        return nil
    }

    func webView(_ webView: WKWebView,
                 runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }
}
