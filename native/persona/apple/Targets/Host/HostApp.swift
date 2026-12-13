import SwiftUI
import PersonaSurfaces
import PersonaDeviceCore
import AppIntents
#if os(iOS)
import UIKit
#endif

@main struct PersonaHostApp: App {
    init() { _ = StandaloneRuntime.shared }
    var body: some Scene {
        WindowGroup { HostView() }
        #if os(visionOS)
        WindowGroup("Paseo Session", for: SessionKey.self) { $key in
            if let key { NativeSessionView(key: key) } else { Text("Select a session in the main window") }
        }.defaultSize(width: 720, height: 640)
        #endif
    }
}
struct HostIntentsPackage: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [PersonaSurfaceIntents.self] }
}
struct HostView: View {
    @ObservedObject private var runtime = StandaloneRuntime.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var status = "Select an enrolled host to authenticate"
    @State private var sessions: [SessionProjection] = []
    @State private var selected: SessionKey?
    #if os(visionOS)
    @Environment(\.openWindow) private var openWindow
    #endif
    var body: some View {
        VStack(spacing: 16) {
            Text("Paseo Assistant").font(.title)
            Text(status)
            DisclosureGroup("Host Settings") { HostSettingsView() }
            List(sessions) { row in
                Button(row.title) {
                    do { try SurfaceSession.native().restore(row.key); selected = row.key
                        #if os(visionOS)
                        openWindow(value: row.key)
                        #endif
                    } catch { status = error.localizedDescription }
                }
            }
            if let selected { NativeSessionView(key: selected) }
            Button("Device Information") {
                Task { let result = await AppleDeviceAdapter().execute(tool: "system.info", args: [:]); status = String(describing: result) }
            }
            Button("Connected Session") {
                Task { await refresh() }
            }
            #if os(iOS)
            Button("Record") { Task { do { try await SurfaceSession.record(.recordingStart, key: selected) } catch { status = error.localizedDescription } } }
            Button("Pause Recording") { Task { do { try await SurfaceSession.record(.recordingPause, key: selected) } catch { status = error.localizedDescription } } }
            Button("Resume Recording") { Task { do { try await SurfaceSession.record(.recordingResume, key: selected) } catch { status = error.localizedDescription } } }
            Button("Bookmark Recording") { Task { do { try await SurfaceSession.record(.recordingBookmark, key: selected) } catch { status = error.localizedDescription } } }
            Button("Stop Recording") { Task { do { try await SurfaceSession.record(.recordingStop, key: selected) } catch { status = error.localizedDescription } } }
            Button("Retry Recording Transfers") { do { try SurfaceSession.retryRecordingTransfers() } catch { status = error.localizedDescription } }
            #endif
        }.padding()
        .task { await refresh() }
        .onChange(of: runtime.selected?.storageID) { _, _ in Task { await refresh() } }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await refresh() } } }
        .onReceive(NotificationCenter.default.publisher(for: .paseoAssistantRequested)) { _ in Task { await refresh() } }
        .onOpenURL { url in
            Task {
                do {
                    if url.host == "shortcut" {
                        guard let shortcuts = SurfaceSession.shortcuts else { throw SurfaceFailure("unavailable", "Shortcut integration not installed") }
                        let request = try shortcuts.callback(url); status = "Shortcut " + request.state.rawValue
                    } else if url.scheme == "paseo-persona", url.host == "assistant" { try await SurfaceSession.open() }
                    else { throw SurfaceFailure("invalid_request", "Unsupported Paseo URL") }
                } catch { status = error.localizedDescription }
            }
        }
    }
    @MainActor private func refresh() async {
        do { let client = try await runtime.availableClient(); selected = client.selectedKey; sessions = try await client.list(); try await client.flush(); status = client.session.connected ? "Connected Paseo sessions" : "Offline cached sessions; writes remain queued" }
        catch { sessions = []; selected = nil; status = error.localizedDescription }
    }
}
