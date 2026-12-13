import Foundation
import Security

public struct EnrolledHostProfile: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let ownerID: String
    public let serverID: String
    public let endpoint: URL
    public let clientID: String
    public let name: String
    public init(id: String, ownerID: String, serverID: String, endpoint: URL, clientID: String, name: String) throws {
        self.id = id; self.ownerID = ownerID; self.serverID = serverID
        self.endpoint = endpoint; self.clientID = clientID; self.name = name
        try validate()
    }
    public func validate() throws {
        guard [id, ownerID, serverID, clientID, name].allSatisfy({ !$0.isEmpty && $0.utf8.count <= 200 }),
              name.utf8.count <= 120, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.fragment == nil, parts.query == nil,
              parts.scheme == "wss" || (parts.scheme == "ws" && ["127.0.0.1", "::1", "localhost"].contains(host)) else {
            throw SurfaceFailure("invalid_request", "Use an enrolled host ID and credential-free wss endpoint (ws only on loopback)")
        }
    }
    public var storageID: String { digest(Data([id, ownerID, serverID, endpoint.absoluteString, clientID].joined(separator: "\n").utf8)) }
}
public enum HostCredential: Codable, Sendable {
    case localCredential(String)
    case password(String)
    var auth: [String: String] {
        switch self {
        case .localCredential(let token): return ["kind": "localCredential", "token": token]
        case .password(let password): return ["kind": "password", "password": password]
        }
    }
    func validate() throws {
        let value = auth["token"] ?? auth["password"] ?? ""
        guard !value.isEmpty, value.utf8.count <= 16384 else { throw SurfaceFailure("permission_denied", "Enrolled host credential missing") }
    }
}
public protocol HostCredentialStore {
    func save(_ credential: HostCredential, for profile: EnrolledHostProfile) throws
    func load(_ profile: EnrolledHostProfile) throws -> HostCredential
    func remove(_ profile: EnrolledHostProfile) throws
}
public struct HostCredentialKeychain: HostCredentialStore {
    public init() {}
    private func query(_ profile: EnrolledHostProfile) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "sh.paseo.persona.enrolled-host", kSecAttrAccount as String: profile.storageID]
    }
    public func save(_ credential: HostCredential, for profile: EnrolledHostProfile) throws {
        try profile.validate(); try credential.validate()
        let bytes = try JSONEncoder().encode(credential)
        let attributes: [String: Any] = [kSecValueData as String: bytes, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query(profile) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query(profile); attributes.forEach { item[$0.key] = $0.value }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw SurfaceFailure("storage_error", "Cannot save enrolled credential to Keychain") }
        } else if status != errSecSuccess { throw SurfaceFailure("storage_error", "Cannot update enrolled credential in Keychain") }
    }
    public func load(_ profile: EnrolledHostProfile) throws -> HostCredential {
        var item = query(profile); item[kSecReturnData as String] = true; item[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(item as CFDictionary, &result) == errSecSuccess, let data = result as? Data else {
            throw SurfaceFailure("permission_denied", "Selected enrolled host has no available Keychain credential")
        }
        let credential = try JSONDecoder().decode(HostCredential.self, from: data); try credential.validate(); return credential
    }
    public func remove(_ profile: EnrolledHostProfile) throws {
        let status = SecItemDelete(query(profile) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw SurfaceFailure("storage_error", "Cannot revoke Keychain credential") }
    }
}
private struct HostProfiles: Codable { var profiles: [EnrolledHostProfile]; var selectedID: String? }
public final class HostProfileStore {
    private let file: DurableFile<HostProfiles>
    public init(directory: URL) throws { file = try DurableFile(file: directory.appendingPathComponent("hosts.json"), initial: .init(profiles: [])) }
    public func profiles() throws -> [EnrolledHostProfile] {
        let rows = try file.read().profiles
        guard rows.count <= 50, Set(rows.map(\.id)).count == rows.count else { throw SurfaceFailure("storage_error", "Invalid enrolled host settings") }
        for row in rows { try row.validate() }; return rows
    }
    public func selected() throws -> EnrolledHostProfile? {
        guard let id = try file.read().selectedID else { return nil }
        guard let row = try profiles().first(where: { $0.id == id }) else { throw SurfaceFailure("storage_error", "Selected host is not enrolled") }
        return row
    }
    public func save(_ profile: EnrolledHostProfile) throws {
        try profile.validate()
        try file.update { value in
            if let old = value.profiles.first(where: { $0.id == profile.id }), old.storageID != profile.storageID {
                throw SurfaceFailure("conflict", "Remove the old enrollment before changing host identity")
            }
            value.profiles.removeAll { $0.id == profile.id }; value.profiles.append(profile)
            guard value.profiles.count <= 50 else { throw SurfaceFailure("storage_error", "Too many enrolled hosts") }
        }
    }
    public func select(_ id: String) throws {
        guard try profiles().contains(where: { $0.id == id }) else { throw SurfaceFailure("permission_denied", "Host is not enrolled") }
        try file.update { $0.selectedID = id }
    }
    public func remove(_ id: String) throws {
        try file.update { value in value.profiles.removeAll { $0.id == id }; if value.selectedID == id { value.selectedID = nil } }
    }
}
