#if canImport(SwiftUI)
import SwiftUI

/// All native targets render the same authoritative session projection.
public struct NativeSessionView: View {
    public let key: SessionKey
    @Environment(\.scenePhase) private var scenePhase
    @State private var projection: SessionProjection?
    @State private var draft = ""
    @State private var status = ""
    @State private var approvals: [ApprovalRow] = []
    #if os(iOS)
    @State private var shortcutName = ""
    #endif
    public init(key: SessionKey) { self.key = key }
    public var body: some View {
        VStack {
            Text(projection?.title ?? "Paseo Session").font(.headline)
            ScrollView {
                VStack(alignment: .leading) {
                    ForEach(projection?.messages ?? []) { message in Text(message.role + ": " + message.text) }
                    Text(projection?.summary ?? "")
                }
            }
            TextField("Message or todo", text: $draft)
            HStack {
                Button("Send") { action(.message, draft) }
                Button("Todo") { action(.todo, draft) }
                Button("Seen") { action(.seen, String(projection?.revision ?? 0)) }
            }
            HStack {
                Button("Voice") { Task { do { try await SurfaceSession.native().voice(key: key, start: true, origin: "native") } catch { status = error.localizedDescription } } }
                Button("End Voice") { Task { do { try await SurfaceSession.native().voice(key: key, start: false, origin: "native") } catch { status = error.localizedDescription } } }
            }
            #if canImport(PhotosUI)
            ForEach(videoAttachments, id: \.path) { video in
                VideoCardView(video: video, localURL: localCopy(of: video))
            }
            #endif
            Text(status).font(.caption)
            ForEach(approvals) { approval in
                VStack {
                    Text(approval.title)
                    HStack { Button("Allow") { approve(approval.id, true) }; Button("Deny") { approve(approval.id, false) } }
                }
            }
            #if os(iOS)
            TextField("Allowlisted Shortcut name", text: $shortcutName)
            Button("Run Shortcut") {
                Task {
                    do {
                        guard let shortcuts = SurfaceSession.shortcuts else { throw SurfaceFailure("unavailable", "Target Shortcut allowlist is not configured") }
                        try await shortcuts.run(key: key, name: shortcutName, input: draft)
                        status = "Waiting for correlated Shortcut callback"
                    } catch { status = error.localizedDescription }
                }
            }
            #endif
            Button("Refresh") { Task { await refresh() } }
        }.padding().task(id: RefreshKey(key: key, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(nanoseconds: 5_000_000_000) } catch { return }
            }
        }
    }
    private var videoAttachments: [AttachedVideo] {
        (projection?.messages ?? []).flatMap { AttachedVideo.parse($0.text) }
    }
    private func localCopy(of video: AttachedVideo) -> URL? {
        let url = URL(fileURLWithPath: video.path)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }
    @MainActor private func refresh() async {
        do {
            let client = try await StandaloneRuntime.shared.availableClient(); try await client.flush(); projection = try await client.load(key); status = client.session.connected ? "" : "Offline cached session; writes remain queued"
            approvals = (client.session as? PaseoWebSocketSession)?.pendingApprovals.compactMap { value in
                guard value["agentId"] as? String == key.sessionID, let request = value["request"] as? [String: Any], let id = request["id"] as? String else { return nil }
                return ApprovalRow(id: id, title: request["title"] as? String ?? request["name"] as? String ?? "Pending permission")
            } ?? []
        }
        catch { projection = nil; approvals = []; status = error.localizedDescription }
    }
    @MainActor private func approve(_ id: String, _ allow: Bool) {
        Task {
            do {
                guard let transport = try SurfaceSession.native().session as? PaseoWebSocketSession else { throw SurfaceFailure("unsupported", "Approval transport unavailable") }
                try await transport.respondToPermission(key: key, requestID: id, allow: allow); status = "Approval sent; awaiting daemon resolution"
            } catch { status = error.localizedDescription }
        }
    }
    @MainActor private func action(_ kind: SessionActionKind, _ text: String) {
        Task {
            do {
                let client = try SurfaceSession.native()
                let action = try client.enqueue(key: key, kind: kind, text: text)
                draft = ""; status = "Saved locally"
                try await client.flush()
                status = client.outbox.entries.first(where: { $0.action == action })?.state == .acknowledged ? "Acknowledged" : "Queued or awaiting receipt"
                projection = try? await client.load(key)
            } catch { status = error.localizedDescription }
        }
    }
}
private struct RefreshKey: Hashable { let key: SessionKey; let active: Bool }
private struct ApprovalRow: Identifiable { let id: String; let title: String }
#endif
