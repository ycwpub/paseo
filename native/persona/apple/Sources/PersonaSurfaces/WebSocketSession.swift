import Foundation
#if canImport(AVFoundation)
import AVFoundation
#endif

private struct SessionCheckpoint: Codable {
    let profileID: String
    var permissions: Set<String> = []
    var operations: [String: [String: [String]]] = [:]
    var projections: [SessionProjection] = []
    var recordingStarts: [String: String] = [:]
    var recordingDurations: [String: [String: Int]] = [:]
}
@MainActor private final class PendingReply {
    let type: String
    let module: String?
    let operation: String?
    let continuation: CheckedContinuation<[String: Any], Error>
    var timer: Task<Void, Never>?
    init(type: String, module: String?, operation: String?, continuation: CheckedContinuation<[String: Any], Error>) {
        self.type = type; self.module = module; self.operation = operation; self.continuation = continuation
    }
}
/// The existing Paseo session envelope over one authenticated URLSession socket.
@MainActor public final class PaseoWebSocketSession: PaseoNativeRecordingTransfer, PaseoNativeScreenTransport, PaseoNativeCallTransport, PaseoNativeVoiceTransport {
    public let profile: EnrolledHostProfile
    public var ownerID: String { profile.ownerID }
    public var enrolledServerID: String? { profile.serverID }
    public private(set) var connected = false
    public private(set) var serverInfo: [String: Any] = [:]
    public private(set) var pendingApprovals: [[String: Any]] = []
    public var beforeRecordingControl: ((String) async throws -> Void)?
    private let credential: HostCredential
    private let urlSession: URLSession
    private let checkpoint: DurableFile<SessionCheckpoint>
    private var state: SessionCheckpoint
    private var socket: URLSessionWebSocketTask?
    private var receiver: Task<Void, Never>?
    private var pending: [String: PendingReply] = [:]
    private var retired: Set<String> = []
    private var eventSubscription: String?
    private var generation = 0
    private var admitted = false
    private var connecting = false
    private let requestTimeout: TimeInterval
    public init(profile: EnrolledHostProfile, credential: HostCredential, directory: URL, requestTimeout: TimeInterval = 20) throws {
        try profile.validate(); try credential.validate()
        guard requestTimeout > 0, requestTimeout <= 60, requestTimeout.isFinite else { throw SurfaceFailure("invalid_request", "Invalid transport timeout") }
        self.profile = profile; self.credential = credential; self.requestTimeout = requestTimeout
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false; configuration.urlCache = nil
        urlSession = URLSession(configuration: configuration)
        checkpoint = try DurableFile(file: directory.appendingPathComponent(profile.storageID + "-transport.json"), initial: .init(profileID: profile.storageID))
        state = try checkpoint.read()
        guard state.profileID == profile.storageID, state.projections.count <= 50,
              state.projections.allSatisfy({ $0.key.valid && $0.key.ownerID == profile.ownerID && $0.key.serverID == profile.serverID && $0.revision > 0 }) else {
            throw SurfaceFailure("permission_denied", "Persisted session profile mismatch")
        }
    }
    public func connect() async throws {
        if connected { return }
        guard !connecting else { throw SurfaceFailure("unavailable", "Connection already in progress") }
        disconnect(); connecting = true
        defer { connecting = false }
        let epoch = generation
        let task = urlSession.webSocketTask(with: profile.endpoint)
        task.maximumMessageSize = 4 * 1024 * 1024
        socket = task; task.resume()
        receiver = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let frame = try await task.receive()
                    guard let self, self.generation == epoch else { return }
                    try self.receive(frame)
                }
            } catch {
                guard let self, self.generation == epoch else { return }
                self.disconnect(error: error)
            }
        }
        do {
            let hello: [String: Any] = ["type": "hello", "clientId": profile.clientID, "clientName": profile.name,
                "clientType": "mobile", "protocolVersion": 1, "auth": credential.auth,
                "capabilities": ["voice": true, "hello_rejection": true, "evolvable_hello_rejection": true, "owned_subscriptions": true, "explicit_event_subscriptions": true]]
            _ = try await exchange(id: "__hello", type: "status", wire: hello, wrapped: false)
            guard generation == epoch, admitted else { throw SurfaceFailure("unavailable", "Connection changed during admission") }
            if (serverInfo["features"] as? [String: Any])?["personaParity"] as? Bool == true {
                var merged: [String: [String: [String]]] = [:]
                for module in ["personal-tasks", "native-host"] {
                    let value = try await persona(lane: "query", module: module, operation: "capabilities", input: [:], bootstrap: true)
                    guard let capabilities = value as? [String: Any], let operations = capabilities["operations"] as? [String: [String: [String]]] else {
                        throw SurfaceFailure("invalid_request", "Invalid persona capabilities response")
                    }
                    for (lane, table) in operations { merged[lane] = table }
                }
                state.operations = merged
            } else { state.operations = [:] }
            let id = UUID().uuidString
            let subscription = try await exchange(id: id, type: "session.events.set_subscription.response", wire: ["type": "session.events.set_subscription.request", "requestId": id, "events": ["status.server_info", "agent_permission_request", "agent_permission_resolved"]])
            guard let subscriptionID = subscription["subscriptionId"] as? String else { throw SurfaceFailure("unsupported", "Owned event subscription unavailable") }
            eventSubscription = subscriptionID
            guard generation == epoch, admitted else { throw SurfaceFailure("unavailable", "Connection changed during capabilities") }
            try persist(); connected = true
        } catch { disconnect(error: error); throw error }
    }
    public func disconnect() { disconnect(error: SurfaceFailure("unavailable", "Paseo session disconnected")) }
    private func disconnect(error: Error) {
        generation += 1; connected = false; admitted = false
        receiver?.cancel(); receiver = nil
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
        serverInfo = [:]; pendingApprovals = []
        retired.removeAll(); eventSubscription = nil
        let replies = pending; pending.removeAll()
        for reply in replies.values { reply.timer?.cancel(); reply.continuation.resume(throwing: error) }
    }
    public func authorized(_ operation: String) -> Bool {
        let permissions = state.permissions
        if operation == "session.read" || operation == "surface.snapshot" || operation == "surface.open" { return permissions.contains("workspace.read") }
        guard permissions.contains("workspace.write") else { return false }
        switch operation {
        case "session.message", "session.seen", "session.approval": return true
        case "session.todo": return permissions.contains("daemon.manage") && supports("personal-tasks", "mutate", "createTodo")
        case "session.voice": return connected && voiceAvailable
        case "session.recordingStart": return permissions.contains("daemon.manage") && supports("personal-media", "mutate", "recordings.sync_create")
        case "session.recordingPause", "session.recordingResume", "session.recordingStop": return permissions.contains("daemon.manage") && supports("personal-media", "mutate", "recordings.sync_control")
        case "session.recordingBookmark": return permissions.contains("daemon.manage") && supports("personal-media", "mutate", "recordings.bookmark")
        case "session.recordingTransfer": return permissions.contains("daemon.manage") && supports("personal-media", "mutate", "recordings.append")
        case "screen.capture", "screen.input", "screen.phoneBridge": return permissions.contains("daemon.manage")
        default: return false
        }
    }
    private var voiceAvailable: Bool {
        let capabilities = serverInfo["capabilities"] as? [String: Any]
        let voice = capabilities?["voice"] as? [String: Any]
        return (voice?["voice"] as? [String: Any])?["enabled"] as? Bool == true
    }
    private func supports(_ module: String, _ lane: String, _ operation: String) -> Bool { state.operations[module]?[lane]?.contains(operation) == true }
    public func persona(lane: String, module: String, operation: String, input: [String: Any], requestID: String = UUID().uuidString) async throws -> Any {
        try await persona(lane: lane, module: module, operation: operation, input: input, requestID: requestID, bootstrap: false)
    }
    private func persona(lane: String, module: String, operation: String, input: [String: Any], requestID: String = UUID().uuidString, bootstrap: Bool) async throws -> Any {
        guard ["query", "mutate"].contains(lane), admitted,
              bootstrap || (connected && supports(module, lane, operation)),
              state.permissions.contains(lane == "query" ? "daemon.read" : "daemon.manage") else { throw SurfaceFailure("unsupported", "Persona operation not available for this authenticated session") }
        let type = "persona." + lane
        let payload = try await exchange(id: requestID, type: type + ".response", module: module, operation: operation,
            wire: ["type": type + ".request", "payload": ["requestId": requestID, "module": module, "operation": operation, "input": input]])
        guard admitted, state.permissions.contains(lane == "query" ? "daemon.read" : "daemon.manage") else { throw SurfaceFailure("permission_denied", "Persona authorization changed during request") }
        if let error = payload["error"] as? [String: Any] { throw SurfaceFailure(error["code"] as? String ?? "failed", error["message"] as? String ?? "Persona request failed") }
        guard let result = payload["result"] else { throw SurfaceFailure("invalid_request", "Persona response missing result") }; return result
    }
    public func sessions() async throws -> [SessionProjection] {
        guard authorized("session.read") else { throw SurfaceFailure("permission_denied", "Session read denied") }
        guard connected else { return state.projections }
        let id = UUID().uuidString
        let payload = try await exchange(id: id, type: "fetch_agents_response", wire: ["type": "fetch_agents_request", "requestId": id, "page": ["limit": 50]])
        guard let entries = payload["entries"] as? [[String: Any]] else { throw SurfaceFailure("invalid_request", "Invalid Agent directory") }
        let rows = try entries.map { entry -> SessionProjection in
            guard let agent = entry["agent"] as? [String: Any] else { throw SurfaceFailure("invalid_request", "Missing Agent snapshot") }
            return try projectionFrom(agent, entries: [])
        }
        guard authorized("session.read") else { throw SurfaceFailure("permission_denied", "Directory authorization changed during request") }
        state.projections = rows; try persist(); return rows
    }
    public func projection(_ key: SessionKey) async throws -> SessionProjection {
        try require(key, "session.read")
        guard connected else {
            guard let row = state.projections.first(where: { $0.key == key }) else { throw SurfaceFailure("unavailable", "No cached session for this host") }; return row
        }
        let payload = try await timeline(key)
        guard let agent = payload["agent"] as? [String: Any], agent["id"] as? String == key.sessionID,
              let entries = payload["entries"] as? [[String: Any]] else { throw SurfaceFailure("conflict", "Agent projection correlation mismatch") }
        let row = try projectionFrom(agent, entries: entries)
        state.projections.removeAll { $0.key == key }; state.projections = Array(state.projections.suffix(49)) + [row]
        try persist(); return row
    }
    public func perform(_ action: SessionAction) async throws -> SessionAck {
        try require(action.key, "session." + action.kind.rawValue)
        guard connected, action.valid, action.expiresAt > .now else { throw SurfaceFailure("unavailable", "Action cannot be dispatched offline or expired") }
        switch action.kind {
        case .message:
            let payload = try await exchange(id: action.id, type: "send_agent_message_response", wire: ["type": "send_agent_message_request", "requestId": action.id, "agentId": action.key.sessionID, "messageId": action.id, "text": action.text])
            guard payload["agentId"] as? String == action.key.sessionID, payload["accepted"] as? Bool == true,
                  payload["messageId"] == nil || payload["messageId"] as? String == action.id else { throw SurfaceFailure("conflict", "Agent message rejected or receipt mismatch") }
        case .seen:
            let payload = try await exchange(id: action.id, type: "clear_agent_attention_response", wire: ["type": "clear_agent_attention", "requestId": action.id, "agentId": action.key.sessionID])
            guard (payload["error"] == nil || payload["error"] is NSNull), let agents = payload["agents"] as? [[String: Any]], agents.contains(where: { $0["id"] as? String == action.key.sessionID }) else { throw SurfaceFailure("conflict", "Attention receipt mismatch") }
        case .todo:
            guard action.text.count <= 2000 else { throw SurfaceFailure("invalid_request", "Todo title exceeds the existing contract") }
            let value = try await persona(lane: "mutate", module: "personal-tasks", operation: "createTodo", input: ["title": action.text, "assistantId": action.key.sessionID], requestID: action.id)
            guard let todo = value as? [String: Any], todo["id"] as? String != nil, todo["title"] as? String == action.text else { throw SurfaceFailure("conflict", "Todo receipt mismatch") }
        case .recordingStart:
            _ = try await ensureRecording(action.text, key: action.key, requestID: action.id)
        case .recordingPause, .recordingResume, .recordingStop:
            try await beforeRecordingControl?(action.text)
            let recording = try await ensureRecording(action.text, key: action.key)
            let operation = action.kind == .recordingPause ? "pause" : action.kind == .recordingResume ? "resume" : "stop"
            _ = try await persona(lane: "mutate", module: "personal-media", operation: "recordings.sync_control", input: ["id": action.text, "expectedRevision": recording["revision"] ?? 0, "operation": operation, "key": action.id], requestID: action.id)
        case .recordingBookmark:
            let pieces = action.text.split(separator: "|", maxSplits: 1)
            guard pieces.count == 2, let position = Int(pieces[1]) else { throw SurfaceFailure("invalid_request", "Recording bookmark position missing") }
            let recordingID = String(pieces[0])
            let recording = try await ensureRecording(recordingID, key: action.key)
            _ = try await persona(lane: "mutate", module: "personal-media", operation: "recordings.bookmark", input: ["id": recordingID, "expectedRevision": recording["revision"] ?? 0, "positionMs": position, "label": "Bookmark"], requestID: action.id)
        }
        try require(action.key, "session." + action.kind.rawValue)
        return .init(action: action, revision: action.revision)
    }
    public func answer(key: SessionKey, requestID: String, deadline: Date) async throws -> SessionAnswer {
        try require(key, "session.read")
        while Date.now < deadline {
            try Task.checkCancellation()
            let payload = try await timeline(key)
            if let entries = payload["entries"] as? [[String: Any]],
               let user = entries.first(where: { row in
                   let item = row["item"] as? [String: Any]
                   return item?["type"] as? String == "user_message" && (item?["clientMessageId"] as? String == requestID || item?["messageId"] as? String == requestID)
               }), let turn = user["turnId"] as? String,
               let answer = entries.last(where: { $0["turnId"] as? String == turn && ($0["item"] as? [String: Any])?["type"] as? String == "assistant_message" }),
               let text = (answer["item"] as? [String: Any])?["text"] as? String {
                return .init(key: key, requestID: requestID, text: Date.now <= deadline ? text : nil)
            }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        return .init(key: key, requestID: requestID, text: nil)
    }
    public func voice(key: SessionKey, start: Bool, origin: String) async throws {
        try require(key, "session.voice")
        let id = UUID().uuidString
        let payload = try await exchange(id: id, type: "set_voice_mode_response", wire: ["type": "set_voice_mode", "requestId": id, "agentId": key.sessionID, "enabled": start])
        guard payload["accepted"] as? Bool == true, payload["agentId"] as? String == key.sessionID, payload["enabled"] as? Bool == start else { throw SurfaceFailure("unavailable", "Voice mode rejected") }
    }
    public func respondToPermission(key: SessionKey, requestID: String, allow: Bool) async throws {
        try require(key, "session.approval")
        guard connected, pendingApprovals.contains(where: { $0["agentId"] as? String == key.sessionID && ($0["request"] as? [String: Any])?["id"] as? String == requestID }) else { throw SurfaceFailure("conflict", "Approval is no longer pending") }
        try await send(["type": "session", "message": ["type": "agent_permission_response", "agentId": key.sessionID, "requestId": requestID, "response": ["behavior": allow ? "allow" : "deny"]]])
    }
    private func timeline(_ key: SessionKey) async throws -> [String: Any] {
        try require(key, "session.read")
        guard connected else { throw SurfaceFailure("unavailable", "Agent timeline requires a connected host") }
        let id = UUID().uuidString
        let payload = try await exchange(id: id, type: "fetch_agent_timeline_response", wire: ["type": "fetch_agent_timeline_request", "requestId": id, "agentId": key.sessionID, "direction": "tail", "projection": "canonical", "limit": 200, "wholeTurns": true])
        guard payload["agentId"] as? String == key.sessionID, payload["error"] == nil || payload["error"] is NSNull else { throw SurfaceFailure("conflict", "Timeline correlation failed") }; return payload
    }
    private func projectionFrom(_ agent: [String: Any], entries: [[String: Any]]) throws -> SessionProjection {
        guard let id = agent["id"] as? String, !id.isEmpty, let updated = agent["updatedAt"] as? String,
              let date = ISO8601DateFormatter().date(from: updated) ?? fractionalDate(updated) else { throw SurfaceFailure("invalid_request", "Invalid original Agent snapshot") }
        let messages = entries.compactMap { row -> SessionMessage? in
            guard let item = row["item"] as? [String: Any], let type = item["type"] as? String, ["user_message", "assistant_message"].contains(type), let text = item["text"] as? String else { return nil }
            return .init(id: item["messageId"] as? String ?? item["clientMessageId"] as? String ?? String(describing: row["seqStart"] ?? ""), role: type == "user_message" ? "user" : "assistant", text: text)
        }
        return .init(key: .init(ownerID: ownerID, serverID: profile.serverID, sessionID: id), revision: max(1, Int(date.timeIntervalSince1970 * 1000)), title: agent["title"] as? String ?? id, messages: messages, summary: agent["status"] as? String ?? "", updatedAt: date)
    }
    private func require(_ key: SessionKey, _ operation: String) throws {
        guard key.valid, key.ownerID == ownerID, key.serverID == profile.serverID, authorized(operation) else { throw SurfaceFailure("permission_denied", "Host/session authorization mismatch") }
    }
    private func persist() throws { let value = state; try checkpoint.update { $0 = value } }
    private func send(_ wire: [String: Any]) async throws {
        guard let socket, JSONSerialization.isValidJSONObject(wire) else { throw SurfaceFailure("unavailable", "Socket unavailable or invalid request") }
        let bytes = try JSONSerialization.data(withJSONObject: wire)
        guard bytes.count <= 4 * 1024 * 1024, let text = String(data: bytes, encoding: .utf8) else { throw SurfaceFailure("invalid_request", "WebSocket message too large") }
        try await socket.send(.string(text))
    }
    private func exchange(id: String, type: String, module: String? = nil, operation: String? = nil, wire: [String: Any], wrapped: Bool = true) async throws -> [String: Any] {
        guard !id.isEmpty, id.count <= 256, pending[id] == nil, !retired.contains(id), retired.count < 10000, pending.count < 64, socket != nil else { throw SurfaceFailure("conflict", "Request identity or transport capacity unavailable; reconnect before reusing IDs") }
        let epoch = generation
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                if Task.isCancelled { continuation.resume(throwing: CancellationError()); return }
                let reply = PendingReply(type: type, module: module, operation: operation, continuation: continuation)
                pending[id] = reply
                reply.timer = Task { [weak self] in
                    do { try await Task.sleep(nanoseconds: UInt64((self?.requestTimeout ?? 20) * 1_000_000_000)) } catch { return }
                    guard let self, self.generation == epoch else { return }
                    self.finish(id, .failure(SurfaceFailure("timeout", "Paseo request timed out; dispatch outcome is unknown")))
                }
                Task { [weak self] in
                    guard let self, self.generation == epoch, self.pending[id] === reply else { return }
                    do { try await self.send(wrapped ? ["type": "session", "message": wire] : wire) }
                    catch { if self.generation == epoch { self.finish(id, .failure(error)) } }
                }
            }
        } onCancel: { Task { @MainActor [weak self] in if self?.generation == epoch { self?.finish(id, .failure(CancellationError())) } } }
    }
    private func finish(_ id: String, _ result: Result<[String: Any], Error>) {
        guard let reply = pending.removeValue(forKey: id) else { return }
        retired.insert(id)
        reply.timer?.cancel(); reply.continuation.resume(with: result)
    }
    private func receive(_ frame: URLSessionWebSocketTask.Message) throws {
        let data: Data
        switch frame { case .string(let text): data = Data(text.utf8); case .data(let bytes): data = bytes; @unknown default: return }
        guard let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any], let type = envelope["type"] as? String else { throw SurfaceFailure("invalid_request", "Malformed Paseo envelope") }
        if type == "hello.rejected" || type == "connection.approval_required" {
            state.permissions = []; state.operations = [:]; try persist()
            throw SurfaceFailure("permission_denied", envelope["message"] as? String ?? envelope["reason"] as? String ?? "Host admission requires approval")
        }
        guard type == "session", let message = envelope["message"] as? [String: Any], let messageType = message["type"] as? String, let payload = message["payload"] as? [String: Any] else { return }
        if messageType == "status", payload["status"] as? String == "server_info" {
            guard payload["serverId"] as? String == profile.serverID,
                  payload["protocolVersion"] == nil || payload["protocolVersion"] as? Int == 1,
                  let permissions = payload["permissions"] as? [String] else {
                state.permissions = []; state.operations = [:]; try persist()
                throw SurfaceFailure("permission_denied", "Enrolled server identity or explicit permissions mismatch")
            }
            admitted = true; serverInfo = payload; state.permissions = Set(permissions)
            if (payload["features"] as? [String: Any])?["personaParity"] as? Bool != true { state.operations = [:] }
            try persist()
            finish("__hello", .success(payload)); return
        }
        guard admitted else { throw SurfaceFailure("permission_denied", "Session data arrived before admission") }
        if messageType == "agent_permission_request" {
            guard payload["subscriptionId"] as? String == eventSubscription, let agent = payload["agentId"] as? String,
                  let request = payload["request"] as? [String: Any], let id = request["id"] as? String else { return }
            pendingApprovals.removeAll { $0["agentId"] as? String == agent && ($0["request"] as? [String: Any])?["id"] as? String == id }
            pendingApprovals.append(payload); pendingApprovals = Array(pendingApprovals.suffix(100)); return
        }
        if messageType == "agent_permission_resolved" {
            guard payload["subscriptionId"] as? String == eventSubscription else { return }
            pendingApprovals.removeAll { ($0["request"] as? [String: Any])?["id"] as? String == payload["requestId"] as? String && $0["agentId"] as? String == payload["agentId"] as? String }; return
        }
        if messageType == "session.events.set_subscription.response", let subscription = payload["subscriptionId"] as? String,
           let id = payload["requestId"] as? String, pending[id]?.type == messageType { eventSubscription = subscription }
        guard let id = payload["requestId"] as? String, let reply = pending[id] else { return }
        guard messageType == reply.type, reply.module == nil || payload["module"] as? String == reply.module,
              reply.operation == nil || payload["operation"] as? String == reply.operation else {
            finish(id, .failure(SurfaceFailure("conflict", "Paseo response type/module/operation correlation mismatch"))); return
        }
        finish(id, .success(payload))
    }
    private func ensureRecording(_ id: String, key: SessionKey, requestID: String = UUID().uuidString) async throws -> [String: Any] {
        if state.recordingStarts[id] == nil {
            guard state.recordingStarts.count < 5000 else { throw SurfaceFailure("storage_error", "Recording journal is full") }
            state.recordingStarts[id] = ISO8601DateFormatter().string(from: .now); try persist()
        }
        _ = try await persona(lane: "mutate", module: "personal-media", operation: "recordings.sync_create", input: ["id": id, "key": id, "title": "Paseo recording", "kind": "meeting", "startedAt": state.recordingStarts[id]!], requestID: requestID)
        let value = try await persona(lane: "query", module: "personal-media", operation: "recordings.get", input: ["id": id])
        guard let row = value as? [String: Any], row["id"] as? String == id else { throw SurfaceFailure("conflict", "Recording identity mismatch") }; return row
    }
    public func importRecording(_ segment: RecordingSegment, file: URL) async throws -> RecordingAck {
        try require(segment.key, "session.recordingTransfer")
        guard connected, segment.valid, segment.expiresAt > .now, segment.bytes <= 1048576 else { throw SurfaceFailure("invalid_request", "Recording exceeds existing 1 MiB append contract or expired") }
        let bytes = try Data(contentsOf: file)
        guard bytes.count == segment.bytes, digest(bytes) == segment.hash else { throw SurfaceFailure("conflict", "Recording bytes mismatch") }
        #if canImport(AVFoundation)
        let seconds = try await AVURLAsset(url: file).load(.duration).seconds
        guard seconds.isFinite, seconds > 0, seconds <= 60 else { throw SurfaceFailure("invalid_request", "Invalid recording duration") }
        var durations = state.recordingDurations[segment.recordingID] ?? [:]
        let duration = max(1, Int(seconds * 1000))
        if let prior = durations[String(segment.index)], prior != duration { throw SurfaceFailure("conflict", "Recording timing changed") }
        guard segment.index <= 5000, (0..<segment.index).allSatisfy({ durations[String($0)] != nil }) else { throw SurfaceFailure("conflict", "Import earlier recording segments first") }
        let start = (0..<segment.index).reduce(0) { $0 + (durations[String($1)] ?? 0) }
        guard start + duration <= 172800000 else { throw SurfaceFailure("invalid_request", "Recording timeline exceeds existing contract") }
        durations[String(segment.index)] = duration; state.recordingDurations[segment.recordingID] = durations; try persist()
        let recording = try await ensureRecording(segment.recordingID, key: segment.key)
        let value = try await persona(lane: "mutate", module: "personal-media", operation: "recordings.append", input: ["id": segment.recordingID, "expectedRevision": recording["revision"] ?? 0,
            "segment": ["sequence": segment.index, "startMs": start, "endMs": start + duration, "mime": "audio/mp4"], "bytesBase64": bytes.base64EncodedString()])
        guard let ack = value as? [String: Any], ack["sequence"] as? Int == segment.index, ack["sha256"] as? String == segment.hash, ack["bytes"] as? Int == segment.bytes, ack["revision"] as? Int != nil else { throw SurfaceFailure("conflict", "Recording append receipt mismatch") }
        return .init(segment: segment, revision: segment.revision)
        #else
        throw SurfaceFailure("unsupported", "Recording metadata unavailable")
        #endif
    }
    // MARK: Screen transport
    public func enqueueScreenPacket(key: SessionKey, bytes: Data) throws {
        try require(key, "screen.capture")
        guard !bytes.isEmpty, bytes.count <= 4 * 1024 * 1024 else { throw SurfaceFailure("invalid_request", "Screen packet exceeds the bounded media channel") }
        guard let enqueue = SurfaceSession.screenEnqueue else { throw SurfaceFailure("unsupported", "No bounded screen channel is bound to this session") }
        try enqueue(key, bytes)
    }
    // MARK: Urgent-call signal consumer
    public func pollCallSignals() async throws -> [NativeCallSignal] {
        let value = try await persona(lane: "query", module: "native-host", operation: "calls.signals", input: [:])
        guard let rows = value as? [[String: Any]] else { throw SurfaceFailure("invalid_request", "Invalid call signal queue") }
        return try rows.map { row in
            let data = try JSONSerialization.data(withJSONObject: row)
            return try JSONDecoder().decode(NativeCallSignal.self, from: data)
        }
    }
    public func respondToCall(_ response: NativeCallResponse) async throws {
        _ = try await persona(lane: "mutate", module: "native-host", operation: "calls.respond",
            input: ["signalId": response.signalId, "eventId": response.eventId, "event": response.event.rawValue])
    }
    // MARK: Voice frame transport
    /// The standalone target has no voice frame wire yet (the parent binds it).
    /// Frames are never fabricated: the engine reports unsupported until a channel is bound.
    public var onVoiceFrame: ((SessionKey, Data) -> Void)?
    public func enqueueVoiceFrame(key: SessionKey, bytes: Data) throws {
        throw SurfaceFailure("unsupported", "No native voice frame channel is bound to this session")
    }
}
private func fractionalDate(_ text: String) -> Date? { let format = ISO8601DateFormatter(); format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return format.date(from: text) }
