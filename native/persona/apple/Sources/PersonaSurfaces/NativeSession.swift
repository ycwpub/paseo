import Foundation
import CryptoKit

public struct SessionKey: Codable, Hashable, Sendable {
    public let ownerID: String
    public let serverID: String
    public let sessionID: String
    public init(ownerID: String, serverID: String, sessionID: String) {
        self.ownerID = ownerID; self.serverID = serverID; self.sessionID = sessionID
    }
    public var valid: Bool { [ownerID, serverID, sessionID].allSatisfy { !$0.isEmpty && $0.utf8.count <= 256 } }
}
public struct SessionMessage: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let role: String
    public let text: String
    public init(id: String, role: String, text: String) { self.id = id; self.role = role; self.text = text }
}
public struct SessionProjection: Codable, Sendable, Identifiable {
    public let key: SessionKey
    public let revision: Int
    public let title: String
    public let messages: [SessionMessage]
    public let summary: String
    public let updatedAt: Date
    public var id: SessionKey { key }
    public init(key: SessionKey, revision: Int, title: String, messages: [SessionMessage], summary: String, updatedAt: Date) {
        self.key = key; self.revision = revision; self.title = title; self.messages = messages; self.summary = summary; self.updatedAt = updatedAt
    }
}
public enum SessionActionKind: String, Codable, Sendable { case message, seen, todo, recordingStart, recordingPause, recordingResume, recordingStop, recordingBookmark }
public struct SessionAction: Codable, Equatable, Sendable {
    public let id: String
    public let key: SessionKey
    public let revision: Int
    public let kind: SessionActionKind
    public let text: String
    public let expiresAt: Date
    public var valid: Bool {
        key.valid && !id.isEmpty && id.utf8.count <= 256 && revision > 0 && text.utf8.count <= 100000 &&
        expiresAt.timeIntervalSince1970.isFinite && ((kind != .message && kind != .todo) || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    public init(id: String, key: SessionKey, revision: Int, kind: SessionActionKind, text: String, expiresAt: Date) {
        self.id = id; self.key = key; self.revision = revision; self.kind = kind; self.text = text; self.expiresAt = expiresAt
    }
}
public struct SessionAck: Codable, Sendable {
    public let action: SessionAction
    public let revision: Int
    public init(action: SessionAction, revision: Int) { self.action = action; self.revision = revision }
}
public struct SessionAnswer: Sendable {
    public let key: SessionKey
    public let requestID: String
    public let text: String?
    public init(key: SessionKey, requestID: String, text: String?) { self.key = key; self.requestID = requestID; self.text = text }
}
/// Adapter to the authoritative Paseo client. Parent maps actions to existing
/// sendMessage/PersonaRpcClient APIs and validates ACKs, answers and capabilities.
/// No transport, credentials or wire-protocol replacement is implemented here.
@MainActor public protocol PaseoNativeSession: AnyObject {
    var ownerID: String { get }
    var enrolledServerID: String? { get }
    var connected: Bool { get }
    func authorized(_ operation: String) -> Bool
    func sessions() async throws -> [SessionProjection]
    func projection(_ key: SessionKey) async throws -> SessionProjection
    func perform(_ action: SessionAction) async throws -> SessionAck
    func answer(key: SessionKey, requestID: String, deadline: Date) async throws -> SessionAnswer
    func voice(key: SessionKey, start: Bool, origin: String) async throws
}
public extension PaseoNativeSession { var enrolledServerID: String? { nil } }
/// Optional native recording capability of the same authoritative parent transport.
@MainActor public protocol PaseoNativeRecordingTransfer: PaseoNativeSession {
    func importRecording(_ segment: RecordingSegment, file: URL) async throws -> RecordingAck
}
/// Synchronous enqueue into the parent's bounded, already-authorized media channel.
@MainActor public protocol PaseoNativeScreenTransport: PaseoNativeSession {
    func enqueueScreenPacket(key: SessionKey, bytes: Data) throws
}
/// Poll and answer the authoritative queued urgent-call signals for this device.
@MainActor public protocol PaseoNativeCallTransport: PaseoNativeSession {
    func pollCallSignals() async throws -> [NativeCallSignal]
    func respondToCall(_ response: NativeCallResponse) async throws
}
/// Bidirectional native voice frames over the parent's already-authorized channel.
@MainActor public protocol PaseoNativeVoiceTransport: AnyObject {
    /// True only when a real frame channel is bound; false reports unsupported
    /// instead of pretending a conversation is connected.
    var supportsFrames: Bool { get }
    var onVoiceFrame: ((SessionKey, Data) -> Void)? { get set }
    func enqueueVoiceFrame(key: SessionKey, bytes: Data) throws
}
public extension PaseoNativeVoiceTransport { var supportsFrames: Bool { false } }

@MainActor public final class NativeSessionClient {
    public let session: any PaseoNativeSession
    public let outbox: SessionOutbox
    public private(set) var selectedKey: SessionKey?
    private let selection: DurableFile<SessionSelection>
    private var active = true
    private var flushing = false
    public init(session: any PaseoNativeSession, directory: URL) throws {
        self.session = session
        let owner = digest(Data(session.ownerID.utf8))
        outbox = try SessionOutbox(file: directory.appendingPathComponent(owner + "-outbox.json"), ownerID: session.ownerID)
        selection = try DurableFile(file: directory.appendingPathComponent(owner + "-selection.json"), initial: SessionSelection(key: nil))
        selectedKey = try selection.read().key
        if let selectedKey, !selectedKey.valid || selectedKey.ownerID != session.ownerID || (session.enrolledServerID != nil && selectedKey.serverID != session.enrolledServerID) { throw SurfaceFailure("permission_denied", "Restoration key or host mismatch") }
    }
    public func require(_ key: SessionKey, _ operation: String) throws {
        guard active, key.valid, key.ownerID == session.ownerID, session.enrolledServerID == nil || key.serverID == session.enrolledServerID, session.authorized(operation) else {
            throw SurfaceFailure("permission_denied", "Paseo session permission absent or revoked")
        }
    }
    public func revoke() { active = false; selectedKey = nil }
    public func restore(_ key: SessionKey) throws {
        try require(key, "session.read")
        try selection.update { $0.key = key }; selectedKey = key
    }
    public func list() async throws -> [SessionProjection] {
        guard active, session.authorized("session.read") else { throw SurfaceFailure("permission_denied", "Session list denied") }
        let rows = try await session.sessions()
        for row in rows { try require(row.key, "session.read") }
        return rows
    }
    public func load(_ key: SessionKey) async throws -> SessionProjection {
        try require(key, "session.read")
        let row = try await session.projection(key)
        try require(key, "session.read")
        guard row.key == key, row.revision > 0 else { throw SurfaceFailure("conflict", "Session projection correlation mismatch") }
        try restore(key)
        #if os(iOS)
        try? WatchRelay.shared.publish(row)
        try? SurfaceSnapshotStore(appGroup: "group.sh.paseo.persona").save(.init(revision: row.revision, title: row.title, detail: row.summary, updatedAt: row.updatedAt))
        #endif
        return row
    }
    @discardableResult public func enqueue(key: SessionKey, kind: SessionActionKind, text: String, id: String = UUID().uuidString, revision: Int = 1, expiresAt: Date = .now.addingTimeInterval(86400)) throws -> SessionAction {
        try require(key, "session." + kind.rawValue)
        guard !id.isEmpty, id.utf8.count <= 256, revision > 0, text.utf8.count <= 100000,
              (kind != .message && kind != .todo) || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw SurfaceFailure("invalid_request", "Invalid native action")
        }
        let action = SessionAction(id: id, key: key, revision: revision, kind: kind, text: text, expiresAt: expiresAt)
        try outbox.enqueue(action)
        return action
    }
    public func flush() async throws {
        guard !flushing else { return }; flushing = true; defer { flushing = false }
        try outbox.expire(now: .now)
        for row in try outbox.refresh() where row.state == .pending {
            let action = row.action
            try require(action.key, "session." + action.kind.rawValue)
            guard session.connected else { return }
            guard try outbox.begin(action) else { continue }
            do {
                let ack = try await session.perform(action)
                try require(action.key, "session." + action.kind.rawValue)
                guard ack.action == action else { throw SurfaceFailure("conflict", "ACK belongs to a different dispatched action") }
                try outbox.acknowledge(ack)
            } catch { try outbox.unknown(action); throw error }
        }
    }
    public func ask(key: SessionKey, question: String, timeout: TimeInterval = 24) async throws -> String? {
        guard timeout > 0, timeout <= 24, timeout.isFinite else { throw SurfaceFailure("invalid_request", "Invalid answer deadline") }
        guard session.connected else { throw SurfaceFailure("unavailable", "Siri requires a connected Paseo session") }
        let action = try enqueue(key: key, kind: .message, text: question)
        try await flush()
        guard outbox.entries.contains(where: { $0.action == action && $0.state == .acknowledged }) else {
            throw SurfaceFailure("unavailable", "Question remains queued")
        }
        let deadline = Date.now.addingTimeInterval(timeout)
        let race = AnswerDeadline()
        let answer: SessionAnswer? = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                race.continuation = continuation
                if Task.isCancelled { race.finish(.failure(CancellationError())); return }
                race.work = Task {
                    do { race.finish(.success(try await session.answer(key: key, requestID: action.id, deadline: deadline))) }
                    catch { race.finish(.failure(error)) }
                }
                race.timer = Task {
                    do { try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000)) } catch { return }
                    race.finish(.success(nil))
                }
            }
        } onCancel: { Task { @MainActor in race.finish(.failure(CancellationError())) } }
        try require(key, "session.read")
        guard let answer else { return nil }
        guard answer.key == key, answer.requestID == action.id else { throw SurfaceFailure("conflict", "Answer correlation mismatch") }
        guard Date.now <= deadline else { return nil }
        return answer.text
    }
    public func voice(key: SessionKey, start: Bool, origin: String) async throws {
        try require(key, "session.voice")
        guard session.connected else { throw SurfaceFailure("unavailable", "Voice session offline") }
        try await session.voice(key: key, start: start, origin: origin)
        try require(key, "session.voice")
    }
}
private struct SessionSelection: Codable { var key: SessionKey? }
@MainActor private final class AnswerDeadline {
    var continuation: CheckedContinuation<SessionAnswer?, Error>?
    var work: Task<Void, Never>?
    var timer: Task<Void, Never>?
    func finish(_ result: Result<SessionAnswer?, Error>) {
        guard let continuation else { return }
        self.continuation = nil; work?.cancel(); timer?.cancel(); work = nil; timer = nil
        continuation.resume(with: result)
    }
}
func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
