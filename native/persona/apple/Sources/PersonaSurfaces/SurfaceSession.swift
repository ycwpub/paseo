import Foundation

public struct SurfaceFailure: LocalizedError {
    public let code: String
    public let message: String
    public init(_ code: String, _ message: String) { self.code = code; self.message = message }
    public var errorDescription: String? { message }
}

public struct SurfaceSnapshot: Codable, Sendable {
    public let revision: Int
    public let title: String
    public let detail: String
    public let updatedAt: Date
    public init(revision: Int, title: String, detail: String, updatedAt: Date) {
        self.revision = revision; self.title = title; self.detail = detail; self.updatedAt = updatedAt
    }
}
/// Parent installs its existing session. System surfaces never connect to an alternative backend.
@MainActor public enum SurfaceSession {
    public private(set) static var client: NativeSessionClient?
    public static var shortcuts: ShortcutCoordinator?
    public static var recording: ((SessionKey, SessionActionKind) async throws -> Void)?
    public static var openAssistant: (() async throws -> Void)?
    public static var snapshot: (() async throws -> SurfaceSnapshot)?
    public static var voiceSession: NativeVoiceSession?
    /// Synchronous enqueue into the parent's bounded, authorized screen channel.
    public static var screenEnqueue: ((SessionKey, Data) throws -> Void)?
    public static func install(_ session: any PaseoNativeSession, directory: URL) throws {
        revoke()
        client = try NativeSessionClient(session: session, directory: directory)
        #if canImport(AVFoundation) && (os(iOS) || os(watchOS))
        try RecordingRuntime.install(client: native(), directory: directory.appendingPathComponent(digest(Data(session.ownerID.utf8))))
        #endif
    }
    public static func revoke() {
        #if canImport(AVFoundation) && (os(iOS) || os(watchOS))
        RecordingRuntime.revoke()
        #endif
        client?.revoke(); client = nil; shortcuts = nil; recording = nil
        openAssistant = nil; snapshot = nil
        Task { @MainActor in await voiceSession?.stop() }
        voiceSession = nil; screenEnqueue = nil
        #if os(iOS)
        try? SurfaceSnapshotStore(appGroup: "group.sh.paseo.persona").clear()
        #endif
    }
    public static func native() throws -> NativeSessionClient {
        guard let client else { throw SurfaceFailure("unavailable", "Authoritative Paseo native client has not been installed") }
        return client
    }
    public static func selected() throws -> SessionKey {
        guard let key = try native().selectedKey else { throw SurfaceFailure("unavailable", "Select a Paseo session first") }
        return key
    }
    public static func record(_ kind: SessionActionKind, key: SessionKey? = nil) async throws {
        let key = try key ?? selected()
        let client = try native()
        try client.require(key, "session." + kind.rawValue)
        guard let recording else { throw SurfaceFailure("unsupported", "Local recording driver unavailable on this target") }
        try await recording(key, kind)
    }
    #if canImport(AVFoundation) && (os(iOS) || os(watchOS))
    public static func retryRecordingTransfers() throws { try RecordingRuntime.driver?.retryTransfers() }
    #endif
    public static func open() async throws {
        guard let openAssistant else { throw SurfaceFailure("unavailable", "Paseo parent session has not registered this surface") }
        try await openAssistant()
    }
    public static func load() async throws -> SurfaceSnapshot {
        if let snapshot { return try await snapshot() }
        let client = try native(); let row = try await client.load(selected())
        return .init(revision: row.revision, title: row.title, detail: row.summary, updatedAt: row.updatedAt)
    }
}
/// Projection only. No credentials, health data, confirmations or writes belong in shared widget storage.
public struct SurfaceSnapshotStore {
    let suite: String
    public init(appGroup: String) { suite = appGroup }
    private func defaults() throws -> UserDefaults {
        guard FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suite) != nil,
              let defaults = UserDefaults(suiteName: suite) else { throw SurfaceFailure("unavailable", "Signed app group unavailable") }
        return defaults
    }
    public func save(_ snapshot: SurfaceSnapshot) throws {
        let defaults = try defaults()
        defaults.set(try JSONEncoder().encode(snapshot), forKey: "persona.surface.snapshot")
    }
    public func load() throws -> SurfaceSnapshot? {
        let defaults = try defaults()
        guard let data = defaults.data(forKey: "persona.surface.snapshot") else { return nil }
        return try JSONDecoder().decode(SurfaceSnapshot.self, from: data)
    }
    public func clear() throws { try defaults().removeObject(forKey: "persona.surface.snapshot") }
}
