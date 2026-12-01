import Foundation
import WebKit

/// 内核 HTTP 桥：内核里的 lib/http.js 照常拼 hostname + 原始 path，
/// 这里用 URLSession 真正发出去，再把结果回调给页面里的 QidianEngine.__httpDone。
/// 与安卓端 NetBridge 的职责一一对应。
final class NetBridge: NSObject, URLSessionTaskDelegate {

    private weak var web: WKWebView?
    private var session: URLSession?

    func attach(_ webView: WKWebView) {
        web = webView
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.httpMaximumConnectionsPerHost = 8
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    func handle(_ body: Any) {
        guard let dict = body as? [String: Any] else { return }
        let id = (dict["id"] as? NSNumber)?.intValue ?? (dict["id"] as? Int) ?? 0
        guard let raw = dict["opts"] as? String,
              let data = raw.data(using: .utf8),
              let opts = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            callback(id: id, status: 0, headers: "{}", body: "", error: "参数解析失败")
            return
        }

        let proto = (opts["protocol"] as? String) ?? "https:"
        let host = (opts["hostname"] as? String) ?? ""
        let port = (opts["port"] as? NSNumber)?.intValue ?? 0
        let path = (opts["path"] as? String) ?? "/"
        let method = ((opts["method"] as? String) ?? "GET").uppercased()
        let timeout = (opts["timeout"] as? NSNumber)?.doubleValue ?? 20000

        // path 原样拼接，绝不重新编码，否则音源签名会 403
        var urlString = "\(proto)//\(host)"
        let isDefaultPort = (proto.hasPrefix("https") && port == 443) || (proto.hasPrefix("http:") && port == 80)
        if port > 0 && !isDefaultPort {
            urlString += ":\(port)"
        }
        urlString += path

        guard let url = URL(string: urlString) else {
            callback(id: id, status: 0, headers: "{}", body: "", error: "地址无效")
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = max(timeout / 1000.0, 5)

        var hasUA = false
        if let headers = opts["headers"] as? [String: Any] {
            for (key, value) in headers {
                let lower = key.lowercased()
                // 压缩交给 URLSession 透明处理，和安卓端一致
                if lower == "accept-encoding" { continue }
                if lower == "user-agent" { hasUA = true }
                request.setValue("\(value)", forHTTPHeaderField: key)
            }
        }
        if !hasUA {
            request.setValue(SourceHeaders.uaPC, forHTTPHeaderField: "User-Agent")
        }
        if let body = opts["body"] as? String, method != "GET", method != "HEAD" {
            request.httpBody = body.data(using: .utf8)
        }

        session?.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            if let error {
                self.callback(id: id, status: 0, headers: "{}", body: "", error: error.localizedDescription)
                return
            }
            let http = response as? HTTPURLResponse
            var headers: [String: String] = [:]
            if let http {
                for (key, value) in http.allHeaderFields {
                    let name = String(describing: key)
                    if name.lowercased() == "set-cookie" { continue }
                    headers[name] = String(describing: value)
                }
                // 论坛登录一次下发多条 cookie，必须逐行带回，不能只合并成一行
                if let url = http.url {
                    let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
                    if !cookies.isEmpty {
                        headers["Set-Cookie"] = cookies
                            .map { "\($0.name)=\($0.value); Path=\($0.path)" }
                            .joined(separator: "\n")
                    }
                }
            }
            let headersJSON = (try? JSONSerialization.data(withJSONObject: headers))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            self.callback(id: id,
                          status: http?.statusCode ?? 0,
                          headers: headersJSON,
                          body: (data ?? Data()).base64EncodedString(),
                          error: nil)
        }.resume()
    }

