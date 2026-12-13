import Foundation
import Combine

/// The native call signal the authoritative host queues for an enrolled device.
/// Mirrors `NativeCallSignalSchema` in the Paseo protocol; this client never
/// invents a signal or treats a URL-open as a call.
public struct NativeCallSignal: Codable, Sendable, Identifiable {
    public let id: String
    public let callId: String
    public let conversationId: String
    public let attempt: Int
    public let kind: NativeCallSignalKind
    public let title: String
    public let mode: String
    public let expiresAt: Int
    public init(id: String, callId: String, conversationId: String, attempt: Int, kind: NativeCallSignalKind, title: String, mode: String, expiresAt: Int) {
        self.id = id; self.callId = callId; self.conversationId = conversationId; self.attempt = attempt; self.kind = kind; self.title = title; self.mode = mode; self.expiresAt = expiresAt
    }
    public var expires: Date { Date(timeIntervalSince1970: Double(expiresAt) / 1000) }
}
public enum NativeCallSignalKind: String, Codable, Sendable {
    case ring, ringStop = "ring.stop", voiceStart = "voice.start", voiceStop = "voice.stop", notification, notificationWithdraw = "notification.withdraw"
}
public struct NativeCallResponse: Codable, Sendable {
    public let signalId: String
    public let eventId: String
    public let event: NativeCallEvent
    public init(signalId: String, eventId: String, event: NativeCallEvent) { self.signalId = signalId; self.eventId = eventId; self.event = event }
}
public enum NativeCallEvent: String, Codable, Sendable {
    case ringing, answered, declined, ringTimeout = "ring_timeout", voiceReady = "voice.ready", ended, notificationDelivered = "notification.delivered", signalAck = "signal.ack"
}

/// Whether the system owns the call's audio and communication. LiveCommunicationKit
/// owns it on a real iPhone; other targets report the absence honestly instead of
/// pretending the call joined the system's telephony surface.
public enum CallSystemOwnership: Equatable, Sendable {
    case system
    case unsupported(reason: String)
}

/// A narrow projection of the system communication surface. The standalone target
/// never opens a URL to fake a call: where the system surface is unavailable the
/// call rings in-app only and is reported as unsupported.
@MainActor public protocol CallSystem: AnyObject {
    var ownership: CallSystemOwnership { get }
    func reportIncoming(_ id: String, name: String) async throws
    func join(_ id: String) async throws
    func end(_ id: String, reason: String) async throws
}

/// The macOS / no-LiveCommunicationKit stand-in. Real, but explicitly unsupported:
/// there is no system call service to own the conversation.
@MainActor public final class UnavailableCallSystem: CallSystem {
    public let ownership: CallSystemOwnership
    public init(reason: String) { ownership = .unsupported(reason: reason) }
    public func reportIncoming(_ id: String, name: String) async throws { throw SurfaceFailure("unsupported", "System communication is unavailable here: in-app ringing only") }
    public func join(_ id: String) async throws { throw SurfaceFailure("unsupported", "System call service is unavailable here") }
    public func end(_ id: String, reason: String) async throws {}
}

#if os(iOS) && canImport(LiveCommunicationKit)
import LiveCommunicationKit

/// The real system call surface on a device. Mirrors the original `LCKCallSystem`
/// ownership model: one ConversationManager per process, incoming conversations
/// reported and joined through the system's actions, audio owned by the system.
@MainActor public final class LCKNativeCallSystem: CallSystem {
    public let ownership: CallSystemOwnership = .system
    private let manager: ConversationManager
    public init?() {
        // A second manager takes every action from the first; only make one, and
        // never on an iPhone app running on a Mac where the service is absent.
        guard !ProcessInfo.processInfo.isiOSAppOnMac else { return nil }
        manager = ConversationManager(configuration: .init(ringtoneName: nil, iconTemplateImageData: nil,
                                                          maximumConversationGroups: 2, maximumConversationsPerConversationGroup: 1,
                                                          includesConversationInRecents: true, supportsVideo: false,
                                                          supportedHandleTypes: [.generic]))
    }
    public func reportIncoming(_ id: String, name: String) async throws {
        guard let uuid = UUID(uuidString: id) else { throw SurfaceFailure("invalid_request", "Call identity is not a UUID") }
        let update = Conversation.Update(localMember: Handle(type: .generic, value: "owner"),
                                         members: [Handle(type: .generic, value: name.isEmpty ? "Persona" : name)],
                                         capabilities: [.pausing])
        try await manager.reportNewIncomingConversation(uuid: uuid, update: update)
    }
    public func join(_ id: String) async throws {
        guard let uuid = UUID(uuidString: id) else { throw SurfaceFailure("invalid_request", "Call identity is not a UUID") }
        try await manager.perform([JoinConversationAction(conversationUUID: uuid)])
    }
    public func end(_ id: String, reason: String) async throws {
        guard let uuid = UUID(uuidString: id) else { throw SurfaceFailure("invalid_request", "Call identity is not a UUID") }
        try await manager.perform([EndConversationAction(conversationUUID: uuid)])
    }
}
#endif

/// Consumes the authoritative queued call signals and drives ring / answer / hang-up
/// / timeout plus correlated voice-ready acknowledgements. It never fabricates a
/// pickup: voice-ready is sent only after a native audio engine actually started.
@MainActor public final class NativeCallCenter: ObservableObject {
    public static let shared = NativeCallCenter()
    @Published public private(set) var ringing: [RingingCall] = []
    @Published public var status = ""
    @Published public private(set) var systemOwnership: CallSystemOwnership = .unsupported(reason: "No system communication surface attached")

