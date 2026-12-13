#if canImport(HomeKit)
import HomeKit
import Foundation

@MainActor final class HomeAdapter: NSObject, HMHomeManagerDelegate {
    static let tools = ["system.home_control"]
    private var manager: HMHomeManager?
    private var ready = false
    private var pending: CheckedContinuation<Void, Error>?
    private var timeout: Task<Void, Never>?
    func execute(_ a: Arguments) async throws -> Any {
        try requireUsage("NSHomeKitUsageDescription")
        if !ready {
            guard pending == nil else { throw NativeFailure("unavailable", "HomeKit is loading") }
            defer { timeout?.cancel(); timeout = nil }
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                pending = cont
                if manager == nil { manager = HMHomeManager(); manager?.delegate = self }
                timeout = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 10_000_000_000)
                    guard !Task.isCancelled else { return }
                    guard let self, let c = self.pending else { return }
                    self.pending = nil; c.resume(throwing: NativeFailure("unavailable", "HomeKit discovery timed out; check entitlement and permission"))
                }
            }
        }
        guard let manager, manager.authorizationStatus.contains(.authorized) else { throw denied("HomeKit authorization denied") }
        let id = try a.string("accessoryId"), control = try a.string("control")
        guard let accessory = manager.homes.flatMap({ $0.accessories }).first(where: { $0.uniqueIdentifier.uuidString == id }) else { throw NativeFailure("unavailable", "Home accessory not found") }
        // Accept a characteristic UUID or public HomeKit characteristic type, never a fuzzy name.
        let matches = accessory.services.flatMap { $0.characteristics }.filter { $0.uniqueIdentifier.uuidString == control || $0.characteristicType == control }
        guard matches.count == 1, let characteristic = matches.first else { throw NativeFailure("ambiguous", "Control must identify one characteristic") }
        guard characteristic.properties.contains(HMCharacteristicPropertyWritable) else { throw denied("Home characteristic is read-only") }
        guard let value = a.values["value"] else { throw NativeFailure("invalid_request", "Missing control value") }
        try a.context.check()
        try await characteristic.writeValue(value)
        return ["accessoryId": id, "characteristicId": characteristic.uniqueIdentifier.uuidString, "written": true]
    }
    func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        timeout?.cancel()
        ready = true; let cont = pending; pending = nil; cont?.resume()
    }
}
#endif
