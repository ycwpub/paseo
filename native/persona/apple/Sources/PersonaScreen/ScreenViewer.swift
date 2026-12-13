#if os(macOS)
import AVFoundation
import AppKit
import CoreMedia
import SwiftUI
import VideoToolbox
import PersonaDeviceCore

/// Decodes the version-1 length/type framed H264 packets (`ScreenPacketParser`)
/// into displayable frames through `AVSampleBufferDisplayLayer`. This is the
/// production receiving viewer for `ScreenCaptureSource` / `MacPhoneBridge`.
@MainActor public final class ScreenVideoDecoder {
    public let layer = AVSampleBufferDisplayLayer()
    private var parser = ScreenPacketParser()
    private var format: CMFormatDescription?
    public init() {
        layer.videoGravity = .resizeAspect
        layer.controlTimebase = nil
    }
    public func ingest(_ bytes: Data) throws {
        let packets = try parser.push(bytes)
        for packet in packets {
            switch packet.kind {
            case 2:
                let sets = try Self.parameterSets(packet.body)
                guard !sets.isEmpty else { continue }
                format = try Self.formatDescription(sets)
                layer.flush()
            case 3:
                guard let format else { continue }
                let frame = try packet.videoFrame()
                let sample = try Self.sampleBuffer(nal: frame.sample, format: format, micros: frame.captureMicros)
                layer.enqueue(sample)
            default:
                continue
            }
        }
    }
    public func stop() { layer.flush(); format = nil; parser = ScreenPacketParser() }

    /// `body` of a kind-2 packet: `[count:UInt8][u16 length + bytes]...`.
    private static func parameterSets(_ body: Data) throws -> [Data] {
        let bytes = Array(body)
        guard !bytes.isEmpty else { return [] }
        var index = 1
        var sets: [Data] = []
        for _ in 0..<Int(bytes[0]) {
            guard index + 2 <= bytes.count else { throw NativeFailure("invalid_request", "Truncated video parameter sets") }
            let length = (Int(bytes[index]) << 8) | Int(bytes[index + 1])
            index += 2
            guard index + length <= bytes.count else { throw NativeFailure("invalid_request", "Truncated video parameter set") }
            sets.append(Data(bytes[index..<(index + length)]))
            index += length
        }
        return sets
    }
    private static func formatDescription(_ sets: [Data]) throws -> CMFormatDescription {
        let retained = sets.map { $0 as NSData }
        var pointers = retained.map { $0.bytes.assumingMemoryBound(to: UInt8.self) }
        var sizes = sets.map { $0.count }
        var format: CMFormatDescription?
        let status = CMVideoFormatDescriptionCreateFromH264ParameterSets(
            allocator: kCFAllocatorDefault,
            parameterSetCount: pointers.count,
            parameterSetPointers: &pointers,
            parameterSetSizes: &sizes,
            nalUnitHeaderLength: 4,
            formatDescriptionOut: &format)
        guard status == noErr, let format else { throw NativeFailure("native_error", "H264 format description failed: \(status)") }
        return format
    }
    private static func sampleBuffer(nal: Data, format: CMFormatDescription, micros: UInt64) throws -> CMSampleBuffer {
        var big = CFSwapInt32HostToBig(UInt32(nal.count))
        var block: CMBlockBuffer?
        var status = CMBlockBufferCreateWithMemoryBlock(
            allocator: kCFAllocatorDefault,
            memoryBlock: nil,
            blockLength: nal.count + 4,
            blockAllocator: kCFAllocatorDefault,
            customBlockSource: nil,
            offsetToData: 0,
            dataLength: nal.count + 4,
            flags: 0,
            blockBufferOut: &block)
        guard status == noErr, let block else { throw NativeFailure("native_error", "Video block buffer failed: \(status)") }
        withUnsafeBytes(of: &big) { raw in
            _ = CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: 4)
        }
        nal.withUnsafeBytes { raw in
            _ = CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: block, offsetIntoDestination: 4, dataLength: nal.count)
        }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: Int64(micros), timescale: 1_000_000), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        status = CMSampleBufferCreateReady(
            allocator: kCFAllocatorDefault,
            dataBuffer: block,
            formatDescription: format,
            sampleCount: 1,
            sampleTimingEntryCount: 1,
            sampleTimingArray: &timing,
            sampleSizeEntryCount: 0,
            sampleSizeArray: nil,
            sampleBufferOut: &sample)
        guard status == noErr, let sample else { throw NativeFailure("native_error", "Video sample buffer failed: \(status)") }
        return sample
    }
}

/// A layer-backed NSView hosting the decoder's display layer.
public final class ScreenVideoNSView: NSView {
    private let decoder: ScreenVideoDecoder
    public init(decoder: ScreenVideoDecoder) {
        self.decoder = decoder
        super.init(frame: .zero)
        wantsLayer = true
        layer?.addSublayer(decoder.layer)
    }
    public required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    public override func layout() {
        super.layout()
        decoder.layer.frame = bounds
    }
}

/// SwiftUI wrapper for the remote-screen viewer.
public struct ScreenVideoView: NSViewRepresentable {
    private let decoder: ScreenVideoDecoder
    public init(decoder: ScreenVideoDecoder) { self.decoder = decoder }
    public func makeNSView(context: Context) -> ScreenVideoNSView { ScreenVideoNSView(decoder: decoder) }
    public func updateNSView(_ nsView: ScreenVideoNSView, context: Context) {}
}
#endif
