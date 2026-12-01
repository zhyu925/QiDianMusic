import Foundation
import AVFoundation

/// 后台保活。
///
/// WKWebView 里的 <audio> 一旦 App 退到后台，WebKit 有可能把媒体渲染挂起，
/// 表现为「锁屏几秒后音乐停住」。这里用一路音量为 0 的静音循环把音频会话顶住，
/// 会话一直活着，WebView 的音频就能继续渲染。这是 iOS 上播放类 WebView 应用的通用做法。
final class AudioKeeper {

    static let shared = AudioKeeper()

    private var player: AVAudioPlayer?

    private init() {}

    func start() {
        if player?.isPlaying == true { return }
        if player == nil {
            guard let data = AudioKeeper.silentWav(seconds: 1.0) else { return }
            player = try? AVAudioPlayer(data: data)
            player?.numberOfLoops = -1
            player?.volume = 0
            player?.prepareToPlay()
        }
        player?.play()
    }

    func stop() {
        player?.stop()
        player = nil
    }

    /// 生成一段 8kHz / 单声道 / 16bit 的静音 WAV，省得往包里塞音频文件
    private static func silentWav(seconds: Double) -> Data? {
        let sampleRate = 8000
        let channels = 1
        let bits = 16
        let frames = Int(Double(sampleRate) * seconds)
        let dataSize = frames * channels * bits / 8

        var data = Data()
        func append(_ value: UInt32) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        func append16(_ value: UInt16) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }

        data.append(contentsOf: Array("RIFF".utf8))
        append(UInt32(36 + dataSize))
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8))
        append(UInt32(16))
        append16(1)                                   // PCM
        append16(UInt16(channels))
        append(UInt32(sampleRate))
        append(UInt32(sampleRate * channels * bits / 8))  // byte rate
        append16(UInt16(channels * bits / 8))         // block align
        append16(UInt16(bits))
        data.append(contentsOf: Array("data".utf8))
        append(UInt32(dataSize))
        data.append(Data(repeating: 0, count: dataSize))
        return data
    }
}
