#if canImport(SwiftUI)
import SwiftUI

public struct HostSettingsView: View {
    @ObservedObject private var runtime = StandaloneRuntime.shared
    @State private var name = ""
    @State private var endpoint = ""
    @State private var serverID = ""
    @State private var ownerID = ""
    @State private var secret = ""
    @State private var password = false
    @State private var shortcut = ""
    @State private var failure = ""
    public init() {}
    public var body: some View {
        VStack(alignment: .leading) {
            Text("Enrolled Host Settings").font(.headline)
            Text(runtime.status)
            ForEach(runtime.profiles) { host in
                HStack {
                    Button(host.name + (runtime.selected?.id == host.id ? " (selected)" : "")) { Task { do { try await runtime.select(host.id) } catch { failure = error.localizedDescription } } }
                    Button("Revoke") { do { try runtime.remove(host) } catch { failure = error.localizedDescription } }
                }
            }
            TextField("Host name", text: $name)
            TextField("Enrolled wss endpoint", text: $endpoint)
            TextField("Pinned server ID", text: $serverID)
            TextField("Enrolled owner ID", text: $ownerID)
            Toggle("Use daemon password instead of enrollment token", isOn: $password)
            SecureField("Credential (device Keychain only)", text: $secret)
            Button("Save Enrollment") {
                do {
                    guard let url = URL(string: endpoint) else { throw SurfaceFailure("invalid_request", "Invalid host URL") }
                    let host = try EnrolledHostProfile(id: UUID().uuidString, ownerID: ownerID, serverID: serverID, endpoint: url, clientID: UUID().uuidString, name: name)
                    try runtime.enroll(host, credential: password ? .password(secret) : .localCredential(secret)); secret = ""; failure = "Enrollment saved. Select the host to authenticate."
                } catch { secret = ""; failure = error.localizedDescription }
            }
            HStack {
                Button("Connect") { Task { do { try await runtime.connect() } catch { failure = error.localizedDescription } } }
                Button("Disconnect") { runtime.disconnect() }
            }
            #if os(iOS)
            TextField("Explicitly allow Shortcut", text: $shortcut)
            Button("Allow Shortcut on Selected Host") { do { try runtime.allowShortcut(shortcut); shortcut = "" } catch { failure = error.localizedDescription } }
            #endif
            Text(failure).font(.caption)
        }.padding()
    }
}
#endif
