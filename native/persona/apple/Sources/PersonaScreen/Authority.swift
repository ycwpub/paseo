import Foundation
import PersonaDeviceCore

/// A projection of Paseo's permission authority, not a native token or pairing service.
public struct ScreenAuthority {
    private let check: @MainActor (String) -> Bool
    public init(check: @escaping @MainActor (String) -> Bool) { self.check = check }
    @MainActor public func require(_ operation: String) throws {
        guard check(operation) else { throw NativeFailure("permission_denied", "Paseo permission for \(operation) is absent or revoked") }
    }
}
