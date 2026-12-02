import Foundation
import Network

/// 把 Swift 字符串安全地嵌进 JS 表达式（JSON 序列化后去掉外层方括号）
func jsQuote(_ value: String) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: [value], options: []),
          let text = String(data: data, encoding: .utf8), text.count >= 2 else {
        return "\"\""
    }
    return String(text.dropFirst().dropLast())
}

func httpStatusText(_ code: Int) -> String {
    switch code {
    case 200: return "OK"
    case 206: return "Partial Content"
    case 302: return "Found"
    case 400: return "Bad Request"
    case 404: return "Not Found"
    case 416: return "Range Not Satisfiable"
    case 502: return "Bad Gateway"
    default: return code >= 200 && code < 300 ? "OK" : "Error"
    }
}

/// 各音源的防盗链请求头（与安卓端 MainActivity.applySourceHeaders 保持一致）
enum SourceHeaders {
    static let uaPC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        + "(KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
    static let uaMobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) "
        + "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1"

    static func apply(to request: inout URLRequest, source: String?) {
        var referer: String?
        var agent = uaPC
        switch source ?? "" {
        case "netease": referer = "http://music.163.com/"
        case "qq": referer = "https://y.qq.com/"
        case "kugou":
            referer = "http://m.kugou.com"
            agent = uaMobile
        case "kuwo": referer = "https://www.kuwo.cn/"
        case "migu":
            referer = "https://music.migu.cn/"
            agent = "Android_migu/7.41.13 okhttp/3.12.13"
        case "qianqian": referer = "https://music.91q.com/player"
        case "soda": referer = "https://www.qishui.com/"
        case "bilibili": referer = "https://www.bilibili.com/"
        default: break
        }
        request.setValue(agent, forHTTPHeaderField: "User-Agent")
        if let referer {
            request.setValue(referer, forHTTPHeaderField: "Referer")
        }
    }
}

/// 极简本地 HTTP 服务。
///
/// iOS 上不能让 WKWebView 直接 file:// 打开页面：那样没有正常的 origin，
/// localStorage 与媒体请求都会出问题。这里在 127.0.0.1 起一个随机端口的服务，
/// 页面、音频转发、封面转发全部由它响应，行为和安卓端 shouldInterceptRequest 完全一致。
final class LocalServer {

    static let shared = LocalServer()

    private let queue = DispatchQueue(label: "com.qidian.music.server", qos: .userInitiated)
    private var listener: NWListener?
    private(set) var port: UInt16 = 0

    let webRoot: URL

    private init() {
        webRoot = Bundle.main.bundleURL.appendingPathComponent("web", isDirectory: true)
    }

    // MARK: - 启动

    /// 端口必须尽量固定：WKWebView 的 localStorage 按「协议+主机+端口」隔离，
    /// 每次启动换端口等于换了一个站点，歌单、下载记录都会读不到。
    static let preferredPorts: [UInt16] = [47651, 47652, 47653, 47654, 47655]

    func start(preferredPorts ports: [UInt16] = LocalServer.preferredPorts) throws {
        var lastError: Error?

        for candidate in ports {
            do {
                try startListener(port: candidate, loopbackOnly: true)
                return
            } catch {
                lastError = error
            }
        }
        // 固定端口全被占用：退到随机端口，先保证能启动
        for loopbackOnly in [true, false] {
            do {
                try startListener(port: 0, loopbackOnly: loopbackOnly)
                return
            } catch {
                lastError = error
            }
        }
        throw lastError ?? NSError(domain: "qidian.server", code: 1,
                                   userInfo: [NSLocalizedDescriptionKey: "本地服务未能就绪"])
    }

    private func startListener(port preferred: UInt16, loopbackOnly: Bool) throws {
        port = 0
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        if loopbackOnly {
            let endpointPort = NWEndpoint.Port(rawValue: preferred) ?? .any
            params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: endpointPort)
        }

        let listener = try NWListener(using: params)
        self.listener = listener

        let sem = DispatchSemaphore(value: 0)
        var failure: Error?
        var ready = false

        listener.stateUpdateHandler = { [weak self, weak listener] state in
            switch state {
            case .ready:
                if let raw = listener?.port?.rawValue {
                    self?.port = raw
                }
                ready = true
                sem.signal()
            case .failed(let error):
                failure = error
                sem.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: queue)
        _ = sem.wait(timeout: .now() + 8)

        guard ready, port > 0 else {
            listener.cancel()
            self.listener = nil
            throw failure ?? NSError(domain: "qidian.server", code: 2,
                                     userInfo: [NSLocalizedDescriptionKey: "本地服务未能就绪"])
        }
    }

