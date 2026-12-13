import Foundation

public struct RecordingSegment: Codable, Equatable, Sendable {
    public let key: SessionKey
    public let recordingID: String
    public let revision: Int
    public let index: Int
    public let hash: String
    public let bytes: Int
    public let expiresAt: Date
    public var valid: Bool {
        key.valid && !recordingID.isEmpty && recordingID.utf8.count <= 256 && revision > 0 && index >= 0 &&
        bytes > 0 && bytes <= 32 * 1024 * 1024 && hash.count == 64 && hash.allSatisfy { $0.isHexDigit }
    }
    public var identity: String { digest((try? JSONEncoder().encode([key.ownerID, key.serverID, key.sessionID, recordingID, String(revision), String(index)])) ?? Data()) }
}
public struct RecordingAck: Codable, Sendable {
    public let segment: RecordingSegment
    public let revision: Int
    public init(segment: RecordingSegment, revision: Int) { self.segment = segment; self.revision = revision }
}
public struct RecordingEntry: Codable { public let segment: RecordingSegment; public var state: OutboxState }
private struct RecordingJournal: Codable { let ownerID: String; var entries: [RecordingEntry] }
@MainActor public final class RecordingLedger {
    public private(set) var entries: [RecordingEntry] = []
    public var pending: [RecordingSegment] { entries.filter { $0.state == .pending }.map(\.segment) }
    private let directory: URL
    private let ownerID: String
    private let journal: DurableFile<RecordingJournal>
    public init(directory: URL, ownerID: String) throws {
        self.directory = directory; self.ownerID = ownerID
        journal = try DurableFile(file: directory.appendingPathComponent("segments.json"), initial: .init(ownerID: ownerID, entries: []))
        try change { rows in
            guard rows.allSatisfy({ $0.segment.valid && $0.segment.key.ownerID == ownerID }), Set(rows.map { $0.segment.identity }).count == rows.count else { throw SurfaceFailure("invalid_request", "Corrupt recording journal") }
        }
        try expire(now: .now)
        // A crash after the tombstone fsync but before unlink only leaves removable audio.
        for row in entries where row.state == .acknowledged || row.state == .expired { try remove(row.segment) }
    }
    public func file(_ segment: RecordingSegment) -> URL { directory.appendingPathComponent(segment.identity + ".m4a") }
    public func stage(key: SessionKey, recordingID: String, revision: Int, index: Int, source: URL, expiresAt: Date) throws -> RecordingSegment {
        guard key.valid, key.ownerID == ownerID, !recordingID.isEmpty, recordingID.count <= 256, revision > 0, index >= 0,
              source.isFileURL else { throw SurfaceFailure("invalid_request", "Invalid recording segment") }
        let size = try FileManager.default.attributesOfItem(atPath: source.path)[.size] as? NSNumber
        guard let size, size.intValue > 0, size.intValue <= 32 * 1024 * 1024 else { throw SurfaceFailure("invalid_request", "Recording segment size invalid") }
        let data = try Data(contentsOf: source)
        guard !data.isEmpty, data.count <= 32 * 1024 * 1024 else { throw SurfaceFailure("invalid_request", "Recording segment size invalid") }
        let segment = RecordingSegment(key: key, recordingID: recordingID, revision: revision, index: index, hash: digest(data), bytes: data.count, expiresAt: expiresAt)
        try change { rows in
            guard !rows.contains(where: { $0.segment.identity == segment.identity }) else { throw SurfaceFailure("conflict", "Recording segment ID already reserved") }
            try data.write(to: file(segment), options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file(segment).path)
            let handle = try FileHandle(forWritingTo: file(segment)); defer { try? handle.close() }; try handle.synchronize()
            rows.append(.init(segment: segment, state: .pending))
        }
        return segment
    }
    public func acknowledge(_ ack: RecordingAck) throws {
        try change { rows in
            guard let i = rows.firstIndex(where: { $0.segment.identity == ack.segment.identity }),
                  rows[i].segment == ack.segment, ack.revision == ack.segment.revision,
                  rows[i].state != .expired else { throw SurfaceFailure("conflict", "Recording ACK tuple or revision mismatch") }
            rows[i].state = .acknowledged
        }
        try remove(ack.segment)
    }
    public func expire(now: Date) throws {
        try change { rows in
            for i in rows.indices where rows[i].state == .pending && rows[i].segment.expiresAt <= now { rows[i].state = .expired }
        }
        for row in entries where row.state == .expired { try remove(row.segment) }
    }
    public func verify(_ segment: RecordingSegment) throws {
        let data = try Data(contentsOf: file(segment))
        guard data.count == segment.bytes, digest(data) == segment.hash else { throw SurfaceFailure("conflict", "Recording bytes changed") }
    }
    private func remove(_ segment: RecordingSegment) throws {
        if FileManager.default.fileExists(atPath: file(segment).path) { try FileManager.default.removeItem(at: file(segment)) }
    }
    private func change(_ work: (inout [RecordingEntry]) throws -> Void) throws {
        entries = try journal.update { value in
            guard value.ownerID == ownerID else { throw SurfaceFailure("permission_denied", "Recording owner mismatch") }
            try work(&value.entries); return value.entries
        }
    }
}
