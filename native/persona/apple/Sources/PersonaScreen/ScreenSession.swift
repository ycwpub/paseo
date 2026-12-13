#if os(macOS)
import AppKit
import ScreenCaptureKit
import PersonaDeviceCore

/// Production caller for the Mac screen/control adapters. One authorized session
/// binds the ScreenCaptureKit source, the CGEvent/AX input methods and the phone
/// bridge to a single Paseo authority; every operation re-checks the authority at
/// commit time, so a revoked permission stops capture and input immediately.
@MainActor public final class MacScreenSession {
    public let authority: ScreenAuthority
    public let capture: MacScreen
    public let phoneBridge: MacPhoneBridge
    private let sink: (Data) throws -> Void
    private var source: ScreenCaptureSource?

    public init(authority: ScreenAuthority, sink: @escaping (Data) throws -> Void) {
        self.authority = authority
        self.sink = sink
        self.capture = MacScreen(authority: authority)
        self.phoneBridge = MacPhoneBridge(authority: authority) { [sink] packet in
            try sink(packet.framed())
        }
    }

    /// Continuously share a display or window into the parent's bounded media channel.
    public func startShare(displayID: CGDirectDisplayID? = nil, windowID: CGWindowID? = nil, maxEdge: Int = 1600, fps: Int = 30, kbps: Int = 3000) async throws {
        try authority.require("screen.capture")
        let next = ScreenCaptureSource(authority: authority) { [sink, authority] packet in
            try authority.require("screen.capture")
            try sink(packet.framed())
        }
        await source?.stop()
        source = next
        try await next.start(displayID: displayID, windowID: windowID, maxEdge: maxEdge, fps: fps, kbps: kbps)
    }
    public func stopShare() async { await source?.stop(); source = nil }

    // Mac AX / input operations, each re-checked at commit.
    public func snapshot(displayID: CGDirectDisplayID, maxEdge: Int = 1600) async throws -> Data {
        try authority.require("screen.capture")
        return try await capture.capture(displayID: displayID, maxEdge: maxEdge)
    }
    public func accessibilityTree(pid: pid_t, maxNodes: Int = 300) throws -> [[String: Any]] {
        try authority.require("screen.accessibility")
        return try capture.accessibilityTree(pid: pid, maxNodes: maxNodes)
    }
    public func setFocusedText(pid: pid_t, text: String) throws {
        try authority.require("screen.input")
        try capture.setFocusedText(pid: pid, text: text)
    }
    public func click(x: Double, y: Double) throws {
        try authority.require("screen.input")
        try capture.click(x: x, y: y)
    }
    public func key(code: CGKeyCode, down: Bool) throws {
        try authority.require("screen.input")
        try capture.key(code: code, down: down)
    }
    public func startPhoneBridge(mode: PhoneBridgeMode, windowID: CGWindowID) async throws {
        try authority.require("screen.phoneBridge")
        try await phoneBridge.start(mode: mode, windowID: windowID)
    }
    public func stopPhoneBridge() async { await phoneBridge.stop() }
}
#endif
