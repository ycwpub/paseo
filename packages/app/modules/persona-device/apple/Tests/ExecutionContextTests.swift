import XCTest
@testable import PersonaDeviceCore

final class ExecutionContextTests: XCTestCase {
    func testMutationRechecksAfterAuthorization() throws {
        var now = 100.0
        var authority = true
        var cancelled = false
        var mutations = 0
        let context = ExecutionContext(expiresAt: 200, currentAuthority: { authority }, cancelled: { cancelled }, now: { now })
        func commit(afterAuthorization authorize: () -> Void) throws {
            authorize()
            try context.check()
            mutations += 1
        }
        try commit(afterAuthorization: {})
        XCTAssertEqual(mutations, 1)
        for reason in ["expired", "logout", "cancelled"] {
            now = 100; authority = true; cancelled = false
            XCTAssertThrowsError(try commit {
                if reason == "expired" { now = 200 }
                if reason == "logout" { authority = false }
                if reason == "cancelled" { cancelled = true }
            }) { error in XCTAssertEqual((error as? NativeFailure)?.code, "unavailable") }
            XCTAssertEqual(mutations, 1)
        }
    }
    func testRevocationBeforeStartAndDuringAuthorizationCannotBeReset() throws {
        let registry = ExecutionRegistry()
        let expiresAt = Date().timeIntervalSince1970 * 1000 + 60_000
        registry.cancel("before-start", expiresAt: expiresAt)
        XCTAssertThrowsError(try registry.context("before-start", expiresAt: expiresAt).check())
        let pending = registry.context("during-authorization", expiresAt: expiresAt)
        try pending.check()
        registry.cancel("during-authorization", expiresAt: expiresAt)
        XCTAssertThrowsError(try pending.check())
        XCTAssertThrowsError(try registry.context("during-authorization", expiresAt: expiresAt).check())
    }
    @MainActor func testExpiredNativeExecutionCannotWritePasteboard() async {
        let result = await AppleDeviceAdapter().execute(tool: "clipboard.write", args: ["text": "must not write"],
            context: ExecutionContext(expiresAt: 0, currentAuthority: { true }))
        XCTAssertEqual(result["status"] as? String, "failed")
        XCTAssertEqual((result["error"] as? [String: String])?["code"], "unavailable")
    }
}
