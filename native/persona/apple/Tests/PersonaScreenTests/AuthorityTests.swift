import XCTest
import PersonaScreen
final class AuthorityTests: XCTestCase {
    @MainActor func testRevocationIsCheckedOnEveryOperation() throws {
        var granted = true
        let authority = ScreenAuthority { _ in granted }
        try authority.require("screen.capture")
        granted = false
        XCTAssertThrowsError(try authority.require("screen.capture"))
    }
    #if os(macOS)
    @MainActor func testNoPermissionPrecedesAnyPlatformSideEffect() async {
        let screen = MacScreen(authority: ScreenAuthority { _ in false })
        XCTAssertThrowsError(try screen.key(code: 0, down: true))
        XCTAssertThrowsError(try screen.click(x: 10, y: 10))
        XCTAssertThrowsError(try screen.accessibilityTree(pid: 1))
        do { _ = try await screen.capture(displayID: 0); XCTFail("Capture must be denied") } catch {}
    }
    #endif
}
