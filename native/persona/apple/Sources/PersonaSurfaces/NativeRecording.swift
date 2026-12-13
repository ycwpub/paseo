#if canImport(AVFoundation) && (os(iOS) || os(watchOS))
import AVFoundation
import Foundation

private struct CaptureDraft: Codable { let key: SessionKey; let recordingID: String; let index: Int; let name: String; let expiresAt: Date }
/// AVAudioRecorder writes bounded AAC segments. Transfer completion never deletes audio.
@MainActor public final class NativeRecordingDriver {
    public let ledger: RecordingLedger
    public var segmentReady: ((RecordingSegment) throws -> Void)?
    public private(set) var failure: String?
    private let client: NativeSessionClient
    private let directory: URL
    private let draft: DurableFile<CaptureDraft?>
    private var recorder: AVAudioRecorder?
    private var key: SessionKey?
    private var recordingID = ""
    private var index = 0
    private var paused = false
    private var positionMs = 0
    private var segmentStartedAt: Date?
    private var timer: Task<Void, Never>?
    private var transferring = false
    #if os(iOS)
    private let activity = PaseoLiveActivity()
    #endif
    public init(client: NativeSessionClient, directory: URL) throws {
        self.client = client; self.directory = directory
        ledger = try RecordingLedger(directory: directory, ownerID: client.session.ownerID)
        draft = try DurableFile(file: directory.appendingPathComponent("capture.json"), initial: nil)
        if let left = try draft.read() {
            guard left.key.ownerID == client.session.ownerID, UUID(uuidString: left.recordingID) != nil, left.index >= 0,
                  left.name == "capture-" + left.recordingID + "-" + String(left.index) + ".m4a" else { throw SurfaceFailure("permission_denied", "Interrupted recording owner or file mismatch") }
            let file = directory.appendingPathComponent(left.name)
            if FileManager.default.fileExists(atPath: file.path) {
                if let prior = ledger.entries.first(where: { $0.segment.key == left.key && $0.segment.recordingID == left.recordingID && $0.segment.index == left.index && $0.segment.revision == 1 }) {
                    guard digest(try Data(contentsOf: file)) == prior.segment.hash else { throw SurfaceFailure("conflict", "Interrupted recording bytes changed") }
                } else {
                    _ = try ledger.stage(key: left.key, recordingID: left.recordingID, revision: 1, index: left.index, source: file, expiresAt: left.expiresAt)
                }
                try FileManager.default.removeItem(at: file)
            }
            try draft.update { $0 = nil }
            try ledger.expire(now: .now)
        }
    }
    public func command(key: SessionKey, kind: SessionActionKind) async throws {
        try client.require(key, "session." + kind.rawValue)
        switch kind {
        case .recordingStart:
            guard self.key == nil else { throw SurfaceFailure("conflict", "A recording is already active") }
            let granted = await withCheckedContinuation { continuation in
                AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
            }
            guard granted else { throw SurfaceFailure("permission_denied", "Microphone access denied") }
            try client.require(key, "session.recordingStart")
            try AVAudioSession.sharedInstance().setCategory(.record, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
            self.key = key; recordingID = UUID().uuidString; index = 0; paused = false; positionMs = 0; segmentStartedAt = nil
            do { try beginSegment() } catch { self.key = nil; try? AVAudioSession.sharedInstance().setActive(false); throw error }
            #if os(iOS)
            try? activity.start(key: key, snapshot: .init(revision: 1, title: "Paseo recording", detail: "Recording microphone", updatedAt: .now))
            #endif
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { return }
                    guard let self, let key = self.key else { return }
                    do {
                        try self.client.require(key, "session.recordingStart")
                        if !self.paused { try self.seal(); try self.beginSegment() }
                    } catch {
                        self.failure = error.localizedDescription
                        try? self.seal(); self.recorder?.stop(); self.recorder = nil; self.key = nil
                        try? AVAudioSession.sharedInstance().setActive(false)
                        #if os(iOS)
                        await self.activity.end()
                        #endif
                        return
                    }
                }
            }
        case .recordingPause:
            guard self.key == key, !paused else { throw SurfaceFailure("conflict", "No matching active recording") }
            try seal(); paused = true
            #if os(iOS)
            try? await activity.update(.init(revision: 1, title: "Paseo recording", detail: "Paused", updatedAt: .now), paused: true)
            #endif
        case .recordingResume:
            guard self.key == key, paused else { throw SurfaceFailure("conflict", "No matching paused recording") }
            try beginSegment(); paused = false
        case .recordingStop:
            guard self.key == key else { throw SurfaceFailure("conflict", "No matching recording") }
            timer?.cancel(); timer = nil; try seal(); self.key = nil
            try AVAudioSession.sharedInstance().setActive(false)
            #if os(iOS)
            await activity.end()
            #endif
        case .recordingBookmark:
            guard self.key == key else { throw SurfaceFailure("conflict", "No matching recording") }
            let position = positionMs + (segmentStartedAt.map { max(0, Int(Date.now.timeIntervalSince($0) * 1000)) } ?? 0)
            try client.enqueue(key: key, kind: kind, text: "\(recordingID)|\(position)")
            try await client.flush()
            return
        default: throw SurfaceFailure("invalid_request", "Not a recording action")
        }
        try client.enqueue(key: key, kind: kind, text: recordingID)
        try await client.flush()
    }
    public func retryTransfers() throws {
        try ledger.expire(now: .now)
        for segment in ledger.pending { try client.require(segment.key, "session.recordingTransfer"); try ledger.verify(segment); try segmentReady?(segment) }
    }
    public func drainTransfers(_ transfer: any PaseoNativeRecordingTransfer) async throws {
        while transferring { try await Task.sleep(nanoseconds: 50_000_000); try Task.checkCancellation() }
        transferring = true; defer { transferring = false }
        try ledger.expire(now: .now)
        while let segment = ledger.pending.sorted(by: { $0.recordingID == $1.recordingID ? $0.index < $1.index : $0.recordingID < $1.recordingID }).first {
            try client.require(segment.key, "session.recordingTransfer"); try ledger.verify(segment)
            let ack = try await transfer.importRecording(segment, file: ledger.file(segment))
            try client.require(segment.key, "session.recordingTransfer"); try ledger.acknowledge(ack)
        }
    }
    public func cancel() {
        timer?.cancel(); try? seal(); recorder?.stop(); recorder = nil; key = nil
        segmentReady = nil
        try? AVAudioSession.sharedInstance().setActive(false)
        #if os(iOS)
        Task { await activity.end() }
        #endif
    }
    private func beginSegment() throws {
        let file = directory.appendingPathComponent("capture-" + recordingID + "-" + String(index) + ".m4a")
        guard let key else { throw SurfaceFailure("conflict", "Recording session missing") }
        try draft.update { $0 = .init(key: key, recordingID: recordingID, index: index, name: file.lastPathComponent, expiresAt: .now.addingTimeInterval(7 * 86400)) }
        let next = try AVAudioRecorder(url: file, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64000])
        guard next.record() else { throw SurfaceFailure("native_error", "Microphone recording did not start") }
        recorder = next
        segmentStartedAt = Date.now
    }
    private func seal() throws {
        guard let recorder, let key else { return }
        if let segmentStartedAt { positionMs += max(0, Int(Date.now.timeIntervalSince(segmentStartedAt) * 1000)); self.segmentStartedAt = nil }
        recorder.stop(); self.recorder = nil
        let segment = try ledger.stage(key: key, recordingID: recordingID, revision: 1, index: index, source: recorder.url, expiresAt: .now.addingTimeInterval(7 * 86400))
        index += 1
        try FileManager.default.removeItem(at: recorder.url)
        try draft.update { $0 = nil }
        try segmentReady?(segment)
    }
}

