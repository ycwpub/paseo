import XCTest
@testable import PersonaDeviceCore
final class DeviceTests: XCTestCase {
    @MainActor func testUnsupportedNeverSucceeds() async {
        let result = await AppleDeviceAdapter().execute(tool: "not.a.tool", args: [:])
        XCTAssertEqual(result["status"] as? String, "failed")
        XCTAssertEqual((result["error"] as? [String: String])?["code"], "unsupported")
    }
    func testEpochMillisecondsAndMissingArguments() throws {
        XCTAssertEqual(try Arguments(["start": 123000]).date("start").timeIntervalSince1970, 123)
        XCTAssertThrowsError(try Arguments([:]).string("id"))
    }
    @MainActor func testCapabilitiesAreUnique() {
        let caps = AppleDeviceAdapter().capabilities
        XCTAssertEqual(Set(caps).count, caps.count)
        XCTAssertFalse(caps.contains("system.alarm"))
    }
}
