#if canImport(AppIntents)
import AppIntents
import Foundation

public struct PersonaSurfaceIntents: AppIntentsPackage {}

/// Siri, Shortcuts and Action Button entry. Opening is not permission to execute a device write.
public struct OpenPaseoAssistantIntent: AppIntent {
    public static var title: LocalizedStringResource = "Open Paseo Assistant"
    public static var description = IntentDescription("Open the connected Paseo assistant.")
    public static var openAppWhenRun = true
    public init() {}
    @MainActor public func perform() async throws -> some IntentResult {
        try await StandaloneRuntime.shared.prepare()
        try await SurfaceSession.open()
        return .result()
    }
}
public struct AskPaseoIntent: AppIntent {
    public static var title: LocalizedStringResource = "Ask Paseo"
    @Parameter(title: "Question") public var question: String
    public init() {}
    @MainActor public func perform() async throws -> some IntentResult & ProvidesDialog {
        try await StandaloneRuntime.shared.prepare()
        let client = try SurfaceSession.native()
        let answer = try await client.ask(key: SurfaceSession.selected(), question: question)
        let spoken = answer ?? "Paseo is still working. Open the session for the answer."
        return .result(dialog: IntentDialog(stringLiteral: spoken))
    }
}
public struct CallPaseoIntent: AppIntent {
    public static var title: LocalizedStringResource = "Call Paseo"
    public static var openAppWhenRun = true
    public init() {}
    @MainActor public func perform() async throws -> some IntentResult {
        try await StandaloneRuntime.shared.prepare()
        try await SurfaceSession.native().voice(key: SurfaceSession.selected(), start: true, origin: "siri")
        return .result()
    }
}
public struct RecordPaseoIntent: AppIntent {
    public static var title: LocalizedStringResource = "Record with Paseo"
    public static var openAppWhenRun = true
    public init() {}
    @MainActor public func perform() async throws -> some IntentResult {
        try await StandaloneRuntime.shared.prepare()
        try await SurfaceSession.record(.recordingStart); return .result()
    }
}
#if os(iOS)
public struct PausePaseoRecordingIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource = "Pause Paseo Recording"
    @Parameter(title: "Owner") public var owner: String
    @Parameter(title: "Server") public var server: String
    @Parameter(title: "Session") public var session: String
    public init() {}
    public init(key: SessionKey) { owner = key.ownerID; server = key.serverID; session = key.sessionID }
    @MainActor public func perform() async throws -> some IntentResult {
        try await StandaloneRuntime.shared.prepare()
        try await SurfaceSession.record(.recordingPause, key: .init(ownerID: owner, serverID: server, sessionID: session)); return .result()
    }
}
public struct StopPaseoRecordingIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource = "Stop Paseo Recording"
    @Parameter(title: "Owner") public var owner: String
    @Parameter(title: "Server") public var server: String
    @Parameter(title: "Session") public var session: String
    public init() {}
    public init(key: SessionKey) { owner = key.ownerID; server = key.serverID; session = key.sessionID }
    @MainActor public func perform() async throws -> some IntentResult {
        try await StandaloneRuntime.shared.prepare()
        try await SurfaceSession.record(.recordingStop, key: .init(ownerID: owner, serverID: server, sessionID: session)); return .result()
    }
}
#endif
public struct PaseoShortcuts: AppShortcutsProvider {
    public static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenPaseoAssistantIntent(), phrases: ["Open \(.applicationName) assistant"], shortTitle: "Assistant", systemImageName: "bubble.left.and.bubble.right")
        AppShortcut(intent: AskPaseoIntent(), phrases: ["Ask \(.applicationName)"], shortTitle: "Ask", systemImageName: "questionmark.bubble")
        AppShortcut(intent: CallPaseoIntent(), phrases: ["Call \(.applicationName)"], shortTitle: "Call", systemImageName: "phone")
        AppShortcut(intent: RecordPaseoIntent(), phrases: ["Record with \(.applicationName)"], shortTitle: "Record", systemImageName: "mic")
    }
}
#endif
