import Foundation

/// In-process platform adapter. The authenticated parent claim executor owns confirmation and receipts.
@MainActor public final class AppleDeviceAdapter {
    let contacts = ContactsAdapter()
    let events = EventKitAdapter()
    let location = LocationAdapter()
    let photos = PhotosAdapter()
    let notifications = NotificationsAdapter()
    let system = SystemAdapter()
    private var extensions: NativeToolExtensions?
    private var healthOptIn = false
    private var hostIdentity: String?
    #if canImport(HealthKit)
    let health = HealthAdapter()
    #endif
    #if canImport(HomeKit)
    let home = HomeAdapter()
    #endif
    public init() {}
    public func configureHost(ownerId: String, deviceId: String, healthOptIn: Bool, callbackScheme: String) async throws {
        guard !ownerId.isEmpty, !deviceId.isEmpty,
              ownerId.range(of: "^[A-Za-z0-9_.:-]{1,200}$", options: .regularExpression) != nil,
              deviceId.range(of: "^[A-Za-z0-9_.:-]{1,200}$", options: .regularExpression) != nil else {
            throw NativeFailure("invalid_request", "Invalid authenticated native host identity")
        }
        let key = "\(ownerId).\(deviceId)"
        if hostIdentity == key && self.healthOptIn == healthOptIn { return }
        try await resetHost()
        guard let defaults = UserDefaults(suiteName: "sh.paseo.native.\(key)") else {
            throw NativeFailure("unavailable", "Owner-scoped native defaults unavailable")
        }
        var snapshots: HealthSnapshotCache?
        if healthOptIn {
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            snapshots = try HealthSnapshotCache(directory: base.appendingPathComponent("PaseoNative/\(key)/Health", isDirectory: true))
        }
        extensions = try NativeToolExtensions(defaults: defaults, callbackScheme: callbackScheme, healthSnapshots: snapshots)
        self.healthOptIn = healthOptIn
        hostIdentity = key
    }
    public func resetHost() async throws {
        try await extensions?.reset()
        extensions = nil
        hostIdentity = nil
        healthOptIn = false
    }
    public func receiveURL(_ url: URL) -> Bool { extensions?.shortcuts.receive(url) ?? false }
    public var capabilities: [String] {
        var result = ContactsAdapter.tools + EventKitAdapter.tools + PhotosAdapter.tools + NotificationsAdapter.tools + SystemAdapter.tools.filter { $0 != "system.shortcut" } + ["location.current"]
        #if canImport(HealthKit)
        if healthOptIn { result += HealthAdapter.tools }
        #endif
        #if canImport(HomeKit)
        result += HomeAdapter.tools
        #endif
        result += (extensions?.capabilities ?? []).filter { !$0.hasPrefix("health.") || healthOptIn }
        return result
    }
    public func execute(tool: String, args: [String: Any], context: ExecutionContext? = nil) async -> [String: Any] {
        do {
            try context?.check()
            if tool == "system.shortcut" { throw denied("Use completion-aware shortcuts.run with the owner-scoped exact-name allowlist") }
            if tool.hasPrefix("health.") && !healthOptIn { throw denied("Health requires a separate local opt-in") }
            if let extensions, extensions.capabilities.contains(tool) {
                return await extensions.execute(tool: tool, args: args, context: context ?? .denied)
            }
            let a = Arguments(args, context: context ?? .denied)
            let output: Any
            switch tool {
            case let t where ContactsAdapter.tools.contains(t): output = try await contacts.execute(t, a)
            case let t where EventKitAdapter.tools.contains(t): output = try await events.execute(t, a)
            case "location.current": output = try await location.current(a)
            case let t where PhotosAdapter.tools.contains(t): output = try await photos.execute(t, a)
            case let t where NotificationsAdapter.tools.contains(t): output = try await notifications.execute(t, a)
            case let t where SystemAdapter.tools.contains(t): output = try await system.execute(t, a)
            #if canImport(HealthKit)
            case "health.query", "health.write": output = try await health.execute(tool, a)
            #endif
            #if canImport(HomeKit)
            case "system.home_control": output = try await home.execute(a)
            #endif
            default: throw unsupported("\(tool) is not available on this Apple target")
            }
            guard JSONSerialization.isValidJSONObject(["output": output]) else {
                throw NativeFailure("native_error", "OS adapter produced non-JSON output")
            }
            return ["status": "succeeded", "output": output]
        } catch let error as NativeFailure {
            return ["status": "failed", "error": ["code": error.code, "message": error.message]]
        } catch {
            return ["status": "unknown", "error": ["code": "native_error", "message": String(error.localizedDescription.prefix(2000))]]
        }
    }
}
