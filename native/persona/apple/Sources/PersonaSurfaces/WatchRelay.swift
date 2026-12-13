#if canImport(WatchConnectivity) && (os(iOS) || os(watchOS))
import WatchConnectivity
import Foundation

/// WC is only a companion projection/file channel, not the Watch session backend.
@MainActor public final class WatchRelay: NSObject, WCSessionDelegate {
    public static let shared = WatchRelay()
    public var ledger: RecordingLedger?
    public var authorize: ((SessionKey) -> Bool)?
    public var summaryAuthorized: ((SessionKey) -> Bool)?
    public var summary: ((SessionProjection) -> Void)?
    public private(set) var latestSummary: SessionProjection?
    private var summaryFile: DurableFile<SessionProjection?>?
    /// Parent durably imports bytes using its existing recording transport before ACK.
    public var importRecording: ((RecordingSegment, URL) async throws -> RecordingAck)?
    private let session = WCSession.default
    public var contentPending: Bool { session.hasContentPending }
    private override init() { super.init(); if WCSession.isSupported() { session.delegate = self; session.activate() } }
    public func configureSummary(file: URL) throws {
        summaryFile = try DurableFile(file: file, initial: nil)
        latestSummary = try summaryFile?.read()
    }
    public func clearSummary() { latestSummary = nil; summaryFile = nil }
    public func publish(_ projection: SessionProjection) throws {
        guard summaryAuthorized?(projection.key) == true else { throw SurfaceFailure("permission_denied", "Summary not authorized") }
        guard session.activationState == .activated else { throw SurfaceFailure("unavailable", "WatchConnectivity inactive") }
        let safe = SessionProjection(key: projection.key, revision: projection.revision, title: String(projection.title.prefix(200)), messages: [], summary: String(projection.summary.prefix(2000)), updatedAt: projection.updatedAt)
        try session.updateApplicationContext(["summary": JSONEncoder().encode(safe)])
    }
    public func transfer(_ segment: RecordingSegment) throws {
        guard segment.valid, let ledger, authorize?(segment.key) == true, segment.expiresAt > .now else { throw SurfaceFailure("permission_denied", "Recording transfer not authorized") }
        guard session.activationState == .activated else { throw SurfaceFailure("unavailable", "WatchConnectivity inactive; recording remains on disk") }
        try ledger.verify(segment)
        if session.outstandingFileTransfers.contains(where: { $0.file.metadata?["id"] as? String == segment.identity }) { return }
        session.transferFile(ledger.file(segment), metadata: ["id": segment.identity, "segment": try JSONEncoder().encode(segment)])
    }
    public nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard let data = applicationContext["summary"] as? Data, data.count <= 32768,
              let snapshot = try? JSONDecoder().decode(SessionProjection.self, from: data), snapshot.revision > 0 else { return }
        Task { @MainActor in
            guard self.summaryAuthorized?(snapshot.key) == true, snapshot.updatedAt > .now.addingTimeInterval(-86400) else { return }
            if let old = self.latestSummary, old.key == snapshot.key, old.revision > snapshot.revision { return }
            do {
                try self.summaryFile?.update { $0 = snapshot }
                self.latestSummary = snapshot; self.summary?(snapshot)
            } catch { return }
        }
    }
    public nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        guard let data = userInfo["ack"] as? Data, data.count <= 32768, let ack = try? JSONDecoder().decode(RecordingAck.self, from: data) else { return }
        Task { @MainActor in
            guard self.authorize?(ack.segment.key) == true else { return }
            try? self.ledger?.acknowledge(ack)
        }
    }
    public nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let data = file.metadata?["segment"] as? Data, data.count <= 32768,
              let segment = try? JSONDecoder().decode(RecordingSegment.self, from: data), segment.valid, segment.expiresAt > .now else { return }
        // WC deletes its temporary URL when this delegate returns: copy synchronously.
        let retained = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        do { try FileManager.default.copyItem(at: file.fileURL, to: retained) } catch { return }
        Task { @MainActor in
            defer { try? FileManager.default.removeItem(at: retained) }
            do {
                guard self.authorize?(segment.key) == true, let importRecording = self.importRecording else { return }
                let bytes = try Data(contentsOf: retained)
                guard bytes.count == segment.bytes, digest(bytes) == segment.hash else { return }
                let ack = try await importRecording(segment, retained)
                guard self.authorize?(segment.key) == true, ack.segment == segment, ack.revision == segment.revision else { return }
                self.session.transferUserInfo(["ack": try JSONEncoder().encode(ack)])
            } catch { /* Missing ACK leaves the Watch segment retryable. */ }
        }
    }
    public nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        guard activationState == .activated else { return }
        Task { @MainActor in
            try? self.ledger?.expire(now: .now)
            for segment in self.ledger?.pending ?? [] { try? self.transfer(segment) }
        }
    }
    #if os(iOS)
    public nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    public nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    #endif
}
#endif