    /// 只服务本机页面，避免在局域网里变成一个开放代理
    private func isLoopbackPeer(_ connection: NWConnection) -> Bool {
        switch connection.endpoint {
        case .hostPort(let host, _):
            switch host {
            case .ipv4(let address): return address == .loopback
            case .ipv6(let address): return address.isLoopback
            default: return false
            }
        default:
            return false
        }
    }

    // MARK: - 连接

    private func accept(_ connection: NWConnection) {
        guard isLoopbackPeer(connection) else {
            connection.cancel()
            return
        }
        connection.stateUpdateHandler = { state in
            if case .failed = state { connection.cancel() }
        }
        connection.start(queue: queue)
        readHead(connection, buffer: Data())
    }

    private struct Request {
        let method: String
        let path: String
        let query: [String: String]
        let headers: [String: String]
    }

    private func readHead(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 32 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { connection.cancel(); return }
            var buf = buffer
            if let data { buf.append(data) }

            if let sep = buf.range(of: Data([13, 10, 13, 10])) {
                let head = buf.subdata(in: 0..<sep.lowerBound)
                self.route(connection, head: head)
                return
            }
            if error != nil || isComplete || buf.count > 512 * 1024 {
                connection.cancel()
                return
            }
            self.readHead(connection, buffer: buf)
        }
    }

    private func parse(_ data: Data) -> Request? {
        guard let text = String(data: data, encoding: .utf8) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        guard parts.count >= 2 else { return nil }

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let idx = line.firstIndex(of: ":") else { continue }
            let key = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)
            headers[key] = value
        }

        let target = parts[1]
        var path = target
        var query: [String: String] = [:]
        if let qi = target.firstIndex(of: "?") {
            path = String(target[..<qi])
            let rawQuery = String(target[target.index(after: qi)...])
            for pair in rawQuery.split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                let key = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                let raw = kv.count > 1 ? String(kv[1]) : ""
                query[key] = raw.removingPercentEncoding ?? raw
            }
        }
        return Request(method: parts[0].uppercased(),
                       path: path.removingPercentEncoding ?? path,
                       query: query,
                       headers: headers)
    }

    private func route(_ connection: NWConnection, head: Data) {
        guard let request = parse(head) else {
            respond(connection, status: 400, text: "{\"error\":\"bad request\"}")
            return
        }
        switch request.path {
        case "/api/stream":
            proxyAudio(connection, request)
        case "/api/img":
            proxyImage(connection, request)
        case "/api/local-file":
            serveLocalFile(connection, request)
        default:
            if request.path.hasPrefix("/api/") {
                respond(connection, status: 404, text: "{\"error\":\"unhandled api\"}")
            } else {
                serveAsset(connection, request)
            }
        }
    }

    // MARK: - 静态资源

    private func serveAsset(_ connection: NWConnection, _ request: Request) {
        var relative = request.path
        if relative.isEmpty || relative == "/" { relative = "/index.html" }
        let cleaned = relative.replacingOccurrences(of: "..", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let fileURL = webRoot.appendingPathComponent(cleaned)

        guard let data = try? Data(contentsOf: fileURL) else {
            respond(connection, status: 404, text: "{\"error\":\"asset missing: \(cleaned)\"}")
            return
        }
        let headers = [
            "Content-Type": LocalServer.mime(for: fileURL.pathExtension),
            "Cache-Control": "no-store",
        ]
        respond(connection, status: 200, headers: headers, body: data, method: request.method)
    }

    static func mime(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "mp3": return "audio/mpeg"
        case "flac": return "audio/flac"
        case "m4a", "mp4": return "audio/mp4"
        case "wav": return "audio/wav"
        default: return "application/octet-stream"
        }
    }

    // MARK: - 音频转发（带 Range，进度条才能拖动）

    private func proxyAudio(_ connection: NWConnection, _ request: Request) {
        guard let raw = request.query["u"], let url = URL(string: raw),
              let scheme = url.scheme, scheme.hasPrefix("http") else {
            respond(connection, status: 400, text: "{\"error\":\"bad proxy target\"}")
            return
        }
        let stream = RemoteStream(connection: connection,
                                  url: url,
                                  source: request.query["source"],
                                  range: request.headers["range"])
        stream.start()
    }

    // MARK: - 封面转发

    private func proxyImage(_ connection: NWConnection, _ request: Request) {
        guard let raw = request.query["url"], let url = URL(string: raw),
              let scheme = url.scheme, scheme.hasPrefix("http") else {
            respond(connection, status: 400, text: "{\"error\":\"bad img target\"}")
            return
        }
        fetchImage(connection, url: url, source: request.query["source"], retryHTTPS: true)
    }

    private func fetchImage(_ connection: NWConnection, url: URL, source: String?, retryHTTPS: Bool) {
        var req = URLRequest(url: url)
        req.timeoutInterval = 20
        SourceHeaders.apply(to: &req, source: source)

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard let self else { return }
            guard let data, error == nil, !data.isEmpty else {
                // 图床在 http 上偶发被系统拦掉：原样升到 https 再试一次，
                // 网易 / QQ / 酷狗 / 咪咕的图床都支持 https
                if retryHTTPS, url.scheme == "http",
                   let https = URL(string: url.absoluteString.replacingOccurrences(of: "http://", with: "https://")) {
                    self.fetchImage(connection, url: https, source: source, retryHTTPS: false)
                    return
                }
                self.respond(connection, status: 502, text: "{\"error\":\"image fetch failed\"}")
                return
            }
            var type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? "image/jpeg"
            if type.isEmpty || type.hasPrefix("text/") { type = "image/jpeg" }
            self.respond(connection, status: 200,
                         headers: ["Content-Type": type, "Cache-Control": "no-store"],
                         body: data)
        }.resume()
    }

    // MARK: - 本地下载文件

    private func serveLocalFile(_ connection: NWConnection, _ request: Request) {
        guard let raw = request.query["uri"], !raw.isEmpty, let url = URL(string: raw) else {
            respond(connection, status: 400, text: "{\"error\":\"bad uri\"}")
            return
        }
        let path = url.path.isEmpty ? raw : url.path
        let fileURL = URL(fileURLWithPath: path)

        guard let handle = try? FileHandle(forReadingFrom: fileURL) else {
            respond(connection, status: 404, text: "{\"error\":\"file missing\"}")
            return
        }
        defer { try? handle.close() }

        let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path)
        let total = (attrs?[.size] as? NSNumber)?.intValue ?? 0
        var start = 0
        var end = max(total - 1, 0)
        var partial = false

        if let range = request.headers["range"], range.hasPrefix("bytes=") {
            let spec = range.replacingOccurrences(of: "bytes=", with: "")
                .split(separator: "-", omittingEmptySubsequences: false)
            if let first = spec.first, let value = Int(first) {
                start = value
                partial = true
            }
            if spec.count > 1, let value = Int(spec[1]) {
                end = min(end, value)
            }
        }
        guard total > 0, start < total, end >= start else {
            respond(connection, status: 416, text: "{\"error\":\"bad range\"}")
            return
        }

        let length = end - start + 1
        try? handle.seek(toOffset: UInt64(start))
        let data = (try? handle.read(upToCount: length)) ?? Data()

        var headers: [String: String] = [
            "Content-Type": LocalServer.mime(for: fileURL.pathExtension),
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
        ]
        if partial {
            headers["Content-Range"] = "bytes \(start)-\(end)/\(total)"
        }
        respond(connection, status: partial ? 206 : 200,
                headers: headers, body: data, method: request.method)
    }

    // MARK: - 响应

    func respond(_ connection: NWConnection,
                 status: Int,
                 headers: [String: String] = [:],
                 body: Data = Data(),
                 method: String = "GET") {
        var all = headers
        all["Content-Length"] = String(body.count)
        all["Connection"] = "close"
        all["Access-Control-Allow-Origin"] = "*"

        var head = "HTTP/1.1 \(status) \(httpStatusText(status))\r\n"
        for (key, value) in all {
            head += "\(key): \(value)\r\n"
        }
        head += "\r\n"

        var out = Data(head.utf8)
        if method != "HEAD" { out.append(body) }

        connection.send(content: out, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func respond(_ connection: NWConnection, status: Int, text: String) {
        var headers = ["Content-Type": "application/json; charset=utf-8"]
        headers["Connection"] = "close"
        let body = Data(text.utf8)
        headers["Content-Length"] = String(body.count)
        var head = "HTTP/1.1 \(status) \(httpStatusText(status))\r\n"
        for (key, value) in headers {
            head += "\(key): \(value)\r\n"
        }
        head += "\r\n"
        var out = Data(head.utf8)
        out.append(body)
        connection.send(content: out, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }
}

/// 把远端音频边下边转给 WebView，透传 200/206 与 Content-Range。
final class RemoteStream: NSObject, URLSessionDataDelegate {

    private let connection: NWConnection
    private let url: URL
    private let source: String?
    private let range: String?

    private let queue = DispatchQueue(label: "com.qidian.music.stream")
    private var session: URLSession?
    private var pending: [Data] = []
    private var sending = false
    private var headSent = false
    private var upstreamDone = false
    private var closed = false

    init(connection: NWConnection, url: URL, source: String?, range: String?) {
        self.connection = connection
        self.url = url
        self.source = source
        self.range = range
        super.init()
    }

    func start() {
        var request = URLRequest(url: url)
        request.timeoutInterval = 30
        SourceHeaders.apply(to: &request, source: source)
        if let range, !range.isEmpty {
            request.setValue(range, forHTTPHeaderField: "Range")
        }

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 600
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.session = session
        session.dataTask(with: request).resume()
    }

    // MARK: URLSessionDataDelegate

    func urlSession(_ session: URLSession,
                    dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            fail("响应异常")
            return
        }
        if http.statusCode >= 400 {
            completionHandler(.cancel)
            fail("取流失败 \(http.statusCode)")
            return
        }

        var headers: [String: String] = [:]
        headers["Content-Type"] = http.value(forHTTPHeaderField: "Content-Type") ?? "audio/mpeg"
        headers["Cache-Control"] = "no-store"
        headers["Accept-Ranges"] = "bytes"
        headers["Connection"] = "close"
        headers["Access-Control-Allow-Origin"] = "*"
        if let length = http.value(forHTTPHeaderField: "Content-Length") {
            headers["Content-Length"] = length
        }
        if let contentRange = http.value(forHTTPHeaderField: "Content-Range") {
            headers["Content-Range"] = contentRange
        }
        sendHead(status: http.statusCode == 206 ? 206 : 200, headers: headers)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        enqueue(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error, !headSent {
            fail("取流失败：\(error.localizedDescription)")
            return
        }
        upstreamDone = true
        pump()
    }

    // MARK: 发送

    private func sendHead(status: Int, headers: [String: String]) {
        var text = "HTTP/1.1 \(status) \(httpStatusText(status))\r\n"
        for (key, value) in headers {
            text += "\(key): \(value)\r\n"
        }
        text += "\r\n"
        headSent = true
        connection.send(content: Data(text.utf8), completion: .contentProcessed { _ in })
    }

    private func enqueue(_ data: Data) {
        queue.async {
            self.pending.append(data)
            self.pump()
        }
    }

    private func pump() {
        queue.async {
            guard !self.closed else { return }
            if self.sending { return }
            if self.pending.isEmpty {
                if self.upstreamDone { self.close() }
                return
            }
            self.sending = true
            let chunk = self.pending.removeFirst()
            self.connection.send(content: chunk, completion: .contentProcessed { error in
                self.queue.async {
                    self.sending = false
                    if error != nil {
                        self.close()
                    } else {
                        self.pump()
                    }
                }
            })
        }
    }

    private func close() {
        guard !closed else { return }
        closed = true
        session?.finishTasksAndInvalidate()
        connection.send(content: nil, contentContext: .defaultMessage, isComplete: true,
                        completion: .contentProcessed { _ in
            self.connection.cancel()
        })
    }

    private func fail(_ message: String) {
        guard !headSent else { close(); return }
        let safe = message.replacingOccurrences(of: "\"", with: "'")
        let body = Data("{\"error\":\"\(safe)\"}".utf8)
        var head = "HTTP/1.1 502 Bad Gateway\r\n"
        head += "Content-Type: application/json; charset=utf-8\r\n"
        head += "Content-Length: \(body.count)\r\n"
        head += "Connection: close\r\n\r\n"
        headSent = true
        var out = Data(head.utf8)
        out.append(body)
        connection.send(content: out, completion: .contentProcessed { _ in
            self.connection.cancel()
        })
    }
}
