import Foundation

func require(_ value: @autoclosure () -> Bool, _ message: String) { precondition(value(), message) }
var now = 100.0
var authority = true
var cancelled = false
var writes = 0
let context = ExecutionContext(expiresAt: 200, currentAuthority: { authority }, cancelled: { cancelled }, now: { now })
func mutateAfterAuthorization(_ authorize: () -> Void) throws {
    authorize()
    try context.check()
    writes += 1
}
try mutateAfterAuthorization({})
for reason in ["expired", "logout", "cancelled"] {
    now = 100; authority = true; cancelled = false
    do {
        try mutateAfterAuthorization {
            if reason == "expired" { now = 200 }
            if reason == "logout" { authority = false }
            if reason == "cancelled" { cancelled = true }
        }
        preconditionFailure("Authorization resumed after \(reason)")
    } catch let error as NativeFailure { require(error.code == "unavailable", "Wrong failure") }
    require(writes == 1, "A revoked native write committed")
}
let registry = ExecutionRegistry()
let expiresAt = Date().timeIntervalSince1970 * 1000 + 60_000
registry.cancel("cancel-before-start", expiresAt: expiresAt)
let pending = registry.context("logout-while-authorizing", expiresAt: expiresAt)
try pending.check()
registry.cancel("logout-while-authorizing", expiresAt: expiresAt)
for lease in [registry.context("cancel-before-start", expiresAt: expiresAt), pending,
              registry.context("logout-while-authorizing", expiresAt: expiresAt)] {
    do { try lease.check(); preconditionFailure("Native revocation tombstone lost") }
    catch let error as NativeFailure { require(error.code == "unavailable", "Wrong failure") }
}
print("Native Swift contracts passed: post-authorization expiry, authority, cancellation and revoke-before-start")

// Reproduce an OS authorization suspension, then revoke or cancel before it resumes.
for reason in ["logout", "cancelled", "expired"] {
    let permission = AsyncStream<Void>.makeStream()
    let entered = AsyncStream<Void>.makeStream()
    let id = "async-\(reason)"
    var timestamp = 100.0
    let lease = reason == "expired" ? ExecutionContext(expiresAt: 200, currentAuthority: { true }, now: { timestamp }) : registry.context(id, expiresAt: expiresAt)
    let mutation = Task { () -> Bool in
        try! lease.check()
        entered.continuation.yield(())
        for await _ in permission.stream { break }
        do { try lease.check(); return true } catch { return false }
    }
    for await _ in entered.stream { break }
    if reason == "logout" { registry.cancel(id, expiresAt: expiresAt) }
    if reason == "cancelled" { mutation.cancel() }
    if reason == "expired" { timestamp = 200 }
    permission.continuation.yield(())
    permission.continuation.finish()
    let executed = await mutation.value
    require(!executed, "Native mutation resumed after \(reason)")
}
print("Native Swift asynchronous authorization reproductions passed")
