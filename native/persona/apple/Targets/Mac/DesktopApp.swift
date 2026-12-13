import SwiftUI
import PersonaScreen
import PersonaSurfaces
import AppIntents

@main struct PaseoDesktopApp: App {
    var body: some Scene { WindowGroup { DesktopView() } }
}
struct DesktopIntentsPackage: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] { [PersonaSurfaceIntents.self] }
}
struct DesktopView: View {
    @ObservedObject private var runtime = StandaloneRuntime.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var sessions: [SessionProjection] = []
    @State private var key: SessionKey?
    @State private var source: ScreenCaptureSource?
    @State private var status = "Select an enrolled host"
    var body: some View {
        VStack {
            DisclosureGroup("Host Settings") { HostSettingsView() }
            Button("Refresh Sessions") { Task { await refresh() } }
            List(sessions) { row in Button(row.title) { key = row.key; try? SurfaceSession.native().restore(row.key) } }
            if let key { NativeSessionView(key: key) }
            Button("Share Main Display") {
                Task { @MainActor in
                    do {
                        let client = try SurfaceSession.native()
                        guard let key, let transport = client.session as? any PaseoNativeScreenTransport else { throw SurfaceFailure("unavailable", "Select a session with the parent's media capability") }
                        try client.require(key, "screen.capture")
                        let authority = ScreenAuthority { operation in (try? client.require(key, operation)) != nil }
                        let next = ScreenCaptureSource(authority: authority) { packet in
                            try client.require(key, "screen.capture")
                            try transport.enqueueScreenPacket(key: key, bytes: packet.framed())
                        }
                        await source?.stop(); source = next; try await next.start(); status = "Sharing authorized display"
                    } catch { status = error.localizedDescription }
                }
            }
            Button("Stop Sharing") { Task { await source?.stop(); source = nil; status = "Stopped" } }
            Text(status)
        }.padding().task { await refresh() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await refresh() } } }
        .onChange(of: runtime.selected?.storageID) { _, _ in Task { await refresh() } }
        .onReceive(NotificationCenter.default.publisher(for: .paseoAssistantRequested)) { _ in Task { await refresh() } }
        .onDisappear { Task { await source?.stop() } }
    }
    @MainActor private func refresh() async {
        do { let client = try await runtime.availableClient(); key = client.selectedKey; sessions = try await client.list(); status = client.session.connected ? runtime.status : "Offline cached sessions; writes remain queued" }
        catch { key = nil; sessions = []; status = error.localizedDescription }
    }
}
