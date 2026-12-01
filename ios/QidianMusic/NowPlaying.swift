import Foundation
import MediaPlayer
import UIKit
import WebKit

/// 锁屏 / 控制中心 / 耳机线控。
/// 页面每 4 秒推一次状态（vm 里的 mobile.js、native-live.js 负责），这里翻译成 Now Playing。
final class NowPlaying {

    static let shared = NowPlaying()

    private weak var web: WKWebView?
    private var artworkCache: [String: MPMediaItemArtwork] = [:]

    private init() {
        setupRemote()
    }

    func update(json: String, web: WKWebView) {
        self.web = web
        guard let data = json.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }

        let title = object["title"] as? String ?? ""
        let artist = object["artist"] as? String ?? ""
        let cover = object["cover"] as? String ?? ""
        let source = object["source"] as? String ?? ""
        let playing = object["playing"] as? Bool ?? false
        let position = object["position"] as? Double ?? 0
        let duration = object["duration"] as? Double ?? 0

        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title.isEmpty ? "奇点音乐" : title,
            MPMediaItemPropertyArtist: artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, position),
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        if duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        if let artwork = artworkCache[cover] {
            info[MPMediaItemPropertyArtwork] = artwork
        } else if !cover.isEmpty {
            loadArtwork(cover, source: source) { [weak self] artwork in
                guard let self, let artwork else { return }
                self.artworkCache[cover] = artwork
                var current = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
                current[MPMediaItemPropertyArtwork] = artwork
                MPNowPlayingInfoCenter.default().nowPlayingInfo = current
            }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        if #available(iOS 13.0, *) {
            MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
        }
        // 播放中用静音循环顶住音频会话，避免退到后台被 WebKit 挂起
        if playing {
            AudioKeeper.shared.start()
        } else {
            AudioKeeper.shared.stop()
        }
    }

    func stop() {
        AudioKeeper.shared.stop()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        if #available(iOS 13.0, *) {
            MPNowPlayingInfoCenter.default().playbackState = .stopped
        }
    }

    // MARK: - 私有

    private func loadArtwork(_ urlString: String, source: String, completion: @escaping (MPMediaItemArtwork?) -> Void) {
        guard let url = URL(string: urlString), let scheme = url.scheme, scheme.hasPrefix("http") else {
            completion(nil)
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 15
        SourceHeaders.apply(to: &request, source: source)
        URLSession.shared.dataTask(with: request) { data, _, _ in
            guard let data, let image = UIImage(data: data) else {
                DispatchQueue.main.async { completion(nil) }
                return
            }
            let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            DispatchQueue.main.async { completion(artwork) }
        }.resume()
    }

    private func setupRemote() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = true
        center.pauseCommand.isEnabled = true
        center.togglePlayPauseCommand.isEnabled = true
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true
        center.changePlaybackPositionCommand.isEnabled = true

        center.playCommand.addTarget { [weak self] _ in
            self?.send("play")
            return MPRemoteCommandHandlerStatus.success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.send("pause")
            return MPRemoteCommandHandlerStatus.success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.send("toggle")
            return MPRemoteCommandHandlerStatus.success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.send("next")
            return MPRemoteCommandHandlerStatus.success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.send("prev")
            return MPRemoteCommandHandlerStatus.success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else {
                return MPRemoteCommandHandlerStatus.commandFailed
            }
            self?.seek(event.positionTime)
            return MPRemoteCommandHandlerStatus.success
        }
    }

    private func send(_ command: String) {
        DispatchQueue.main.async { [weak self] in
            self?.web?.evaluateJavaScript(
                "window.__qdMediaCmd && window.__qdMediaCmd(\(jsQuote(command)));",
                completionHandler: nil)
        }
    }

    private func seek(_ time: TimeInterval) {
        DispatchQueue.main.async { [weak self] in
            self?.web?.evaluateJavaScript(
                "window.__qdSeekTo && window.__qdSeekTo(\(time));",
                completionHandler: nil)
        }
    }
}
