// Media bytes adapted from PersonaScreenCore/ScreenVideoWire and ScreenVideoMessages (MIT).
// Carried by the existing Paseo transport; this is not a pairing or session protocol.
import Foundation
import PersonaDeviceCore

public struct ScreenPacket: Equatable, Sendable {
    public let kind: UInt8
    public let body: Data
    public init(kind: UInt8, body: Data) { self.kind = kind; self.body = body }
    public func framed() throws -> Data {
        guard body.count + 1 <= ScreenPacketParser.limit else { throw NativeFailure("invalid_request", "Video packet exceeds 4 MiB") }
        var output = Data(); output.be(UInt32(body.count + 1)); output.append(kind); output.append(body); return output
    }
    public static func format(_ sets: [Data]) throws -> ScreenPacket {
        guard !sets.isEmpty, sets.count <= 255, sets.allSatisfy({ !$0.isEmpty && $0.count <= 65535 }) else { throw NativeFailure("invalid_request", "Invalid video parameter sets") }
        var body = Data([UInt8(sets.count)])
        for set in sets { body.be(UInt16(set.count)); body.append(set) }
        return .init(kind: 2, body: body)
    }
    public static func frame(number: UInt32, captureMicros: UInt64, keyframe: Bool, sample: Data) throws -> ScreenPacket {
        guard number > 0, !sample.isEmpty, sample.count <= ScreenPacketParser.limit - 14 else { throw NativeFailure("invalid_request", "Invalid encoded video frame") }
        var body = Data(); body.be(number); body.be(captureMicros); body.append(keyframe ? 1 : 0); body.append(sample)
        return .init(kind: 3, body: body)
    }
    public func videoFrame() throws -> (number: UInt32, captureMicros: UInt64, keyframe: Bool, sample: Data) {
        guard kind == 3, body.count > 13 else { throw NativeFailure("invalid_request", "Truncated video frame") }
        let bytes = Array(body)
        let number = bytes.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        let micros = bytes[4..<12].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        guard number > 0, bytes[12] <= 1 else { throw NativeFailure("invalid_request", "Invalid video frame flags") }
        return (number, micros, bytes[12] == 1, Data(bytes.dropFirst(13)))
    }
}
public struct ScreenPacketParser {
    public static let limit = 4 * 1024 * 1024
    private var buffer = Data()
    private var failed = false
    public init() {}
    public mutating func push(_ bytes: Data) throws -> [ScreenPacket] {
        guard !failed else { throw NativeFailure("invalid_request", "Video parser closed after protocol error") }
        var packets: [ScreenPacket] = []
        // Incremental append bounds even a hostile oversized single read.
        for byte in bytes {
            buffer.append(byte)
            if buffer.count >= 4 {
                let size = buffer.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
                guard size > 0, size <= Self.limit else { buffer.removeAll(); failed = true; throw NativeFailure("invalid_request", "Invalid video length") }
                if buffer.count == size + 4 {
                    packets.append(.init(kind: buffer[4], body: Data(buffer.dropFirst(5)))); buffer.removeAll(keepingCapacity: true)
                }
            }
        }
        return packets
    }
}
extension Data {
    mutating func be<T: FixedWidthInteger>(_ value: T) {
        for shift in stride(from: T.bitWidth - 8, through: 0, by: -8) { append(UInt8(truncatingIfNeeded: value >> shift)) }
    }
}
