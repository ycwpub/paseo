#if os(macOS)
import AppKit
import ScreenCaptureKit
import VideoToolbox
import CoreMedia
import PersonaDeviceCore

/// Public ScreenCaptureKit + VideoToolbox implementation. Sink is injected by Paseo.
@MainActor public final class ScreenCaptureSource: NSObject, SCStreamOutput, SCStreamDelegate {
    private let authority: ScreenAuthority
    private let sink: (ScreenPacket) throws -> Void
    private var stream: SCStream?
    private var encoder: VTCompressionSession?
    private var generation = 0
    private var number: UInt32 = 0
    private var inFlight = 0
    private var forceKeyframe = true
    private var sets: [Data] = []
    private var heartbeat: Task<Void, Never>?
    public private(set) var failure: String?
    public init(authority: ScreenAuthority, sink: @escaping (ScreenPacket) throws -> Void) { self.authority = authority; self.sink = sink }
    public func start(displayID: CGDirectDisplayID? = nil, windowID: CGWindowID? = nil, maxEdge: Int = 1600, fps: Int = 30, kbps: Int = 3000) async throws {
        try authority.require("screen.capture")
        guard CGPreflightScreenCaptureAccess() else { throw NativeFailure("permission_denied", "Enable Screen Recording in System Settings") }
        guard (64...4096).contains(maxEdge), (1...60).contains(fps), (128...20000).contains(kbps) else { throw NativeFailure("invalid_request", "Invalid video settings") }
        await stop(); let gen = generation
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let filter: SCContentFilter
        let width: Int; let height: Int; let display: Int
        if let windowID {
            guard let window = content.windows.first(where: { $0.windowID == windowID }) else { throw NativeFailure("unavailable", "Window disappeared") }
            filter = SCContentFilter(desktopIndependentWindow: window); width = Int(window.frame.width); height = Int(window.frame.height); display = 0
        } else {
            guard let row = content.displays.first(where: { $0.displayID == (displayID ?? CGMainDisplayID()) }) else { throw NativeFailure("unavailable", "Display disconnected") }
            filter = SCContentFilter(display: row, excludingWindows: []); width = row.width; height = row.height; display = Int(row.displayID)
        }
        try authority.require("screen.capture")
        guard gen == generation, width > 0, height > 0 else { throw NativeFailure("unavailable", "Capture start superseded") }
        let scale = min(1, Double(maxEdge) / Double(max(width, height)))
        let config = SCStreamConfiguration()
        config.width = max(2, Int(Double(width) * scale) / 2 * 2); config.height = max(2, Int(Double(height) * scale) / 2 * 2)
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps)); config.queueDepth = 3
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange; config.showsCursor = true
        var compression: VTCompressionSession?
        try status(VTCompressionSessionCreate(allocator: nil, width: Int32(config.width), height: Int32(config.height), codecType: kCMVideoCodecType_H264, encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &compression))
        guard let compression else { throw NativeFailure("native_error", "VideoToolbox encoder absent") }
        encoder = compression
        do {
            try status(VTSessionSetProperty(compression, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue))
            try status(VTSessionSetProperty(compression, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse))
            try status(VTSessionSetProperty(compression, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: kbps * 1000)))
            try status(VTSessionSetProperty(compression, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * 2)))
            try status(VTCompressionSessionPrepareToEncodeFrames(compression))
            let next = SCStream(filter: filter, configuration: config, delegate: self)
            try next.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main); stream = next
            struct Hello: Encodable { let version = 1; let codec = "h264"; let display: Int; let width: Int; let height: Int; let encoder = "VideoToolbox" }
            try sink(.init(kind: 1, body: JSONEncoder().encode(Hello(display: display, width: config.width, height: config.height))))
            try await next.startCapture()
            guard gen == generation else { throw NativeFailure("unavailable", "Capture cancelled") }
            try authority.require("screen.capture")
            heartbeat = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
                    guard let self, gen == self.generation else { return }
                    do {
                        try self.authority.require("screen.capture")
                        try self.sink(.init(kind: 4, body: Data("{\"last\":\(self.number)}".utf8)))
                    } catch { self.failure = error.localizedDescription; await self.stop(); return }
                }
            }
        } catch { if gen == generation { await stop() }; throw error }
    }
    public func requestKeyframe() throws { try authority.require("screen.capture"); forceKeyframe = true }
    public func stop() async {
        generation += 1; heartbeat?.cancel(); heartbeat = nil
        let old = stream; stream = nil
        if let encoder { VTCompressionSessionInvalidate(encoder) }; encoder = nil
        sets = []; inFlight = 0; forceKeyframe = true
        try? await old?.stopCapture()
    }
    public nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid, let image = sampleBuffer.imageBuffer else { return }
        Task { @MainActor in
            guard self.stream === stream else { return }
            self.encode(image, time: sampleBuffer.presentationTimeStamp)
        }
    }
    public nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor in
            guard self.stream === stream else { return }
            self.failure = error.localizedDescription; await self.stop()
        }
    }
    private func encode(_ image: CVPixelBuffer, time: CMTime) {
        guard let encoder, inFlight < 2 else { return }
        do { try authority.require("screen.capture") } catch { Task { failure = error.localizedDescription; await stop() }; return }
        let gen = generation; let micros = UInt64(max(0, CMTimeGetSeconds(time) * 1_000_000))
        let properties = forceKeyframe ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        forceKeyframe = false; inFlight += 1
        let result = VTCompressionSessionEncodeFrame(encoder, imageBuffer: image, presentationTimeStamp: time, duration: .invalid, frameProperties: properties, infoFlagsOut: nil) { [weak self] status, _, sample in
            Task { @MainActor in
                guard let self, gen == self.generation else { return }
                self.inFlight -= 1
                do { try self.status(status); guard let sample else { throw NativeFailure("native_error", "Encoder dropped frame") }; try self.emit(sample, micros: micros) }
                catch { self.failure = error.localizedDescription; await self.stop() }
            }
        }
        if result != noErr { inFlight -= 1; Task { failure = "VideoToolbox encode failed: \(result)"; await stop() } }
    }
    private func emit(_ sample: CMSampleBuffer, micros: UInt64) throws {
        try authority.require("screen.capture")
        guard let format = sample.formatDescription, let block = sample.dataBuffer else { throw NativeFailure("native_error", "Encoder sample missing") }
        var next: [Data] = []
        for index in 0..<2 {
            var ptr: UnsafePointer<UInt8>?; var size = 0; var count = 0; var header: Int32 = 0
            try status(CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &header))
            guard let ptr, header == 4 else { throw NativeFailure("native_error", "Unsupported H264 NAL format") }; next.append(Data(bytes: ptr, count: size))
        }
        if next != sets { try sink(.format(next)); sets = next }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let key = attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool != true
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0, length <= ScreenPacketParser.limit - 14 else { throw NativeFailure("native_error", "Encoded frame too large") }
        var bytes = Data(count: length)
        try bytes.withUnsafeMutableBytes { raw in try status(CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: raw.baseAddress!)) }
        guard number < UInt32.max else { throw NativeFailure("unavailable", "Video frame sequence exhausted") }; number += 1
        try sink(.frame(number: number, captureMicros: micros, keyframe: key, sample: bytes))
    }
    private func status(_ code: OSStatus) throws { guard code == noErr else { throw NativeFailure("native_error", "VideoToolbox status \(code)") } }
}
#endif
