// Adapted from PersonaScreen capture and input APIs (MIT).
#if os(macOS)
import AppKit
import ApplicationServices
import ScreenCaptureKit
import ImageIO
import UniformTypeIdentifiers
import PersonaDeviceCore

@MainActor public final class MacScreen {
    private let authority: ScreenAuthority
    public init(authority: ScreenAuthority) { self.authority = authority }
    public func capture(displayID: CGDirectDisplayID, maxEdge: Int = 1600) async throws -> Data {
        try authority.require("screen.capture")
        guard CGPreflightScreenCaptureAccess() else { throw NativeFailure("permission_denied", "Enable Screen Recording in System Settings") }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) else { throw NativeFailure("unavailable", "Display disconnected") }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        let scale = min(1, Double(min(4096, max(1, maxEdge))) / Double(max(display.width, display.height)))
        config.width = max(1, Int(Double(display.width) * scale)); config.height = max(1, Int(Double(display.height) * scale)); config.showsCursor = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        try authority.require("screen.capture")
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { throw NativeFailure("native_error", "PNG encoder unavailable") }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { throw NativeFailure("native_error", "PNG encoding failed") }
        return data as Data
    }
    public func accessibilityTree(pid: pid_t, maxNodes: Int = 300) throws -> [[String: Any]] {
        try requireAccessibility("screen.accessibility")
        guard pid > 0 else { throw NativeFailure("invalid_request", "Invalid process ID") }
        let root = AXUIElementCreateApplication(pid)
        var rows: [[String: Any]] = []
        func read(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
            var value: CFTypeRef?; guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }; return value
        }
        func visit(_ element: AXUIElement, _ depth: Int) {
            guard depth < 20 && rows.count < min(2000, max(1, maxNodes)) else { return }
            guard let role = read(element, kAXRoleAttribute) as? String else { return }
            let subrole = read(element, kAXSubroleAttribute) as? String ?? ""
            var row: [String: Any] = ["role": role, "subrole": subrole, "depth": depth]
            if subrole != kAXSecureTextFieldSubrole {
                row["title"] = read(element, kAXTitleAttribute) as? String ?? ""
                row["value"] = (read(element, kAXValueAttribute) as? String).map { String($0.prefix(4000)) } ?? ""
            }
            rows.append(row)
            for child in (read(element, kAXChildrenAttribute) as? [AXUIElement] ?? []) { visit(child, depth + 1) }
        }
        visit(root, 0)
        guard !rows.isEmpty else { throw NativeFailure("unavailable", "No accessible application tree") }
        return rows
    }
    public func setFocusedText(pid: pid_t, text: String) throws {
        try requireAccessibility("screen.input")
        guard text.count <= 100000 && pid > 0 else { throw NativeFailure("invalid_request", "Invalid text or process") }
        var raw: CFTypeRef?
        let app = AXUIElementCreateApplication(pid)
        guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &raw) == .success, let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { throw NativeFailure("unavailable", "No focused accessibility element") }
        let element = unsafeBitCast(raw, to: AXUIElement.self)
        var subrole: CFTypeRef?; _ = AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole)
        guard (subrole as? String) != kAXSecureTextFieldSubrole else { throw NativeFailure("permission_denied", "Secure text entry is excluded") }
        let error = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString)
        guard error == .success else { throw NativeFailure("native_error", "AX text action failed: \(error.rawValue)") }
    }
    /// Submission means posted to the event system, not that the target app acted on it.
    public func click(x: Double, y: Double) throws {
        try requireAccessibility("screen.input")
        guard x.isFinite, y.isFinite, NSScreen.screens.contains(where: {
            guard let id = $0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return false }
            return CGDisplayBounds(id.uint32Value).contains(CGPoint(x: x, y: y))
        }) else { throw NativeFailure("invalid_request", "Coordinates outside screen") }
        let point = CGPoint(x: x, y: y)
        guard let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
              let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) else { throw NativeFailure("native_error", "CGEvent allocation failed") }
        down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap)
    }
    public func key(code: CGKeyCode, down: Bool) throws {
        try requireAccessibility("screen.input")
        guard code <= 127, let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { throw NativeFailure("invalid_request", "Invalid key event") }
        event.post(tap: .cghidEventTap)
    }
    private func requireAccessibility(_ operation: String) throws {
        try authority.require(operation)
        guard AXIsProcessTrusted() else { throw NativeFailure("permission_denied", "Enable Accessibility in System Settings") }
    }
}
#endif