    private weak var transport: (any PaseoNativeCallTransport)?
    private var system: any CallSystem = UnavailableCallSystem(reason: "No system communication surface attached")
    private var polling: Task<Void, Never>?
    private var entries: [String: RingingCall] = [:]
    /// The device-side conversation the winning device talks in.
    public var onAnswered: ((NativeCallSignal) -> Void)?

    private init() {}

    public func attach(transport: any PaseoNativeCallTransport, system: (any CallSystem)? = nil) {
        detach()
        self.transport = transport
        #if os(iOS) && canImport(LiveCommunicationKit)
        self.system = system ?? LCKNativeCallSystem() ?? UnavailableCallSystem(reason: "LiveCommunicationKit is unavailable (iOS app on Mac)")
        #else
        self.system = system ?? UnavailableCallSystem(reason: "LiveCommunicationKit is not available on this target")
        #endif
        self.systemOwnership = self.system.ownership
        polling = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await self?.pollOnce()
                    try await Task.sleep(nanoseconds: 500_000_000)
                } catch { try? await Task.sleep(nanoseconds: 1_000_000_000) }
            }
        }
    }
    public func detach() {
        polling?.cancel(); polling = nil
        transport = nil; entries.removeAll(); ringing = []
    }

    private func pollOnce() async throws {
        guard let transport else { return }
        let signals = try await transport.pollCallSignals()
        for signal in signals { try await handle(signal) }
    }

    private func handle(_ signal: NativeCallSignal) async throws {
        guard let transport else { return }
        switch signal.kind {
        case .ring:
            guard entries[signal.callId] == nil, signal.expires > .now else { return }
            let call = RingingCall(signal: signal, answered: false)
            entries[signal.callId] = call; ringing.append(call)
            // Delivery receipt first: the host's dial waits on "ringing".
            try await transport.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .ringing))
            try? await system.reportIncoming(signal.callId, name: "Persona")
            scheduleTimeout(for: signal)
        case .ringStop:
            acknowledge(signal)
            drop(signal.callId)
            try? await system.end(signal.callId, reason: "unanswered")
        case .voiceStart:
            // This device won the ring. Only report ready when audio really started.
            if let call = entries[signal.callId], call.answered {
                if await startVoice(for: signal) {
                    try await transport.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .voiceReady))
                } else {
                    try await transport.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .ended))
                    drop(signal.callId)
                }
            }
        case .voiceStop:
            acknowledge(signal)
            stopVoice()
            drop(signal.callId)
        case .notification:
            try await transport.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .notificationDelivered))
        case .notificationWithdraw:
            acknowledge(signal)
        }
    }

    public func answer(_ callId: String) {
        guard let call = entries[callId], !call.answered else { return }
        call.answered = true
        status = "Answering"
        Task {
            do {
                try await transport?.respondToCall(.init(signalId: call.signal.id, eventId: UUID().uuidString, event: .answered))
                try? await system.join(callId)
                onAnswered?(call.signal)
            } catch { status = error.localizedDescription }
        }
    }
    public func decline(_ callId: String) {
        guard let call = entries[callId], !call.answered else { return }
        Task {
            do {
                try await transport?.respondToCall(.init(signalId: call.signal.id, eventId: UUID().uuidString, event: .declined))
                try? await system.end(callId, reason: "declined")
            } catch { status = error.localizedDescription }
            drop(callId)
        }
    }
    public func hangUp(_ callId: String) {
        guard let call = entries[callId] else { return }
        Task {
            do {
                try await transport?.respondToCall(.init(signalId: call.signal.id, eventId: UUID().uuidString, event: .ended))
                try? await system.end(callId, reason: "remoteEnded")
                stopVoice()
            } catch { status = error.localizedDescription }
            drop(callId)
        }
    }

    private func sessionKey(for signal: NativeCallSignal) -> SessionKey {
        .init(ownerID: transport?.ownerID ?? "", serverID: transport?.enrolledServerID ?? "", sessionID: signal.conversationId)
    }
    private func startVoice(for signal: NativeCallSignal) async -> Bool {
        do {
            let key = sessionKey(for: signal)
            guard key.valid else { status = "Voice unavailable: no enrolled host identity"; return false }
            guard let voiceSession = SurfaceSession.voiceSession else {
                status = "Voice unavailable: no native voice engine attached"; return false
            }
            try await voiceSession.start(key: key)
            return true
        } catch {
            // Voice is honestly unavailable (no mic, no frame channel, unsupported): never claim ready.
            status = "Voice unavailable: " + error.localizedDescription
            return false
        }
    }
    private func stopVoice() {
        Task { @MainActor in await SurfaceSession.voiceSession?.stop() }
    }
    private func acknowledge(_ signal: NativeCallSignal) {
        Task { try? await transport?.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .signalAck)) }
    }
    private func scheduleTimeout(for signal: NativeCallSignal) {
        let delay = max(0, signal.expires.timeIntervalSinceNow)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard let self, let call = self.entries[signal.callId], !call.answered else { return }
            do {
                try await self.transport?.respondToCall(.init(signalId: signal.id, eventId: UUID().uuidString, event: .ringTimeout))
                try? await self.system.end(signal.callId, reason: "unanswered")
            } catch {}
            self.drop(signal.callId)
        }
    }
    private func drop(_ callId: String) {
        entries[callId] = nil
        ringing.removeAll { $0.callId == callId }
    }
}
@MainActor public final class RingingCall: ObservableObject {
    public let signal: NativeCallSignal
    public var answered: Bool
    public var callId: String { signal.callId }
    public var title: String { signal.title }
    public init(signal: NativeCallSignal, answered: Bool) { self.signal = signal; self.answered = answered }
}
