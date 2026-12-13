import Foundation
import PersonaDeviceCore

@main struct DeviceCheck {
    @MainActor static func main() async {
        let adapter = AppleDeviceAdapter()
        let unavailable = await adapter.execute(tool: "not.a.tool", args: [:])
        precondition(unavailable["status"] as? String == "failed")
        let malformed = await adapter.execute(tool: "system.open_url", args: ["url": "file:///tmp/private"])
        precondition(malformed["status"] as? String == "failed")
        let info = await adapter.execute(tool: "system.info", args: [:])
        precondition(info["status"] as? String == "succeeded")
        precondition(Set(adapter.capabilities).count == adapter.capabilities.count)
        precondition(!adapter.capabilities.contains("system.alarm"))
        print("PersonaDevice: unsupported, invalid URL, real system.info, capability uniqueness checks passed")
    }
}
