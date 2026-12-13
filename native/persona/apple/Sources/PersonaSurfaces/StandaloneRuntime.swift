import Foundation
import Combine

public extension Notification.Name {
    static let paseoAssistantRequested = Notification.Name("sh.paseo.persona.open-assistant")
}
private struct ShortcutSettings: Codable { var names: Set<String> = [] }

/// One selected enrollment, one original daemon session. No automatic account or chat creation.
@MainActor public final class StandaloneRuntime: ObservableObject {
    public static let shared = StandaloneRuntime()
    @Published public private(set) var status = "Select an enrolled Paseo host"
    @Published public private(set) var profiles: [EnrolledHostProfile] = []
    @Published public private(set) var selected: EnrolledHostProfile?
    public private(set) var transport: PaseoWebSocketSession?
    private let directory: URL
    private var store: HostProfileStore?
    private let keychain: any HostCredentialStore
    private var suspended = false
    private var epoch = 0
    private var opening: Task<Void, Error>?
    public init(directory: URL? = nil, credentials: any HostCredentialStore = HostCredentialKeychain()) {
        self.keychain = credentials
        self.directory = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PaseoPersona", isDirectory: true)
        do { store = try HostProfileStore(directory: self.directory); try reload() }
        catch { status = error.localizedDescription }
    }
    private func reload() throws { profiles = try settings().profiles(); selected = try settings().selected() }
    private func settings() throws -> HostProfileStore {
        guard let store else { throw SurfaceFailure("storage_error", "Host settings unavailable") }; return store
    }
    public func enroll(_ profile: EnrolledHostProfile, credential: HostCredential) throws {
        // Save identity first, then secret. A failed Keychain write never enables a connection.
        try settings().save(profile); try keychain.save(credential, for: profile); try reload()
    }
    public func select(_ id: String) async throws {
        disconnect(); try settings().select(id); try reload(); suspended = false
        try await prepare()
    }
    public func remove(_ profile: EnrolledHostProfile) throws {
        if selected?.id == profile.id { disconnect() }
        try keychain.remove(profile); try settings().remove(profile.id); try reload()
    }
    public func disconnect() {
        epoch += 1; suspended = true; opening?.cancel(); opening = nil
        NativeCallCenter.shared.detach()
        transport?.disconnect(); transport = nil; SurfaceSession.revoke(); status = "Disconnected"
    }
    public func connect() async throws { suspended = false; try await prepare() }
    public func availableClient() async throws -> NativeSessionClient {
        do { try await prepare() }
        catch {
            guard !suspended, let transport, try settings().selected() == transport.profile,
                  transport.authorized("session.read") else { throw error }
        }
        return try SurfaceSession.native()
    }
    public func prepare() async throws {
        guard !suspended else { throw SurfaceFailure("unavailable", "Host disconnected; connect explicitly to resume") }
        if let opening { try await opening.value; return }
        let version = epoch
        let operation = Task { @MainActor in try await self.open(version: version) }
        opening = operation
        defer { if epoch == version { opening = nil } }
        do { try await operation.value }
        catch { if epoch == version { status = "Offline: " + error.localizedDescription }; throw error }
    }
    private func open(version: Int) async throws {
        try Task.checkCancellation()
        guard let profile = try settings().selected() else { throw SurfaceFailure("unavailable", "No enrolled host selected; open Host Settings") }
        if transport?.profile != profile {
            SurfaceSession.revoke(); transport?.disconnect()
            let credential = try keychain.load(profile)
            let next = try PaseoWebSocketSession(profile: profile, credential: credential, directory: directory)
            let folder = directory.appendingPathComponent(profile.storageID, isDirectory: true)
            try SurfaceSession.install(next, directory: folder); transport = next
            SurfaceSession.openAssistant = { [weak self] in
                guard let self else { throw SurfaceFailure("unavailable", "Standalone runtime revoked") }
                try await self.prepare()
                NotificationCenter.default.post(name: .paseoAssistantRequested, object: nil)
            }
            SurfaceSession.snapshot = {
                let client = try SurfaceSession.native(); let row = try await client.load(SurfaceSession.selected())
                return .init(revision: row.revision, title: row.title, detail: row.summary, updatedAt: row.updatedAt)
            }
            try installShortcuts(profile)
        }
        guard let transport else { throw SurfaceFailure("unavailable", "Transport not installed") }
        try await transport.connect(); try Task.checkCancellation()
        guard epoch == version, try settings().selected() == profile else { transport.disconnect(); throw SurfaceFailure("permission_denied", "Host selection changed during connection") }
        selected = profile
        try await SurfaceSession.native().flush()
        SurfaceSession.voiceSession = NativeVoiceSession(transport: transport)
        NativeCallCenter.shared.attach(transport: transport)
        #if canImport(AVFoundation) && (os(iOS) || os(watchOS))
        try SurfaceSession.retryRecordingTransfers()
        #endif
        status = "Connected to " + profile.name
    }
    public func allowShortcut(_ name: String) throws {
        let value = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 200, let selected else { throw SurfaceFailure("invalid_request", "Select a host and enter a Shortcut name") }
        try shortcutSettings(selected).update { settings in
            guard settings.names.count < 50 else { throw SurfaceFailure("storage_error", "Shortcut allowlist full") }
            settings.names.insert(value)
        }
        if transport != nil { try installShortcuts(selected) }
    }
    private func shortcutSettings(_ profile: EnrolledHostProfile) throws -> DurableFile<ShortcutSettings> {
        try DurableFile(file: directory.appendingPathComponent(profile.storageID).appendingPathComponent("shortcuts-allowlist.json"), initial: .init())
    }
    private func installShortcuts(_ profile: EnrolledHostProfile) throws {
        let folder = directory.appendingPathComponent(profile.storageID)
        SurfaceSession.shortcuts = try ShortcutCoordinator(file: folder.appendingPathComponent("shortcuts.json"), ownerID: profile.ownerID, allowlist: shortcutSettings(profile).read().names) { key in
            key.serverID == profile.serverID && (try? SurfaceSession.native().require(key, "session.message")) != nil
        }
        try SurfaceSession.shortcuts?.expire()
    }
}
