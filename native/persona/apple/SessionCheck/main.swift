import Foundation
import PersonaSurfaces

@MainActor final class TestSession: PaseoNativeSession {
    let ownerID = "owner"
    var connected = true
    var allowed = true
    var actions: [SessionAction] = []
    var wrongRevision = false
    var wrongAnswer = false
    var answerDelay: UInt64 = 0
    var foreignAck: SessionAction?
    func authorized(_ operation: String) -> Bool { allowed }
    func sessions() async throws -> [SessionProjection] { [] }
    func projection(_ key: SessionKey) async throws -> SessionProjection {
        .init(key: key, revision: 1, title: "Test", messages: [], summary: "Summary", updatedAt: .now)
    }
    func perform(_ action: SessionAction) async throws -> SessionAck {
        actions.append(action)
        return .init(action: foreignAck ?? action, revision: action.revision + (wrongRevision ? 1 : 0))
    }
    func answer(key: SessionKey, requestID: String, deadline: Date) async throws -> SessionAnswer {
        if answerDelay > 0 { try await Task.sleep(nanoseconds: answerDelay) }
        return .init(key: key, requestID: wrongAnswer ? "other" : requestID, text: "Actual answer")
    }
    func voice(key: SessionKey, start: Bool, origin: String) async throws {}
}

