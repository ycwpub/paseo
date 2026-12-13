import Foundation
#if os(macOS)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif
#if canImport(MediaPlayer)
import MediaPlayer
#endif

@MainActor final class SystemAdapter {
    static var tools: [String] {
        var result = ["system.info", "system.open_url"]
        #if os(macOS) || os(iOS)
        result += ["clipboard.read", "clipboard.write", "system.shortcut", "system.call"]
        #endif
        #if os(iOS)
        result += ["system.compose_message"]
        #endif
        #if canImport(MediaPlayer) && os(iOS)
        result += ["system.media"]
        #endif
        return result
    }
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        switch tool {
        case "system.info": return ["os": ProcessInfo.processInfo.operatingSystemVersionString, "host": ProcessInfo.processInfo.hostName]
        case "clipboard.read":
            #if os(macOS)
            return ["text": NSPasteboard.general.string(forType: .string) as Any? ?? NSNull()]
            #elseif os(iOS)
            guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Clipboard requires foreground") }
            return ["text": UIPasteboard.general.string as Any? ?? NSNull()]
            #else
            throw unsupported("Clipboard unavailable on this platform")
            #endif
        case "clipboard.write":
            #if os(macOS)
            let text = try a.string("text")
            try a.context.check()
            NSPasteboard.general.clearContents()
            guard NSPasteboard.general.setString(text, forType: .string) else { throw NativeFailure("native_error", "Pasteboard rejected text") }
            #elseif os(iOS)
            guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Clipboard requires foreground") }
            try a.context.check()
            UIPasteboard.general.string = try a.string("text")
            #else
            throw unsupported("Clipboard unavailable on this platform")
            #endif
            return ["written": true]
        case "system.open_url":
            guard let url = URL(string: try a.string("url")), ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { throw NativeFailure("invalid_request", "Only HTTP(S) URLs allowed") }
            try await open(url, a.context); return ["opened": true]
        case "system.call":
            let number = try a.string("number")
            guard number.range(of: "^\\+?[0-9 ()-]{3,40}$", options: .regularExpression) != nil else { throw NativeFailure("invalid_request", "Invalid telephone number") }
            guard let url = URL(string: "tel:" + number.filter { $0.isNumber || $0 == "+" }) else { throw NativeFailure("invalid_request", "Invalid telephone URL") }
            try await open(url, a.context); return ["dialerOpened": true, "callConnected": false]
        case "system.compose_message":
            #if os(iOS)
            return try await MessageComposer.shared.compose(to: a.string("to"), body: a.string("body"), context: a.context)
            #else
            throw unsupported("No public message composer on this platform")
            #endif
        case "system.shortcut":
            var components = URLComponents(); components.scheme = "shortcuts"; components.host = "run-shortcut"
            components.queryItems = [URLQueryItem(name: "name", value: try a.string("name"))]
            if let input = a.values["input"] as? String { components.queryItems! += [URLQueryItem(name: "input", value: "text"), URLQueryItem(name: "text", value: input)] }
            guard let url = components.url else { throw NativeFailure("invalid_request", "Invalid shortcut URL") }
            try await open(url, a.context); return ["handedOff": true, "completionKnown": false]
        case "system.media":
            #if canImport(MediaPlayer) && os(iOS)
            try requireUsage("NSAppleMusicUsageDescription")
            if MPMediaLibrary.authorizationStatus() == .notDetermined {
                let status: MPMediaLibraryAuthorizationStatus = await withCheckedContinuation { c in MPMediaLibrary.requestAuthorization { c.resume(returning: $0) } }
                guard status == .authorized else { throw denied("Media library denied") }
            }
            guard MPMediaLibrary.authorizationStatus() == .authorized else { throw denied("Media library denied") }
            try a.context.check()
            let player = MPMusicPlayerController.systemMusicPlayer
            switch try a.string("action") {
            case "play": try await player.prepareToPlay(); try a.context.check(); player.play()
            case "pause": player.pause()
            case "next": player.skipToNextItem()
            case "previous": player.skipToPreviousItem()
            default: throw NativeFailure("invalid_request", "Invalid media action")
            }
            return ["commandSubmitted": true, "playbackState": player.playbackState.rawValue]
            #else
            throw unsupported("No public global media playback API on this platform")
            #endif
        default: throw unsupported("System API unavailable")
        }
    }
    private func open(_ url: URL, _ context: ExecutionContext) async throws {
        #if os(macOS)
        try context.check()
        guard NSWorkspace.shared.open(url) else { throw NativeFailure("unavailable", "No application accepted URL") }
        #elseif canImport(UIKit) && !os(watchOS)
        guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Open Paseo in foreground") }
        try context.check()
        guard await UIApplication.shared.open(url, options: [:]) else { throw NativeFailure("unavailable", "Platform rejected URL") }
        #else
        throw unsupported("URL handoff unavailable on this target")
        #endif
    }
}
