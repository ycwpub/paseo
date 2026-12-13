// Public subset of PersonaLink PhoneScreenSession, not private CGVirtualDisplayBridge (MIT).
#if os(macOS)
import AppKit
import ScreenCaptureKit
import PersonaDeviceCore

public enum PhoneBridgeMode: String, Codable { case macWindowToPhone, simulatorWindow, physicalIPhone, privateVirtualDisplay }
@MainActor public final class MacPhoneBridge {
    private let authority: ScreenAuthority
    public let video: ScreenCaptureSource
    public init(authority: ScreenAuthority, sink: @escaping (ScreenPacket) throws -> Void) {
        self.authority = authority
        let linked = ScreenAuthority { operation in
            (try? authority.require("screen.phoneBridge")) != nil && (try? authority.require(operation)) != nil
        }
        video = ScreenCaptureSource(authority: linked, sink: sink)
    }
    public static func validateWindow(mode: PhoneBridgeMode, bundleIdentifier: String) throws {
        guard mode != .physicalIPhone, mode != .privateVirtualDisplay else { throw NativeFailure("unsupported", "Physical iPhone input and private virtual displays are not supported") }
        let isSimulator = bundleIdentifier == "com.apple.iphonesimulator"
        guard (mode == .simulatorWindow) == isSimulator else { throw NativeFailure("invalid_request", "Simulator window must be explicitly identified; it is not a physical iPhone") }
    }
    public func start(mode: PhoneBridgeMode, windowID: CGWindowID) async throws {
        try authority.require("screen.phoneBridge")
        guard mode != .physicalIPhone, mode != .privateVirtualDisplay else {
            throw NativeFailure("unsupported", "No public macOS API for physical iPhone input or Persona's private virtual display; use an existing Mac window")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        try authority.require("screen.phoneBridge")
        guard let window = content.windows.first(where: { $0.windowID == windowID }), let app = window.owningApplication else { throw NativeFailure("unavailable", "Requested window unavailable") }
        try Self.validateWindow(mode: mode, bundleIdentifier: app.bundleIdentifier)
        try await video.start(windowID: windowID)
    }
    public func stop() async { await video.stop() }
}
#endif
