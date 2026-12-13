// Public Shortcuts URL protocol, adapted from Persona ShortcutsTool; see LICENSE.persona.
import Foundation
#if canImport(AppKit) && os(macOS)
import AppKit
#elseif canImport(UIKit) && os(iOS)
import UIKit
#endif

/// Parent supplies an owner-scoped defaults suite and routes onOpenURL to receive(_:).
/// A URL launch is not completion. Pending tokens are deliberately not restored after a crash.
@MainActor public final class ShortcutCompletionAdapter {
    public static var tools: [String] {
        #if os(iOS) || os(macOS)
        return ["shortcuts.list", "shortcuts.allow", "shortcuts.forget", "shortcuts.run"]
        #else
        return []
        #endif
    }
    private struct Allowed: Codable { let name: String; let purpose: String? }
    private struct Pending {
        let name: String
        let context: ExecutionContext
        let deadline: Date
        var answer: [String: Any]?
    }
    public struct Run { public let token: String; public let url: URL }
    private let defaults: UserDefaults
    private let scheme: String
    private let key = "paseo.persona.shortcuts.allowed.v1"
    private var allowed: [Allowed]
    private var pending: [String: Pending] = [:]

    public init(defaults: UserDefaults, callbackScheme: String) throws {
        guard callbackScheme.range(of: "^[a-z][a-z0-9+.-]{1,60}$", options: .regularExpression) != nil,
              !["http", "https", "shortcuts", "file", "tel"].contains(callbackScheme) else {
            throw NativeFailure("invalid_request", "Use a dedicated registered callback scheme")
        }
        self.defaults = defaults; scheme = callbackScheme
        if let data = defaults.data(forKey: key) {
            allowed = try JSONDecoder().decode([Allowed].self, from: data)
        } else { allowed = [] }
    }
    public var allowedNames: [String] { allowed.map(\.name).sorted() }
    private func persist(_ list: [Allowed], context: ExecutionContext) throws {
        let data = try JSONEncoder().encode(list)
        try context.check()
        defaults.set(data, forKey: key); allowed = list
    }
    public func allow(name: String, purpose: String?, context: ExecutionContext) throws {
        try validateName(name)
        guard (purpose?.utf8.count ?? 0) <= 2000 else { throw NativeFailure("invalid_request", "Purpose exceeds 2000 bytes") }
        var list = allowed.filter { $0.name != name }
        guard list.count < 100 else { throw NativeFailure("unavailable", "Shortcut allowlist is full") }
        list.append(Allowed(name: name, purpose: purpose))
        try persist(list, context: context)
    }
    public func forget(name: String, context: ExecutionContext) throws {
        try context.check()
        guard allowed.contains(where: { $0.name == name }) else { throw NativeFailure("invalid_request", "Shortcut is not allowed") }
        try persist(allowed.filter { $0.name != name }, context: context)
        pending = pending.filter { $0.value.name != name }
    }
    private func validateName(_ name: String) throws {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, name.utf8.count <= 500 else {
            throw NativeFailure("invalid_request", "Shortcut name must be nonempty and at most 500 bytes")
        }
    }
    public func prepare(name: String, input: String?, context: ExecutionContext) throws -> Run {
        try context.check(); try validateName(name)
        guard allowed.contains(where: { $0.name == name }) else { throw denied("Shortcut exact name is not in the local allowlist") }
        guard (input?.utf8.count ?? 0) <= 64_000 else { throw NativeFailure("invalid_request", "Shortcut input exceeds 64000 bytes") }
        pending = pending.filter { $0.value.deadline > Date() && (try? $0.value.context.check()) != nil }
        guard pending.isEmpty else { throw NativeFailure("unavailable", "A shortcut run is already pending") }
        let token = UUID().uuidString
        var items = [URLQueryItem(name: "name", value: name)]
        if let input { items += [URLQueryItem(name: "input", value: "text"), URLQueryItem(name: "text", value: input)] }
        for outcome in ["success", "cancel", "error"] {
            var callback = URLComponents(); callback.scheme = scheme; callback.host = "shortcut-callback"
            callback.path = "/" + outcome; callback.queryItems = [URLQueryItem(name: "token", value: token)]
            items.append(URLQueryItem(name: "x-" + outcome, value: callback.url!.absoluteString))
        }
        var components = URLComponents(); components.scheme = "shortcuts"; components.host = "x-callback-url"
        components.path = "/run-shortcut"; components.queryItems = items
        // URLComponents leaves '+' unescaped; Shortcuts may decode its query as form data.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = components.url else { throw NativeFailure("invalid_request", "Cannot encode Shortcuts URL") }
        pending[token] = Pending(name: name, context: context, deadline: Date().addingTimeInterval(90))
        return Run(token: token, url: url)
    }
    @discardableResult public func receive(_ url: URL) -> Bool {
        guard url.scheme == scheme, url.host == "shortcut-callback", url.user == nil, url.password == nil,
              url.port == nil, url.fragment == nil,
              ["/success", "/cancel", "/error"].contains(url.path), url.absoluteString.utf8.count <= 70_000,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let items = parts.queryItems,
              items.filter({ $0.name == "token" }).count == 1,
              let token = items.first(where: { $0.name == "token" })?.value,
              var run = pending[token], run.answer == nil, run.deadline > Date(),
              allowed.contains(where: { $0.name == run.name }), (try? run.context.check()) != nil else { return false }
        let outcome = String(url.path.dropFirst())
        let field = outcome == "error" ? "errorMessage" : "result"
        guard items.filter({ $0.name == field }).count <= 1 else { return false }
        run.answer = ["name": run.name, "outcome": outcome, "completionKnown": true,
                      "completionSource": "Shortcuts x-callback-url", "output": items.first(where: { $0.name == field })?.value as Any? ?? NSNull()]
        pending[token] = run; return true
    }
    public func consume(token: String, context: ExecutionContext) throws -> [String: Any] {
        try context.check()
        guard let run = pending[token] else { throw NativeFailure("unavailable", "No pending shortcut run") }
        try run.context.check()
        guard let answer = run.answer else { throw NativeFailure("unavailable", "Shortcut completion is unknown") }
        pending[token] = nil; return answer
    }
    public func abandon(token: String) { pending[token] = nil }
    /// Trusted parent logout/revocation hook. No OS shortcut is cancelled by clearing local state.
    public func reset() { pending.removeAll(); allowed.removeAll(); defaults.removeObject(forKey: key) }