@main struct SessionCheck {
    @MainActor static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let key = SessionKey(ownerID: "owner", serverID: "server", sessionID: "agent")
        let session = TestSession()
        let client = try NativeSessionClient(session: session, directory: root)
        session.connected = false
        let action = try client.enqueue(key: key, kind: .message, text: "offline", id: "message-1")
        _ = try client.enqueue(key: key, kind: .seen, text: "7", id: "seen-1")
        _ = try client.enqueue(key: key, kind: .todo, text: "finish", id: "todo-1")
        try client.restore(key)
        let reopened = try NativeSessionClient(session: session, directory: root)
        precondition(reopened.selectedKey == key && reopened.outbox.entries.count == 3)
        try await reopened.flush()
        precondition(session.actions.isEmpty)
        session.connected = true
        try await reopened.flush()
        precondition(session.actions.count == 3 && reopened.outbox.entries.allSatisfy { $0.state == .acknowledged })
        do { _ = try reopened.enqueue(key: key, kind: .message, text: "replay", id: action.id); fatalError("ID replay") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        let pending = try reopened.enqueue(key: key, kind: .message, text: "uncertain", id: "unknown")
        session.wrongRevision = true
        do { try await reopened.flush(); fatalError("ACK revision mismatch") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        let recovered = try NativeSessionClient(session: session, directory: root)
        precondition(recovered.outbox.entries.first { $0.action.id == pending.id }?.state == .unknown)
        session.wrongRevision = false
        try await recovered.flush()
        precondition(session.actions.count == 4)
        try recovered.outbox.acknowledge(.init(action: pending, revision: pending.revision))
        session.allowed = false
        do { _ = try recovered.enqueue(key: key, kind: .seen, text: "8"); fatalError("revocation") }
        catch let error as SurfaceFailure { precondition(error.code == "permission_denied") }
        session.allowed = true
        let expired = try recovered.enqueue(key: key, kind: .todo, text: "stale", expiresAt: .distantPast)
        try await recovered.flush()
        precondition(recovered.outbox.entries.first { $0.action.id == expired.id }?.state == .expired)
        let alien = SessionKey(ownerID: "other", serverID: "server", sessionID: "agent")
        do { _ = try recovered.enqueue(key: alien, kind: .message, text: "wrong owner"); fatalError("owner") }
        catch let error as SurfaceFailure { precondition(error.code == "permission_denied") }
        let answer = try await recovered.ask(key: key, question: "What happened?")
        precondition(answer == "Actual answer")
        session.wrongAnswer = true
        do { _ = try await recovered.ask(key: key, question: "Correlate"); fatalError("Wrong answer correlation") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        session.wrongAnswer = false; session.answerDelay = 1_000_000_000
        let started = Date.now
        let timedOut = try await recovered.ask(key: key, question: "Bounded", timeout: 0.02)
        precondition(timedOut == nil && Date.now.timeIntervalSince(started) < 0.5)
        session.answerDelay = 0
        let cross = try recovered.enqueue(key: key, kind: .message, text: "Cross receipt", id: "cross")
        session.foreignAck = action
        do { try await recovered.flush(); fatalError("Cross-action ACK") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        precondition(recovered.outbox.entries.first { $0.action == cross }?.state == .unknown)
        session.foreignAck = nil

        let ledger = try RecordingLedger(directory: root.appendingPathComponent("recordings"), ownerID: "owner")
        let source = root.appendingPathComponent("audio.m4a")
        try Data([1, 2, 3, 4]).write(to: source)
        let segment = try ledger.stage(key: key, recordingID: "day", revision: 2, index: 0, source: source, expiresAt: .now.addingTimeInterval(3600))
        let ledgerAgain = try RecordingLedger(directory: root.appendingPathComponent("recordings"), ownerID: "owner")
        precondition(ledgerAgain.pending.count == 1 && FileManager.default.fileExists(atPath: ledgerAgain.file(segment).path))
        do { try ledgerAgain.acknowledge(.init(segment: segment, revision: 1)); fatalError("stale recording ACK") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        try ledgerAgain.acknowledge(.init(segment: segment, revision: 2))
        precondition(!FileManager.default.fileExists(atPath: ledgerAgain.file(segment).path))
        try ledgerAgain.acknowledge(.init(segment: segment, revision: 2))
        do { _ = try ledgerAgain.stage(key: key, recordingID: "day", revision: 2, index: 0, source: source, expiresAt: .now); fatalError("recording replay") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        let stale = try ledgerAgain.stage(key: key, recordingID: "day", revision: 3, index: 1, source: source, expiresAt: .distantPast)
        try ledgerAgain.expire(now: .now)
        precondition(ledgerAgain.pending.isEmpty && !FileManager.default.fileExists(atPath: ledgerAgain.file(stale).path))
        let finalLedger = try RecordingLedger(directory: root.appendingPathComponent("recordings"), ownerID: "owner")
        precondition(finalLedger.entries.count == 2)
        let shortcutFile = root.appendingPathComponent("shortcuts.json")
        let shortcuts = try ShortcutCoordinator(file: shortcutFile, ownerID: "owner", allowlist: ["Daily Summary"], authorize: { $0.ownerID == "owner" && session.allowed })
        do { _ = try shortcuts.launch(key: key, name: "Delete Files", input: ""); fatalError("Shortcut allowlist") }
        catch let error as SurfaceFailure { precondition(error.code == "permission_denied") }
        let url = try shortcuts.launch(key: key, name: "Daily Summary", input: "&name=untrusted", id: "correlated")
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        precondition(query.first { $0.name == "name" }?.value == "Daily Summary")
        let callback = URL(string: query.first { $0.name == "x-success" }!.value!)!
        let reopenedShortcuts = try ShortcutCoordinator(file: shortcutFile, ownerID: "owner", allowlist: ["Daily Summary"], authorize: { $0.ownerID == "owner" && session.allowed })
        session.allowed = false
        do { _ = try reopenedShortcuts.callback(callback); fatalError("Shortcut revoked") }
        catch let error as SurfaceFailure { precondition(error.code == "permission_denied") }
        session.allowed = true
        let shortcutResult = try reopenedShortcuts.callback(callback)
        precondition(shortcutResult.state == .succeeded)
        do { _ = try shortcuts.callback(callback); fatalError("Shortcut replay") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        do { _ = try shortcuts.callback(URL(string: "paseo-persona://shortcut?id=other&status=success")!); fatalError("Shortcut correlation") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        let soon = Date.now.addingTimeInterval(1)
        _ = try shortcuts.launch(key: key, name: "Daily Summary", input: "", id: "expires", expiresAt: soon)
        try shortcuts.expire(now: soon.addingTimeInterval(1))
        precondition(shortcuts.requests.last?.state == .expired)
        do { _ = try shortcuts.launch(key: key, name: "Daily Summary", input: "", id: "expires"); fatalError("Expired replay") }
        catch let error as SurfaceFailure { precondition(error.code == "conflict") }
        print("Shortcuts checks: allowlist, URL injection, file reopen, revocation, exact correlation, callback replay, expiry tombstone passed")
        print("Native session checks: offline file reopen, all action kinds, exact ACK, replay, uncertainty, expiry, owner/revocation, answer; recording file ACK/revision/tombstone/expiry passed")
    }
}
