import Foundation

/// A bounded, revocable parent lease. Never capture authority as a Boolean before an OS prompt.
public struct ExecutionContext {
    public let expiresAt: Double
    private let currentAuthority: () -> Bool
    private let cancelled: () -> Bool
    private let now: () -> Double
    public init(expiresAt: Double, currentAuthority: @escaping () -> Bool,
                cancelled: @escaping () -> Bool = { Task.isCancelled },
                now: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 }) {
        self.expiresAt = expiresAt; self.currentAuthority = currentAuthority
        self.cancelled = cancelled; self.now = now
    }
    public func check() throws {
        guard expiresAt.isFinite, now() < expiresAt, !cancelled(), currentAuthority() else {
            throw NativeFailure("unavailable", "Native claim expired, cancelled or authority revoked before mutation")
        }
    }
    static var denied: ExecutionContext { ExecutionContext(expiresAt: 0, currentAuthority: { false }) }
}

/// Revocation may arrive before the async execute call. Retain tombstones until the lease expires.
public final class ExecutionRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var revoked: [String: Double] = [:]
    public init() {}
    public func cancel(_ id: String, expiresAt: Double) {
        lock.lock(); defer { lock.unlock() }
        revoked[id] = max(revoked[id] ?? 0, expiresAt)
    }
    public func context(_ id: String, expiresAt: Double) -> ExecutionContext {
        ExecutionContext(expiresAt: expiresAt, currentAuthority: { [self] in
            lock.lock(); defer { lock.unlock() }
            revoked = revoked.filter { $0.value > Date().timeIntervalSince1970 * 1000 }
            return revoked[id] == nil
        })
    }
}