    public func execute(_ tool: String, args: [String: Any], context: ExecutionContext, onEffect: (() -> Void)? = nil) async throws -> [String: Any] {
        try context.check()
        guard Self.tools.contains(tool) else { throw unsupported("Shortcuts operation unavailable on this target") }
        let a = ExtensionArguments(args)
        switch tool {
        case "shortcuts.list":
            try a.keys([])
            return ["shortcuts": allowed.map { ["name": $0.name, "purpose": $0.purpose as Any? ?? NSNull()] },
                    "source": "local_user_allowlist", "installedShortcutsEnumerated": false]
        case "shortcuts.allow":
            try a.keys(["name", "purpose"])
            let name = try a.text("name", max: 500)
            try allow(name: name, purpose: a.optionalText("purpose", max: 2000), context: context)
            return ["name": name, "allowed": true, "installedShortcutVerified": false]
        case "shortcuts.forget":
            try a.keys(["name"])
            let name = try a.text("name", max: 500); try forget(name: name, context: context)
            return ["name": name, "allowed": false]
        case "shortcuts.run":
            try a.keys(["name", "input"])
            #if os(iOS)
            guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "Shortcut launch requires foreground") }
            #elseif os(macOS)
            guard NSApplication.shared.isActive else { throw NativeFailure("unavailable", "Shortcut launch requires foreground") }
            #else
            throw unsupported("Shortcuts launch unavailable on this target")
            #endif
            let run = try prepare(name: a.text("name", max: 500), input: a.optionalText("input", max: 64_000), context: context)
            defer { abandon(token: run.token) }
            try context.check()
            onEffect?()
            #if os(iOS)
            let opened = await UIApplication.shared.open(run.url, options: [:])
            #elseif os(macOS)
            let opened = NSWorkspace.shared.open(run.url)
            #else
            let opened = false
            #endif
            guard opened else { throw NativeFailure("unavailable", "No application accepted Shortcuts URL") }
            while let waiting = pending[run.token], waiting.deadline > Date() {
                try context.check()
                guard allowed.contains(where: { $0.name == waiting.name }) else { throw denied("Shortcut allowlist revoked") }
                if waiting.answer != nil { return try consume(token: run.token, context: context) }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            // The action may have happened. The parent must store an unknown receipt, never retry automatically.
            throw NativeFailure("completion_unknown", "Shortcuts launched but no correlated callback arrived; it may still be running")
        default: throw unsupported("Unknown shortcut operation")
        }
    }
}
