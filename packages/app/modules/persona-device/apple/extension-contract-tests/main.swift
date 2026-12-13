import Foundation
#if canImport(HealthKit)
import HealthKit
#endif

@main struct ExtensionContracts {
    @MainActor static func main() async throws {
        var checks = 0
        func expect(_ condition: @autoclosure () throws -> Bool, _ message: String) rethrows {
            let passed = try condition()
            precondition(passed, message); checks += 1
        }
        func rejects(_ body: () throws -> Void) {
            do { try body(); preconditionFailure("Expected rejection") }
            catch { checks += 1 }
        }
        let live = ExecutionContext(expiresAt: Date().timeIntervalSince1970 * 1000 + 60_000, currentAuthority: { true })
        let expired = ExecutionContext(expiresAt: 0, currentAuthority: { true })
        let suite = "persona-extension-contract-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let shortcuts = try ShortcutCompletionAdapter(defaults: defaults, callbackScheme: "paseo-contract")
        try shortcuts.allow(name: "Exact & Name", purpose: "contract", context: live)
        expect(shortcuts.allowedNames == ["Exact & Name"], "Exact allowlist")
        rejects { _ = try shortcuts.prepare(name: "exact & name", input: nil, context: live) }
        rejects { _ = try shortcuts.prepare(name: "Exact & Name", input: nil, context: expired) }
        let run = try shortcuts.prepare(name: "Exact & Name", input: "a&b?x=1", context: live)
        let parts = URLComponents(url: run.url, resolvingAgainstBaseURL: false)!
        expect(parts.queryItems?.first(where: { $0.name == "text" })?.value == "a&b?x=1", "Nested URL encoding")
        let success = URL(string: parts.queryItems!.first(where: { $0.name == "x-success" })!.value!)!
        expect(!shortcuts.receive(URL(string: "wrong://shortcut-callback/success?token=\(run.token)")!), "Scheme checked")
        expect(!shortcuts.receive(URL(string: "paseo-contract://shortcut-callback/success?token=wrong")!), "Token checked")
        expect(!shortcuts.receive(URL(string: success.absoluteString + "&token=duplicate")!), "Duplicate token rejected")
        expect(shortcuts.receive(URL(string: success.absoluteString + "&result=real%20callback")!), "Correlated callback")
        expect(!shortcuts.receive(success), "Callback replay rejected")
        let answer = try shortcuts.consume(token: run.token, context: live)
        expect(answer["completionKnown"] as? Bool == true && answer["outcome"] as? String == "success", "Callback completion")
        let unanswered = try shortcuts.prepare(name: "Exact & Name", input: nil, context: live)
        rejects { _ = try shortcuts.consume(token: unanswered.token, context: live) }
        shortcuts.abandon(token: unanswered.token)
        rejects { _ = try shortcuts.consume(token: unanswered.token, context: live) }
        let restored = try ShortcutCompletionAdapter(defaults: defaults, callbackScheme: "paseo-contract")
        expect(restored.allowedNames == ["Exact & Name"], "Allowlist persisted")
        for outcome in ["cancel", "error"] {
            let run = try shortcuts.prepare(name: "Exact & Name", input: nil, context: live)
            expect(shortcuts.receive(URL(string: "paseo-contract://shortcut-callback/\(outcome)?token=\(run.token)&errorMessage=reported")!), "Callback outcome accepted")
            let answer = try shortcuts.consume(token: run.token, context: live)
            expect(answer["outcome"] as? String == outcome, "No false success for cancellation/error")
        }
        var authorized = true
        let revocable = ExecutionContext(expiresAt: live.expiresAt, currentAuthority: { authorized })
        let revoked = try shortcuts.prepare(name: "Exact & Name", input: nil, context: revocable)
        authorized = false
        expect(!shortcuts.receive(URL(string: "paseo-contract://shortcut-callback/success?token=\(revoked.token)")!), "Revocation checked at callback")
        rejects { try shortcuts.forget(name: "Exact & Name", context: expired) }
        try shortcuts.forget(name: "Exact & Name", context: live)
        expect(shortcuts.allowedNames.isEmpty, "Forget removes allowlist")
        try shortcuts.allow(name: "Exact & Name", purpose: nil, context: live)
        let forgotten = try shortcuts.prepare(name: "Exact & Name", input: nil, context: live)
        try shortcuts.forget(name: "Exact & Name", context: live)
        expect(!shortcuts.receive(URL(string: "paseo-contract://shortcut-callback/success?token=\(forgotten.token)")!), "Forget invalidates pending callback")

        try expect(try AlarmRequest.parse(["time": "07:30", "repeat": ["fri", "mon", "fri"]]).weekdays == ["mon", "fri"], "Weekdays normalized")
        for args: [String: Any] in [["time": "24:00"], ["time": "7:3"], ["time": "08:00", "repeat": ["invalid"]], ["time": "2000-01-01T00:00:00Z"], ["time": "2099-01-01T00:00:00Z", "repeat": ["mon"]]] {
            rejects { _ = try AlarmRequest.parse(args) }
        }
        rejects { _ = try AlarmRequest.timerSeconds(["seconds": true]) }
        rejects { _ = try AlarmRequest.timerSeconds(["seconds": 1.5]) }
        try expect(try AlarmRequest.timerSeconds(["seconds": 86400]) == 86400, "Timer bounds")
        rejects { _ = try MapDestination.parse(["latitude": 91, "longitude": 0]) }
        rejects { _ = try MapDestination.parse(["latitude": true, "longitude": 0]) }
        rejects { _ = try MapDestination.parse(["latitude": 1, "longitude": 2, "mode": "flight"]) }
        rejects { _ = try MapDestination.origin(["from_latitude": 1]) }
        try expect(try MapDestination.origin([:]) == nil, "Origin may be current location")
        rejects { _ = try ExtensionArguments(["start": Double.greatestFiniteMagnitude]).date("start") }
        rejects { _ = try ExtensionArguments(["limit": Double.greatestFiniteMagnitude]).integer("limit", default: nil, range: 1...200) }
        rejects { _ = try ExtensionArguments(["unexpected": true]).keys([]) }
        let extensions = try NativeToolExtensions(defaults: defaults, callbackScheme: "paseo-contract")
        let deniedRun = await extensions.execute(tool: "maps.navigate", args: ["latitude": 1, "longitude": 2], context: expired)
        expect(deniedRun["status"] as? String == "failed", "Facade denies expired lease")
        let unknown = await extensions.execute(tool: "not.real", args: [:], context: live)
        expect((unknown["error"] as? [String: String])?["code"] == "unsupported", "Unknown extension fails")
        expect(Set(extensions.capabilities).count == extensions.capabilities.count, "Unique capability catalog")
        #if !os(iOS)
        expect(AlarmAdapter.tools.isEmpty, "AlarmKit absent on macOS")
        let alarm = await extensions.execute(tool: "alarms.list", args: [:], context: live)
        expect(alarm["status"] as? String == "failed", "Unsupported alarm never fakes success")
        #endif
        #if canImport(HealthKit)
        let sample = HKQuantitySample(type: HKQuantityType(.stepCount), quantity: HKQuantity(unit: .count(), doubleValue: 17), start: Date(timeIntervalSince1970: 10), end: Date(timeIntervalSince1970: 20), metadata: ["note": "evidence", "flag": true])
        let json = HealthExtendedAdapter.sampleJSON(sample, unit: .count())
        expect(json["value"] as? Double == 17, "Actual HKQuantitySample serialized")
        expect(JSONSerialization.isValidJSONObject(json), "Health metadata is JSON")
        expect((json["source"] as? [String: Any])?["bundleIdentifier"] != nil, "Source revision preserved")
        expect(HealthExtendedAdapter.catalog.contains(where: { $0.name == "sleep_analysis" }), "Category discovery")
        expect(HealthExtendedAdapter.catalog.contains(where: { $0.name == "workout" }), "Workout discovery")
        expect(HealthExtendedAdapter.sleepSeconds([(0, 10), (5, 15), (20, 30)]) == 25, "Sleep overlap union")
        let watched: [String: Any] = ["samples": [json], "start": 0.0, "end": 30_000.0, "asOf": 30_000.0, "snapshotComplete": true]
        let page = try HealthExtendedAdapter.snapshotPage(watched, start: Date(timeIntervalSince1970: 5), end: Date(timeIntervalSince1970: 25), limit: 1)
        expect((page["samples"] as? [[String: Any]])?.count == 1 && page["source"] as? String == "snapshot", "Watched samples filtered with provenance")
        expect(page["anchorValid"] as? Bool == false && page["anchor"] is NSNull, "Snapshot never manufactures HealthKit anchor")
        let partial = try HealthExtendedAdapter.snapshotPage(watched, start: Date(timeIntervalSince1970: 5), end: Date(timeIntervalSince1970: 40), limit: 1)
        expect(partial["requestedRangeCovered"] as? Bool == false, "Stale coverage is explicit")
        rejects { _ = try HealthExtendedAdapter.snapshotPage(watched, start: Date(timeIntervalSince1970: -1), end: Date(timeIntervalSince1970: 25), limit: 1) }
        #endif
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("persona-health-contract-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let cache = try HealthSnapshotCache(directory: directory)
        try cache.save(key: "owner:type:range", output: ["samples": [["id": "fixture"]]], context: live)
        let reopened = try HealthSnapshotCache(directory: directory)
        try expect(try reopened.read(key: "owner:type:range")?["source"] as? String == "snapshot", "Durable snapshot provenance")
        try expect(try reopened.read(key: "other-range") == nil, "Snapshot scope exact")
        rejects { try cache.save(key: "revoked", output: [:], context: expired) }
        let revision = cache.revision
        try cache.clear()
        rejects { try cache.save(key: "late", output: [:], context: live, expectedRevision: revision) }
        try expect(try reopened.read(key: "owner:type:range") == nil, "Snapshot deletion")
        let cancelledLease = ExecutionContext(expiresAt: live.expiresAt, currentAuthority: { true }, cancelled: { true })
        let cancellation = await extensions.execute(tool: "shortcuts.allow", args: ["name": "not allowed"], context: cancelledLease)
        expect(cancellation["status"] as? String == "failed" && extensions.shortcuts.allowedNames.isEmpty, "Cancelled lease cannot mutate allowlist")
        print("Native extension contracts passed: \(checks) checks; no OS operation success simulated")
    }
}
