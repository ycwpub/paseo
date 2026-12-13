import SwiftUI
import PersonaSurfaces
import WatchKit
import AppIntents

@main struct PaseoWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchBackgroundDelegate.self) private var background
    var body: some Scene { WindowGroup { WatchView() } }
}
struct WatchIntentsPackage: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [PersonaSurfaceIntents.self] }
}
final class WatchBackgroundDelegate: NSObject, WKApplicationDelegate {
    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        Task { @MainActor in
            try? await StandaloneRuntime.shared.prepare()
            let relay = WatchRelay.shared
            for task in backgroundTasks {
                if task is WKWatchConnectivityRefreshBackgroundTask {
                    // Keep the wake alive while WC delivers its files/context; ACK owns deletion.
                    for _ in 0..<20 {
                        if !relay.contentPending { break }
                        try? await Task.sleep(nanoseconds: 1_000_000_000)
                    }
                }
                task.setTaskCompletedWithSnapshot(false)
            }
        }
    }
}
struct WatchView: View {
    @ObservedObject private var runtime = StandaloneRuntime.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var status = "Select an enrolled Watch host"
    @State private var sessions: [SessionProjection] = []
    @State private var selected: SessionKey?
    private let relay = WatchRelay.shared
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack {
                    Text("Paseo"); Text(status)
                    DisclosureGroup("Host Settings") { HostSettingsView() }
                    ForEach(sessions) { row in Button(row.title) { selected = row.key; try? SurfaceSession.native().restore(row.key) } }
                    if let selected {
                        NativeSessionView(key: selected)
                        Button("Record") { record(.recordingStart) }
                        Button("Pause") { record(.recordingPause) }
                        Button("Resume") { record(.recordingResume) }
                        Button("Bookmark") { record(.recordingBookmark) }
                        Button("Stop") { record(.recordingStop) }
                    }
                    Button("Refresh") { Task { await refresh() } }
                    Button("Retry recording transfers") {
                        do { try SurfaceSession.retryRecordingTransfers(); status = "Transfer requests queued; waiting for ACK" }
                        catch { status = error.localizedDescription }
                    }
                }
            }
        }.task {
            relay.summary = { snapshot in status = snapshot.title + "\n" + snapshot.summary }
            if let snapshot = relay.latestSummary {
                status = (snapshot.updatedAt < .now.addingTimeInterval(-300) ? "Cached summary (stale): " : "Background summary: ") + snapshot.title + "\n" + snapshot.summary
            }
            await refresh()
        }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await refresh() } } }
        .onChange(of: runtime.selected?.storageID) { _, _ in Task { await refresh() } }
        .onReceive(NotificationCenter.default.publisher(for: .paseoAssistantRequested)) { _ in Task { await refresh() } }
    }
    @MainActor private func refresh() async {
        do {
            let client = try await runtime.availableClient()
            relay.summary = { snapshot in status = snapshot.title + "\n" + snapshot.summary }
            selected = client.selectedKey; sessions = try await client.list(); try await client.flush()
            status = client.session.connected ? "Connected independently of phone" : "Offline cached sessions; writes remain queued"
        }
        catch { selected = nil; sessions = []; status = error.localizedDescription }
    }
    private func record(_ kind: SessionActionKind) {
        Task { do { try await SurfaceSession.record(kind, key: selected); status = kind.rawValue } catch { status = error.localizedDescription } }
    }
}
