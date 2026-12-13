import Foundation

public enum OutboxState: String, Codable { case pending, dispatched, unknown, acknowledged, expired }
public struct OutboxEntry: Codable { public let action: SessionAction; public var state: OutboxState }
private struct OutboxJournal: Codable { let ownerID: String; var entries: [OutboxEntry] }
@MainActor public final class SessionOutbox {
    public private(set) var entries: [OutboxEntry] = []
    private let journal: DurableFile<OutboxJournal>
    private let ownerID: String
    init(file: URL, ownerID: String) throws {
        self.ownerID = ownerID
        journal = try DurableFile(file: file, initial: OutboxJournal(ownerID: ownerID, entries: []))
        try change { rows in
            guard rows.allSatisfy({ $0.action.valid && $0.action.key.ownerID == ownerID }), Set(rows.map { $0.action.id }).count == rows.count else { throw SurfaceFailure("invalid_request", "Corrupt outbox; refusing replay") }
            for i in rows.indices where rows[i].state == .dispatched { rows[i].state = .unknown }
        }
    }
    public func refresh() throws -> [OutboxEntry] {
        let value = try journal.read()
        guard value.ownerID == ownerID else { throw SurfaceFailure("permission_denied", "Outbox owner mismatch") }
        entries = value.entries; return entries
    }
    public func enqueue(_ action: SessionAction) throws {
        try change { rows in
            guard action.valid else { throw SurfaceFailure("invalid_request", "Invalid native action") }
            guard action.key.ownerID == ownerID else { throw SurfaceFailure("permission_denied", "Action owner mismatch") }
            guard !rows.contains(where: { $0.action.id == action.id }) else { throw SurfaceFailure("conflict", "Action ID already reserved, including tombstones") }
            guard rows.filter({ $0.state == .pending }).count < 200 else { throw SurfaceFailure("unavailable", "Outbox is full") }
            rows.append(.init(action: action, state: .pending))
        }
    }
    func begin(_ action: SessionAction) throws -> Bool {
        var began = false
        try change { rows in
            guard let i = rows.firstIndex(where: { $0.action == action && $0.state == .pending }) else { return }
            rows[i].state = .dispatched; began = true
        }; return began
    }
    func unknown(_ action: SessionAction) throws {
        try change { rows in
            if let i = rows.firstIndex(where: { $0.action == action && $0.state == .dispatched }) { rows[i].state = .unknown }
        }
    }
    public func acknowledge(_ ack: SessionAck) throws {
        try change { rows in
            guard let i = rows.firstIndex(where: { $0.action.id == ack.action.id }),
                  rows[i].action == ack.action, ack.revision == ack.action.revision,
                  [.dispatched, .unknown, .acknowledged].contains(rows[i].state) else {
                throw SurfaceFailure("conflict", "ACK key, payload, revision or state mismatch")
            }
            rows[i].state = .acknowledged
        }
    }
    public func expire(now: Date) throws {
        try change { rows in
            for i in rows.indices where rows[i].state == .pending && rows[i].action.expiresAt <= now { rows[i].state = .expired }
        }
    }
    private func change(_ work: (inout [OutboxEntry]) throws -> Void) throws {
        entries = try journal.update { value in
            guard value.ownerID == ownerID else { throw SurfaceFailure("permission_denied", "Outbox owner mismatch") }
            try work(&value.entries); return value.entries
        }
    }
}
