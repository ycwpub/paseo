import Foundation
import PersonaSurfaces
import AVFoundation

private func XCTAssertTrue(_ value: Bool) { precondition(value) }
private func XCTAssertFalse(_ value: Bool) { precondition(!value) }
private func XCTAssertNil<T>(_ value: T?) { precondition(value == nil) }
private func XCTAssertNotNil<T>(_ value: T?) { precondition(value != nil) }
private func XCTAssertEqual<T: Equatable>(_ a: T, _ b: T) { precondition(a == b, "Expected \(b), got \(a)") }
private func XCTFail(_ message: String) -> Never { fatalError(message) }
private func XCTAssertThrowsError<T>(_ value: @autoclosure () throws -> T) {
    do { _ = try value(); XCTFail("Expected failure") } catch {}
}

@main @MainActor struct TransportCheck {
    static func main() async throws {
        let tests = TransportTests()
        defer { tests.cleanup() }
        try await tests.testNoEnrollmentCannotConnect()
        try tests.testInsecureRemoteAndEmbeddedCredentialsRejected()
        try await tests.testRealSocketHandshakePersistenceAndReconnect()
        try await tests.testCorruptCorrelationAndLateRepliesDoNotAcknowledge()
        try await tests.testRejectedCredentialsAndWrongHostNeverBecomeConnected()
        try await tests.testDisconnectCancellationAndRevocation()
        try await tests.testRealRecordingBytesAndReplay()
        try await tests.testStandaloneRegistrationAndHostIsolation()
        print("PASS: real URLSession WebSocket handshake, correlation, persistence, reconnect and admission")
    }
}
@MainActor final class TransportTests {
    private var teardowns: [() -> Void] = []
    func cleanup() { for block in teardowns { block() } }
    func testNoEnrollmentCannotConnect() async throws {
        let store = try HostProfileStore(directory: directory())
        XCTAssertNil(try store.selected())
    }
    func testStandaloneRegistrationAndHostIsolation() async throws {
        let fixture = try WSFixture(); defer { fixture.stop() }
        let folder = directory(); let credentials = TestCredentials()
        let runtime = StandaloneRuntime(directory: folder, credentials: credentials)
        do { try await runtime.prepare(); XCTFail("Unenrolled runtime opened") } catch {}
        let first = try fixture.profile()
        try runtime.enroll(first, credential: .localCredential("fixture-token")); try await runtime.select(first.id)
        let client = try SurfaceSession.native(); let key = try await client.list()[0].key; try client.restore(key)
        try await Task.sleep(nanoseconds: 20_000_000)
        let transport = runtime.transport!
        XCTAssertEqual(transport.pendingApprovals.count, 1)
        try await transport.respondToPermission(key: key, requestID: "approval", allow: true)
        try await Task.sleep(nanoseconds: 20_000_000); XCTAssertEqual(transport.pendingApprovals.count, 0)
        runtime.disconnect()
        do { _ = try SurfaceSession.native(); XCTFail("Disconnect left runtime registered") } catch {}
        try await runtime.connect(); XCTAssertEqual(try SurfaceSession.native().selectedKey, key)
        let second = try EnrolledHostProfile(id: "second", ownerID: first.ownerID, serverID: first.serverID, endpoint: first.endpoint, clientID: "second-native", name: "Second")
        try runtime.enroll(second, credential: .localCredential("fixture-token")); try await runtime.select(second.id)
        XCTAssertNil(try SurfaceSession.native().selectedKey)
        let secondClient = try SurfaceSession.native(); let secondKey = try await secondClient.list()[0].key
        _ = try await secondClient.load(secondKey)
        fixture.stop(); runtime.transport?.disconnect()
        let cached = try await runtime.availableClient()
        XCTAssertEqual(try await cached.list().count, 1); XCTAssertFalse(cached.session.connected)
        let queued = try cached.enqueue(key: secondKey, kind: .message, text: "genuinely offline")
        try await cached.flush(); XCTAssertEqual(cached.outbox.entries.first(where: { $0.action == queued })?.state, .pending)
        try runtime.remove(second); XCTAssertNil(try HostProfileStore(directory: folder).selected())
        let metadata = try String(contentsOf: folder.appendingPathComponent("hosts.json"), encoding: .utf8)
        XCTAssertFalse(metadata.contains("fixture-token")); XCTAssertNil(credentials.values[second.storageID])
        runtime.disconnect()
    }
    func testRealRecordingBytesAndReplay() async throws {
        let fixture = try WSFixture(); defer { fixture.stop() }
        let folder = directory()
        let session = try PaseoWebSocketSession(profile: fixture.profile(), credential: .localCredential("fixture-token"), directory: folder)
        try await session.connect()
        let key = try await session.sessions()[0].key
        let id = UUID().uuidString
        _ = try await session.perform(.init(id: "record-start", key: key, revision: 1, kind: .recordingStart, text: id, expiresAt: .now.addingTimeInterval(60)))
        let source = folder.appendingPathComponent("sample.m4a")
        let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 24000)!
        buffer.frameLength = 24000
        for index in 0..<24000 { buffer.floatChannelData![0][index] = Float(sin(Double(index) * 0.04) * 0.1) }
        do {
            let file = try AVAudioFile(forWriting: source, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64000])
            try file.write(from: buffer)
        }
        let ledger = try RecordingLedger(directory: folder.appendingPathComponent("recordings"), ownerID: key.ownerID)
        let segment = try ledger.stage(key: key, recordingID: id, revision: 1, index: 0, source: source, expiresAt: .now.addingTimeInterval(60))
        let ack = try await session.importRecording(segment, file: ledger.file(segment))
        session.disconnect(); try await session.connect()
        let repeated = try await session.importRecording(segment, file: ledger.file(segment))
        XCTAssertEqual(repeated.segment, ack.segment)
        try ledger.acknowledge(repeated)
        XCTAssertFalse(FileManager.default.fileExists(atPath: ledger.file(segment).path))
        _ = try await session.perform(.init(id: "record-pause", key: key, revision: 1, kind: .recordingPause, text: id, expiresAt: .now.addingTimeInterval(60)))
        _ = try await session.perform(.init(id: "record-resume", key: key, revision: 1, kind: .recordingResume, text: id, expiresAt: .now.addingTimeInterval(60)))
        _ = try await session.perform(.init(id: "record-stop", key: key, revision: 1, kind: .recordingStop, text: id, expiresAt: .now.addingTimeInterval(60)))
        session.disconnect()
    }
    func testInsecureRemoteAndEmbeddedCredentialsRejected() throws {
        for endpoint in ["ws://example.com/ws", "wss://user:secret@example.com/ws", "wss://example.com/ws?token=secret", "https://example.com"] {
            XCTAssertThrowsError(try EnrolledHostProfile(id: "host", ownerID: "owner", serverID: "server", endpoint: URL(string: endpoint)!, clientID: "native", name: "Host"))
        }
    }
    func testRealSocketHandshakePersistenceAndReconnect() async throws {
        let fixture = try WSFixture()
        defer { fixture.stop() }
        let folder = directory()
        let profile = try fixture.profile()
        let store = try HostProfileStore(directory: folder)
        try store.save(profile); try store.select(profile.id)
        XCTAssertEqual(try HostProfileStore(directory: folder).selected(), profile)
        let session = try PaseoWebSocketSession(profile: profile, credential: .localCredential("fixture-token"), directory: folder)
        try await session.connect()
        XCTAssertTrue(session.connected)
        XCTAssertTrue(session.authorized("session.message"))
        let client = try NativeSessionClient(session: session, directory: folder)
        let rows = try await client.list()
        XCTAssertEqual(rows.count, 1)
        let key = rows[0].key
        try await client.voice(key: key, start: true, origin: "test")
        try await client.voice(key: key, start: false, origin: "test")
        XCTAssertEqual(key.serverID, "server")
        _ = try await client.load(key)
        let message = try client.enqueue(key: key, kind: .message, text: "hello", id: "persisted-message")
        let todo = try client.enqueue(key: key, kind: .todo, text: "real todo", id: "persisted-todo")
        try await client.flush()
        XCTAssertEqual(client.outbox.entries.filter { $0.state == .acknowledged }.count, 2)
        XCTAssertEqual(try await session.answer(key: key, requestID: message.id, deadline: .now.addingTimeInterval(2)).text, "fixture answer")
        session.disconnect()
        XCTAssertFalse(session.connected)
        let reopened = try NativeSessionClient(session: session, directory: folder)
        XCTAssertEqual(reopened.selectedKey, key)
        XCTAssertEqual(reopened.outbox.entries.first { $0.action == todo }?.state, .acknowledged)
        let queued = try reopened.enqueue(key: key, kind: .message, text: "after reconnect")
        try await reopened.flush()
        XCTAssertEqual(reopened.outbox.entries.first { $0.action == queued }?.state, .pending)
        try await session.connect(); try await reopened.flush()
        XCTAssertEqual(reopened.outbox.entries.first { $0.action == queued }?.state, .acknowledged)
        session.disconnect()
    }
    func testCorruptCorrelationAndLateRepliesDoNotAcknowledge() async throws {
        let fixture = try WSFixture(); defer { fixture.stop() }
        let session = try PaseoWebSocketSession(profile: fixture.profile(), credential: .localCredential("fixture-token"), directory: directory(), requestTimeout: 0.15)
        try await session.connect()
        do { _ = try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: ["fixture": "wrong"]); XCTFail("Wrong operation accepted") }
        catch { XCTAssertEqual((error as? SurfaceFailure)?.code, "conflict") }
        do { _ = try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: ["fixture": "late"], requestID: "retired"); XCTFail("Late reply accepted") }
        catch { XCTAssertEqual((error as? SurfaceFailure)?.code, "timeout") }
        do { _ = try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: [:], requestID: "retired"); XCTFail("Retired ID reused") }
        catch { XCTAssertEqual((error as? SurfaceFailure)?.code, "conflict") }
        try await Task.sleep(nanoseconds: 400_000_000)
        let value = try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: [:])
        XCTAssertNotNil(value as? [Any])
        session.disconnect()
    }
    func testDisconnectCancellationAndRevocation() async throws {
        let fixture = try WSFixture(); defer { fixture.stop() }
        let session = try PaseoWebSocketSession(profile: fixture.profile(), credential: .localCredential("fixture-token"), directory: directory())
        try await session.connect()
        let work = Task { try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: ["fixture": "pending"]) }
        try await Task.sleep(nanoseconds: 30_000_000); session.disconnect()
        do { _ = try await work.value; XCTFail("Disconnected request succeeded") } catch {}
        try await session.connect()
        let cancelled = Task { try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: ["fixture": "pending"]) }
        try await Task.sleep(nanoseconds: 30_000_000); cancelled.cancel()
        do { _ = try await cancelled.value; XCTFail("Cancelled request succeeded") } catch {}
        do { _ = try await session.persona(lane: "query", module: "personal-tasks", operation: "listTodos", input: ["fixture": "revoke"]); XCTFail("Revoked query succeeded") }
        catch { XCTAssertEqual((error as? SurfaceFailure)?.code, "permission_denied") }
        XCTAssertFalse(session.authorized("session.message")); session.disconnect()
        XCTAssertFalse(session.authorized("session.read"))
    }
    func testRejectedCredentialsAndWrongHostNeverBecomeConnected() async throws {
        let fixture = try WSFixture(); defer { fixture.stop() }
        let session = try PaseoWebSocketSession(profile: fixture.profile(), credential: .localCredential("wrong"), directory: directory())
        do { try await session.connect(); XCTFail("Unauthorized connection accepted") } catch {}
        XCTAssertFalse(session.connected)
        let wrong = try EnrolledHostProfile(id: "other", ownerID: "owner", serverID: "different", endpoint: fixture.url, clientID: "native", name: "Other")
        let other = try PaseoWebSocketSession(profile: wrong, credential: .localCredential("fixture-token"), directory: directory())
        do { try await other.connect(); XCTFail("Wrong server accepted") } catch {}
        XCTAssertFalse(other.connected)
    }
    private func directory() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        teardowns.append { try? FileManager.default.removeItem(at: url) }
        return url
    }
}
private final class TestCredentials: HostCredentialStore {
    var values: [String: HostCredential] = [:]
    func save(_ credential: HostCredential, for profile: EnrolledHostProfile) throws { values[profile.storageID] = credential }
    func load(_ profile: EnrolledHostProfile) throws -> HostCredential {
        guard let value = values[profile.storageID] else { throw SurfaceFailure("permission_denied", "Test credential missing") }; return value
    }
    func remove(_ profile: EnrolledHostProfile) throws { values.removeValue(forKey: profile.storageID) }
}

private final class WSFixture {
    let process = Process()
    let url: URL
    init() throws {
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        process.arguments = ["node", "--import", "tsx", root.appendingPathComponent("Fixtures/server.mjs").path]
        process.standardOutput = pipe
        try process.run()
        let data = pipe.fileHandleForReading.availableData
        guard let line = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), let endpoint = URL(string: line) else {
            process.terminate(); throw SurfaceFailure("fixture", "WebSocket fixture did not start")
        }
        url = endpoint
    }
    func profile() throws -> EnrolledHostProfile {
        try .init(id: "host", ownerID: "owner", serverID: "server", endpoint: url, clientID: "native", name: "Fixture")
    }
    func stop() { if process.isRunning { process.terminate(); process.waitUntilExit() } }
}
