import Foundation
import Combine
#if canImport(AVFAudio) || canImport(AVFoundation)
import AVFAudio
#endif

/// A bidirectional native voice frame: 16 kHz mono signed PCM16, exactly the bytes
/// the microphone produced or the speaker should play. Framing/transport belongs to
/// the parent; this type only carries the media.
public struct VoiceFrame: Sendable {
    public let bytes: Data
    public init(bytes: Data) { self.bytes = bytes }
}

#if canImport(AVFAudio) || canImport(AVFoundation)
/// Real microphone capture and speaker playback via AVAudioEngine. It does not own
/// the audio session category on iOS (LiveCommunicationKit or the parent does); it
/// only moves PCM16 frames between the hardware and the injected transport.
@MainActor public final class VoiceAudioEngine {
    public private(set) var running = false
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var captureFormat: AVAudioFormat?
    public var onMicFrame: ((Data) -> Void)?

    public init() {}

    /// Starts the microphone (16 kHz mono Int16) and the player. Throws when the
    /// hardware or permission is absent; the caller must not report voice ready.
    public func start() throws {
        guard !running else { return }
        #if os(iOS)
        guard AVAudioApplication.shared.recordPermission == .granted else { throw SurfaceFailure("permission_denied", "Microphone permission is not granted") }
        #endif
        let input = engine.inputNode
        guard input.inputFormat(forBus: 0).sampleRate > 0 else { throw SurfaceFailure("unavailable", "No microphone input available") }
        let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)
            ?? AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
        captureFormat = format
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self, self.running else { return }
            guard let channel = buffer.int16ChannelData?[0] else { return }
            let count = Int(buffer.frameLength)
            let bytes = Data(bytes: channel, count: count * 2)
            self.onMicFrame?(bytes)
        }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        engine.prepare()
        try engine.start()
        player.play()
        running = true
    }
    public func play(_ frame: VoiceFrame) {
        guard running, let format = captureFormat, !frame.bytes.isEmpty else { return }
        let samples = frame.bytes.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples)) else { return }
        buffer.frameLength = AVAudioFrameCount(samples)
        frame.bytes.withUnsafeBytes { raw in
            guard let src = raw.bindMemory(to: Int16.self).baseAddress, let dst = buffer.int16ChannelData?[0] else { return }
            dst.update(from: src, count: samples)
        }
        player.scheduleBuffer(buffer)
    }
    public func stop() {
        guard running else { return }
        running = false
        player.stop()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        captureFormat = nil
    }
    public static func requestPermission() async -> Bool {
        #if os(iOS) || os(macOS)
        return await AVAudioApplication.requestRecordPermission()
        #else
        return false
        #endif
    }
}
#endif

/// Binds the microphone/playback engine to a parent voice frame transport. Without
/// a transport there is no audio path, and `start` returns unsupported instead of
/// pretending a conversation is connected.
@MainActor public final class NativeVoiceSession: ObservableObject {
    @Published public private(set) var running = false
    public let transport: any PaseoNativeVoiceTransport
    #if canImport(AVFAudio) || canImport(AVFoundation)
    private var engine: VoiceAudioEngine?
    #endif

    public init(transport: any PaseoNativeVoiceTransport) {
        self.transport = transport
        self.transport.onVoiceFrame = { [weak self] _, bytes in
            Task { @MainActor in
                #if canImport(AVFAudio) || canImport(AVFoundation)
                self?.engine?.play(VoiceFrame(bytes: bytes))
                #endif
            }
        }
    }

    public func start(key: SessionKey) async throws {
        guard transport.supportsFrames else { throw SurfaceFailure("unsupported", "No native voice frame channel is bound to this session") }
        #if canImport(AVFAudio) || canImport(AVFoundation)
        guard !running else { return }
        let engine = VoiceAudioEngine()
        engine.onMicFrame = { [weak self] bytes in
            do { try self?.transport.enqueueVoiceFrame(key: key, bytes: bytes) } catch {}
        }
        try engine.start()
        self.engine = engine
        running = true
        #else
        throw SurfaceFailure("unsupported", "Native voice audio is unavailable on this target")
        #endif
    }
    public func stop() async {
        guard running else { return }
        #if canImport(AVFAudio) || canImport(AVFoundation)
        engine?.stop(); engine = nil
        #endif
        running = false
    }
}
