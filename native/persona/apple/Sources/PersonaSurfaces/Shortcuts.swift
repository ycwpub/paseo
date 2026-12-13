// Target integration adapted from Persona PhoneTools/ShortcutsTool (MIT).
import Foundation
#if os(iOS)
import UIKit
#endif

public enum ShortcutState: String, Codable { case dispatched, succeeded, failed, expired }
public struct ShortcutRequest: Codable {
    public let id: String
    public let key: SessionKey
    public let name: String
    public let expiresAt: Date
    public var state: ShortcutState
    public var output: String?
}
private struct ShortcutJournal: Codable { var requests: [ShortcutRequest] }
@MainActor public final class ShortcutCoordinator {
    private let journal: DurableFile<ShortcutJournal>
    private let allowed: Set<String>
    private let ownerID: String
    private let authorize: (SessionKey) -> Bool
    public init(file: URL, ownerID: String, allowlist: Set<String>, authorize: @escaping (SessionKey) -> Bool) throws {
        journal = try DurableFile(file: file, initial: .init(requests: []))
        self.ownerID = ownerID; allowed = allowlist; self.authorize = authorize
    }
    public var requests: [ShortcutRequest] { (try? journal.read().requests) ?? [] }
    #if os(iOS)
    public func run(key: SessionKey, name: String, input: String) async throws {
        guard UIApplication.shared.applicationState == .active else { throw SurfaceFailure("unavailable", "Run Shortcuts from the foreground app") }
        let url = try launch(key: key, name: name, input: input)
        guard await UIApplication.shared.open(url) else { throw SurfaceFailure("unavailable", "Shortcuts app did not open; request will not auto-replay") }
    }
    #endif
    public func launch(key: SessionKey, name: String, input: String, id: String = UUID().uuidString, expiresAt: Date = .now.addingTimeInterval(120)) throws -> URL {
        guard key.valid, key.ownerID == ownerID, authorize(key), allowed.contains(name) else {
            throw SurfaceFailure("permission_denied", "Shortcut is not explicitly allowlisted for this Paseo session")
        }
        guard !id.isEmpty, id.count <= 256, input.utf8.count <= 64000, expiresAt > .now else { throw SurfaceFailure("invalid_request", "Invalid Shortcut request") }
        try journal.update { value in
            guard !value.requests.contains(where: { $0.id == id }) else { throw SurfaceFailure("conflict", "Shortcut request replay") }
            value.requests.append(.init(id: id, key: key, name: name, expiresAt: expiresAt, state: .dispatched))
        }
        func callback(_ status: String) -> String {
            var url = URLComponents(); url.scheme = "paseo-persona"; url.host = "shortcut"
            url.queryItems = [URLQueryItem(name: "id", value: id), URLQueryItem(name: "status", value: status)]
            return url.url!.absoluteString
        }
        var url = URLComponents(); url.scheme = "shortcuts"; url.host = "x-callback-url"; url.path = "/run-shortcut"
        url.queryItems = [URLQueryItem(name: "name", value: name), URLQueryItem(name: "input", value: "text"), URLQueryItem(name: "text", value: input), URLQueryItem(name: "x-success", value: callback("success")), URLQueryItem(name: "x-error", value: callback("error")), URLQueryItem(name: "x-cancel", value: callback("cancel"))]
        guard let result = url.url else { throw SurfaceFailure("invalid_request", "Shortcut URL encoding failed") }
        return result
    }
    @discardableResult public func callback(_ url: URL, now: Date = .now) throws -> ShortcutRequest {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.scheme == "paseo-persona", parts.host == "shortcut" else { throw SurfaceFailure("invalid_request", "Not a Shortcut callback") }
        let items = parts.queryItems ?? []
        func one(_ name: String) -> String? { let values = items.filter { $0.name == name }; return values.count == 1 ? values[0].value : nil }
        guard let id = one("id"), let status = one("status"), ["success", "error", "cancel"].contains(status) else { throw SurfaceFailure("invalid_request", "Ambiguous Shortcut callback") }
        return try journal.update { value in
            guard let index = value.requests.firstIndex(where: { $0.id == id }), value.requests[index].state == .dispatched else { throw SurfaceFailure("conflict", "Unknown or replayed Shortcut callback") }
            let request = value.requests[index]
            guard request.key.ownerID == ownerID, authorize(request.key), allowed.contains(request.name) else { throw SurfaceFailure("permission_denied", "Shortcut authorization revoked") }
            guard request.expiresAt > now else { throw SurfaceFailure("expired", "Shortcut callback expired") }
            value.requests[index].state = status == "success" ? .succeeded : .failed
            value.requests[index].output = one("result").map { String($0.prefix(64000)) }
            return value.requests[index]
        }
    }
    public func expire(now: Date = .now) throws {
        try journal.update { value in
            for index in value.requests.indices where value.requests[index].state == .dispatched && value.requests[index].expiresAt <= now { value.requests[index].state = .expired }
        }
    }
}