    /// 交给内核自己处理 30x（与安卓端 setInstanceFollowRedirects(false) 一致）
    func urlSession(_ session: URLSession,
                    task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    private func callback(id: Int, status: Int, headers: String, body: String, error: String?) {
        let errorArg = error.map { jsQuote($0) } ?? "null"
        let js = "window.QidianEngine && window.QidianEngine.__httpDone(\(id),\(status),"
            + "\(jsQuote(headers)),\(jsQuote(body)),\(errorArg));"
        DispatchQueue.main.async { [weak self] in
            self?.web?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}

/// 歌曲下载：下载到 App 沙盒 Documents/QidianMusic，播放时由 /api/local-file 读流。
final class DownloadBridge {

    private let queue = DispatchQueue(label: "com.qidian.music.download")

    func baseDir() -> URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("QidianMusic", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return dir
    }

    private func sanitize(_ raw: String) -> String {
        let bad = CharacterSet(charactersIn: "\\/:*?\"<>|")
        return raw.components(separatedBy: bad).joined(separator: "_").trimmingCharacters(in: .whitespaces)
    }

    func start(taskId: String,
               url: String,
               source: String?,
               filename: String?,
               ext: String?,
               record: String?,
               folder: String?,
               web: WKWebView) {
        guard !taskId.isEmpty, let target = URL(string: url),
              let scheme = target.scheme, scheme.hasPrefix("http") else {
            notifyStatus(taskId, status: "error", extra: ["error": "下载地址无效"], web: web)
            return
        }

        let extName = (ext?.isEmpty == false) ? ext! : "mp3"
        let name = sanitize(filename?.isEmpty == false ? filename! : "song") + "." + extName
        let sub = sanitize(folder ?? "")
        let dir = sub.isEmpty ? baseDir() : baseDir().appendingPathComponent(sub, isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        let dest = dir.appendingPathComponent(name)

        var request = URLRequest(url: target)
        request.timeoutInterval = 60
        SourceHeaders.apply(to: &request, source: source)

        URLSession.shared.downloadTask(with: request) { [weak self] temp, response, error in
            guard let self else { return }
            if let error {
                self.notifyStatus(taskId, status: "error", extra: ["error": error.localizedDescription], web: web)
                self.toast("下载失败：\(error.localizedDescription)", web: web)
                return
            }
            guard let temp, let http = response as? HTTPURLResponse, http.statusCode < 400 else {
                self.notifyStatus(taskId, status: "error", extra: ["error": "取流失败"], web: web)
                self.toast("下载失败：取流失败", web: web)
                return
            }
            do {
                if FileManager.default.fileExists(atPath: dest.path) {
                    try? FileManager.default.removeItem(at: dest)
                }
                try FileManager.default.moveItem(at: temp, to: dest)

                var record0: [String: Any] = [:]
                if let record, let data = record.data(using: .utf8),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    record0 = obj
                }
                record0["uri"] = dest.absoluteString
                if let attrs = try? FileManager.default.attributesOfItem(atPath: dest.path),
                   let size = attrs[.size] as? NSNumber {
                    record0["size"] = size.intValue
                }
                let payload = (try? JSONSerialization.data(withJSONObject: record0))
                    .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"

                self.notifyStatus(taskId, status: "done", extra: ["uri": dest.absoluteString], web: web)
                self.run("window.__qdNativeDone && window.__qdNativeDone(\(jsQuote(payload)));", web: web)
            } catch {
                self.notifyStatus(taskId, status: "error", extra: ["error": error.localizedDescription], web: web)
                self.toast("下载失败：\(error.localizedDescription)", web: web)
            }
        }.resume()
    }

    func delete(uri: String) {
        guard let url = URL(string: uri), url.isFileURL else { return }
        try? FileManager.default.removeItem(at: url)
    }

    private func notifyStatus(_ taskId: String, status: String, extra: [String: String], web: WKWebView) {
        var payload: [String: Any] = ["status": status]
        for (key, value) in extra { payload[key] = value }
        let json = (try? JSONSerialization.data(withJSONObject: payload))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        run("window.__qdNativeStatus && window.__qdNativeStatus(\(jsQuote(taskId)),\(jsQuote(json)));", web: web)
    }

    private func toast(_ message: String, web: WKWebView) {
        run("window.U && window.U.toast && window.U.toast(\(jsQuote(message)));", web: web)
    }

    private func run(_ js: String, web: WKWebView) {
        DispatchQueue.main.async {
            web.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}
