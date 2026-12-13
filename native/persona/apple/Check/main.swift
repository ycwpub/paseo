import Foundation
import PersonaScreen
import PersonaSurfaces
import PersonaDeviceCore

@main struct ScreenCheck {
    @MainActor static func main() async throws {
        var granted = false
        let authority = ScreenAuthority(check: { _ in granted })
        do { try authority.require("screen.capture"); fatalError("Default-deny failed") }
        catch let error as NativeFailure { precondition(error.code == "permission_denied") }
        granted = true; try authority.require("screen.capture")
        granted = false
        do { try authority.require("screen.capture"); fatalError("Revocation failed") }
        catch let error as NativeFailure { precondition(error.code == "permission_denied") }
        do { _ = try await SurfaceSession.load(); fatalError("Unregistered surface returned success") }
        catch let error as SurfaceFailure { precondition(error.code == "unavailable") }
        let sample = Data([0, 0, 0, 2, 0x65, 0x88])
        let packet = try ScreenPacket.frame(number: 7, captureMicros: 123456, keyframe: true, sample: sample)
        let framed = try packet.framed()
        precondition(Array(framed.prefix(5)) == [0, 0, 0, 20, 3])
        var parser = ScreenPacketParser()
        var parsed: [ScreenPacket] = []
        for byte in framed { parsed += try parser.push(Data([byte])) }
        precondition(parsed == [packet])
        let decoded = try parsed[0].videoFrame()
        precondition(decoded.number == 7 && decoded.captureMicros == 123456 && decoded.keyframe && decoded.sample == sample)
        let format = try ScreenPacket.format([Data([1, 2]), Data([3])])
        precondition(format.body == Data([2, 0, 2, 1, 2, 0, 1, 3]))
        let coalesced = try parser.push(format.framed() + framed)
        precondition(coalesced == [format, packet])
        do { _ = try parser.push(Data([0, 64, 0, 1])); fatalError("Oversize video length") }
        catch let error as NativeFailure { precondition(error.code == "invalid_request") }
        do { _ = try parser.push(framed); fatalError("Parser continued after error") }
        catch let error as NativeFailure { precondition(error.code == "invalid_request") }
        do { _ = try ScreenPacket(kind: 3, body: Data([1])).videoFrame(); fatalError("Truncated frame") }
        catch let error as NativeFailure { precondition(error.code == "invalid_request") }
        #if os(macOS)
        try MacPhoneBridge.validateWindow(mode: .simulatorWindow, bundleIdentifier: "com.apple.iphonesimulator")
        try MacPhoneBridge.validateWindow(mode: .macWindowToPhone, bundleIdentifier: "com.apple.Terminal")
        do { try MacPhoneBridge.validateWindow(mode: .macWindowToPhone, bundleIdentifier: "com.apple.iphonesimulator"); fatalError("Simulator misidentified") }
        catch let error as NativeFailure { precondition(error.code == "invalid_request") }
        do { try MacPhoneBridge.validateWindow(mode: .simulatorWindow, bundleIdentifier: "com.apple.Terminal"); fatalError("Mac misidentified") }
        catch let error as NativeFailure { precondition(error.code == "invalid_request") }
        granted = true
        let bridge = MacPhoneBridge(authority: authority, sink: { _ in })
        do { try await bridge.start(mode: .physicalIPhone, windowID: 1); fatalError("Claimed physical iPhone") }
        catch let error as NativeFailure { precondition(error.code == "unsupported") }
        do { try await bridge.start(mode: .privateVirtualDisplay, windowID: 1); fatalError("Claimed private display") }
        catch let error as NativeFailure { precondition(error.code == "unsupported") }
        granted = false
        do { try await bridge.start(mode: .simulatorWindow, windowID: 1); fatalError("Bridge ignored revocation") }
        catch let error as NativeFailure { precondition(error.code == "permission_denied") }
        #endif
        print("Video checks: reference binary fixture, fragmented/coalesced frames, format bytes, bounds, malformed frame and fail-closed parser; bridge unsupported/revocation passed")
        print("PersonaScreen: default-deny, current authorization, revocation and unregistered surface checks passed")
    }
}