@MainActor enum RecordingRuntime {
    static var driver: NativeRecordingDriver?
    static var relay: WatchRelay?
    static func install(client: NativeSessionClient, directory: URL) throws {
        driver?.cancel()
        let next = try NativeRecordingDriver(client: client, directory: directory.appendingPathComponent("recordings"))
        driver = next
        let connection = WatchRelay.shared
        connection.summaryAuthorized = { key in (try? client.require(key, "session.read")) != nil }
        try connection.configureSummary(file: directory.appendingPathComponent("watch-summary.json"))
        connection.authorize = { key in (try? client.require(key, "session.recordingTransfer")) != nil }
        if let transfer = client.session as? any PaseoNativeRecordingTransfer {
            connection.importRecording = { segment, file in
                try client.require(segment.key, "session.recordingTransfer")
                return try await transfer.importRecording(segment, file: file)
            }
            next.segmentReady = { [weak next] _ in
                guard let next else { return }
                Task {
                    do {
                        try await next.drainTransfers(transfer)
                    } catch { /* Keep the segment pending for explicit retry. */ }
                }
            }
            if let socket = transfer as? PaseoWebSocketSession {
                socket.beforeRecordingControl = { [weak next, weak socket] _ in
                    guard let next, let socket else { throw SurfaceFailure("unavailable", "Recording driver revoked") }
                    try await next.drainTransfers(socket)
                }
            }
        }
        #if os(watchOS)
        connection.ledger = next.ledger
        if !(client.session is any PaseoNativeRecordingTransfer) { next.segmentReady = { segment in try connection.transfer(segment) } }
        relay = connection
        #endif
        SurfaceSession.recording = { key, kind in try await next.command(key: key, kind: kind) }
    }
    static func revoke() {
        driver?.cancel(); driver = nil
        let connection = WatchRelay.shared
        connection.ledger = nil; connection.authorize = nil; connection.importRecording = nil; connection.summaryAuthorized = nil; connection.summary = nil
        connection.clearSummary()
        relay = nil
    }
}
#endif
