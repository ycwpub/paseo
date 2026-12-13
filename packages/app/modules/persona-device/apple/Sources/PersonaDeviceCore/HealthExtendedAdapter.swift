// Public HealthKit adapters inspired by Persona HealthRecords/HealthTool; see LICENSE.persona.
import Foundation
import CoreFoundation
#if canImport(CryptoKit)
import CryptoKit
#endif
#if canImport(HealthKit)
import HealthKit
#endif
#if canImport(UIKit) && os(iOS)
import UIKit
#endif

struct ExtensionArguments {
    let values: [String: Any]
    init(_ values: [String: Any]) { self.values = values }
    func keys(_ allowed: Set<String>) throws {
        guard Set(values.keys).isSubset(of: allowed) else { throw NativeFailure("invalid_request", "Unknown native argument") }
    }
    func text(_ key: String, max: Int = 1000) throws -> String {
        guard let text = values[key] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf8.count <= max else {
            throw NativeFailure("invalid_request", "Missing or oversized string: \(key)")
        }
        return text
    }
    func optionalText(_ key: String, max: Int = 1000) throws -> String? {
        values[key] == nil ? nil : try text(key, max: max)
    }
    func number(_ key: String) throws -> Double { try Arguments(values).number(key) }
    func date(_ key: String) throws -> Date {
        let date = Date(timeIntervalSince1970: try number(key) / 1000)
        guard date >= .distantPast, date <= .distantFuture else { throw NativeFailure("invalid_request", "Date outside supported calendar range: \(key)") }
        return date
    }
    func integer(_ key: String, default fallback: Int?, range: ClosedRange<Int>) throws -> Int {
        if values[key] == nil, let fallback { return fallback }
        let n = try number(key)
        guard n.rounded() == n, n >= Double(range.lowerBound), n <= Double(range.upperBound) else { throw NativeFailure("invalid_request", "Integer out of bounds: \(key)") }
        return Int(n)
    }
}

// HealthKit callbacks and task cancellation may race; only one can resume the waiter.
private final class HealthQueryWaiter<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Error>?
    private var answer: Result<Value, Error>?
    var isFinished: Bool { lock.lock(); defer { lock.unlock() }; return answer != nil }
    func attach(_ continuation: CheckedContinuation<Value, Error>) {
        lock.lock()
        if let answer { lock.unlock(); continuation.resume(with: answer) }
        else { self.continuation = continuation; lock.unlock() }
    }
    func finish(_ answer: Result<Value, Error>) {
        lock.lock()
        guard self.answer == nil else { lock.unlock(); return }
        self.answer = answer
        let continuation = self.continuation; self.continuation = nil
        lock.unlock(); continuation?.resume(with: answer)
    }
}

/// Opt-in, dedicated owner directory. Locked-device readability is an explicit privacy tradeoff.
/// Parent must clear on logout, health-source disable, or permission changes; never use a shared account directory.
@MainActor public final class HealthSnapshotCache {
    private let directory: URL
    public private(set) var revision = 0
    public init(directory: URL) throws {
        guard directory.isFileURL else { throw NativeFailure("invalid_request", "Snapshot directory must be local") }
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: directory.path)
        #endif
        var url = directory
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }
    private func path(_ key: String) throws -> URL {
        #if canImport(CryptoKit)
        let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest + ".json")
        #else
        throw unsupported("Snapshot key hashing unavailable")
        #endif
    }
    public func save(key: String, output: [String: Any], context: ExecutionContext, expectedRevision: Int? = nil) throws {
        guard expectedRevision == nil || expectedRevision == revision else { throw NativeFailure("unavailable", "Snapshot cache was cleared during the query") }
        let envelope: [String: Any] = ["key": key, "asOf": milliseconds(Date()), "output": output]
        let data = try JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys])
        guard data.count <= 4 * 1024 * 1024 else { throw NativeFailure("unavailable", "Health snapshot exceeds local size limit") }
        let file = try path(key)
        try context.check()
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: file, options: .atomic)
        #endif
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
            .filter { $0.pathExtension == "json" }.sorted {
                (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast <
                (try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            }
        for old in files.prefix(max(0, files.count - 32)) { try FileManager.default.removeItem(at: old) }
    }
    public func read(key: String) throws -> [String: Any]? {
        let file = try path(key)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= 4 * 1024 * 1024 else { throw NativeFailure("unavailable", "Snapshot exceeds local size limit") }
        guard let envelope = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any],
              envelope["key"] as? String == key, let asOf = envelope["asOf"] as? Double,
              var output = envelope["output"] as? [String: Any] else { throw NativeFailure("native_error", "Invalid local snapshot") }
        output["source"] = "snapshot"; output["asOf"] = asOf; output["stale"] = true
        output["readAuthorization"] = "not_disclosed_by_HealthKit"
        return output
    }
    public func clear() throws {
        revision += 1
        for file in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) where file.pathExtension == "json" {
            try FileManager.default.removeItem(at: file)
        }
    }
}

/// Additive registration facade; no existing registry or backend schema is modified by these files.
@MainActor public final class NativeToolExtensions {
    public let health: HealthExtendedAdapter
    public let maps = MapsAdapter()
    public let alarms: AlarmAdapter
    public let shortcuts: ShortcutCompletionAdapter
    public init(defaults: UserDefaults, callbackScheme: String, healthSnapshots: HealthSnapshotCache? = nil) throws {
        health = HealthExtendedAdapter(snapshots: healthSnapshots)
        alarms = AlarmAdapter(defaults: defaults)
        shortcuts = try ShortcutCompletionAdapter(defaults: defaults, callbackScheme: callbackScheme)
    }
    public var capabilities: [String] {
        HealthExtendedAdapter.tools + MapsAdapter.tools + AlarmAdapter.tools + ShortcutCompletionAdapter.tools
    }
    public func reset() async throws { maps.reset(); shortcuts.reset(); try await health.reset() }
    public func execute(tool: String, args: [String: Any], context: ExecutionContext) async -> [String: Any] {
        var effectStarted = false
        let onEffect = { effectStarted = true }
        do {
            try context.check()
            let output: [String: Any]
            switch tool {
            case let t where HealthExtendedAdapter.tools.contains(t): output = try await health.execute(t, args: args, context: context, onEffect: onEffect)
            case let t where MapsAdapter.tools.contains(t): output = try await maps.execute(t, args: args, context: context, onEffect: onEffect)
            case let t where AlarmAdapter.tools.contains(t): output = try await alarms.execute(t, args: args, context: context, onEffect: onEffect)
            case let t where ShortcutCompletionAdapter.tools.contains(t): output = try await shortcuts.execute(t, args: args, context: context, onEffect: onEffect)
            default: throw unsupported("Native extension unavailable on this target: \(tool)")
            }
            try context.check()
            guard JSONSerialization.isValidJSONObject(output) else { throw NativeFailure("native_error", "Native extension returned non-JSON output") }
            return ["status": "succeeded", "output": output]
        } catch let error as NativeFailure {
            let ambiguous = effectStarted || error.code == "completion_unknown"
            return ["status": ambiguous ? "unknown" : "failed", "error": ["code": error.code, "message": error.message]]
        } catch {
            return ["status": "unknown", "error": ["code": "native_error", "message": String(error.localizedDescription.prefix(2000))]]
        }
    }
}

@MainActor public final class HealthExtendedAdapter {
    public static var tools: [String] {
        #if canImport(HealthKit)
        return HKHealthStore.isHealthDataAvailable() ? ["health.types", "health.request_access", "health.samples", "health.sources", "health.summary", "health.workouts", "health.workout_detail", "health.write_sample", "health.watch", "health.unwatch"] : []
        #else
        return []
        #endif
    }
    private let snapshots: HealthSnapshotCache?
    #if canImport(HealthKit)
    private let store = HKHealthStore()
    private struct Watch { let query: HKObserverQuery; let context: ExecutionContext; let id: UUID }
    private var watches: [String: Watch] = [:]
    private var monitor: Task<Void, Never>?
    #endif
    public init(snapshots: HealthSnapshotCache? = nil) { self.snapshots = snapshots }
    public func reset() async throws {
        #if canImport(HealthKit)
        let types = watches.keys.compactMap { name in Self.catalog.first(where: { $0.name == name })?.type }
        for watch in watches.values { store.stop(watch.query) }
        watches.removeAll(); monitor?.cancel(); monitor = nil
        #endif
        try snapshots?.clear()
        #if canImport(HealthKit)
        for type in types { try await store.disableBackgroundDelivery(for: type) }
        #endif
    }
    public func execute(_ tool: String, args: [String: Any], context: ExecutionContext, onEffect: (() -> Void)? = nil) async throws -> [String: Any] {
        try context.check()
        #if canImport(HealthKit)
        guard HKHealthStore.isHealthDataAvailable() else { throw unsupported("HealthKit unavailable on this device") }
        return try await executeAvailable(tool, args, context, onEffect)
        #else
        throw unsupported("HealthKit SDK unavailable")
        #endif
    }
    #if canImport(HealthKit)
    struct Entry { let name: String; let type: HKObjectType?; let identifier: String; let kind: String }
    // HealthKit has no type-enumeration API. This is a public identifier catalog, not discovered private data.
    static let catalog: [Entry] = {
        let quantities = "BodyMassIndex BodyFatPercentage Height BodyMass LeanBodyMass WaistCircumference AppleSleepingWristTemperature StepCount DistanceWalkingRunning DistanceCycling DistanceWheelchair BasalEnergyBurned ActiveEnergyBurned FlightsClimbed AppleExerciseTime PushCount DistanceSwimming SwimmingStrokeCount VO2Max DistanceDownhillSnowSports AppleStandTime AppleMoveTime PhysicalEffort EstimatedWorkoutEffortScore WorkoutEffortScore TimeInDaylight DistanceRowing RowingSpeed DistancePaddleSports PaddleSportsSpeed DistanceCrossCountrySkiing CrossCountrySkiingSpeed DistanceSkatingSports WalkingSpeed WalkingDoubleSupportPercentage WalkingAsymmetryPercentage WalkingStepLength SixMinuteWalkTestDistance StairAscentSpeed StairDescentSpeed AppleWalkingSteadiness RunningStrideLength RunningVerticalOscillation RunningGroundContactTime RunningPower RunningSpeed CyclingSpeed CyclingPower CyclingFunctionalThresholdPower CyclingCadence HeartRate RestingHeartRate WalkingHeartRateAverage HeartRateVariabilitySDNN HeartRateRecoveryOneMinute AtrialFibrillationBurden OxygenSaturation BodyTemperature BasalBodyTemperature BloodPressureSystolic BloodPressureDiastolic RespiratoryRate AppleSleepingBreathingDisturbances BloodGlucose ElectrodermalActivity InhalerUsage InsulinDelivery BloodAlcoholContent ForcedVitalCapacity ForcedExpiratoryVolume1 PeakExpiratoryFlowRate PeripheralPerfusionIndex NumberOfTimesFallen NumberOfAlcoholicBeverages EnvironmentalAudioExposure HeadphoneAudioExposure EnvironmentalSoundReduction UVExposure UnderwaterDepth WaterTemperature DietaryEnergyConsumed DietaryProtein DietaryCarbohydrates DietaryFiber DietarySugar DietaryFatTotal DietaryFatPolyunsaturated DietaryFatMonounsaturated DietaryFatSaturated DietaryCholesterol DietarySodium DietaryVitaminA DietaryVitaminB6 DietaryVitaminB12 DietaryVitaminC DietaryVitaminD DietaryVitaminE DietaryVitaminK DietaryCalcium DietaryIron DietaryThiamin DietaryRiboflavin DietaryNiacin DietaryFolate DietaryBiotin DietaryPantothenicAcid DietaryPhosphorus DietaryIodine DietaryMagnesium DietaryZinc DietarySelenium DietaryCopper DietaryManganese DietaryChromium DietaryMolybdenum DietaryChloride DietaryPotassium DietaryCaffeine DietaryWater".split(separator: " ").map(String.init)
        let categories = "SleepAnalysis AppleStandHour MindfulSession HighHeartRateEvent LowHeartRateEvent IrregularHeartRhythmEvent LowCardioFitnessEvent EnvironmentalAudioExposureEvent HeadphoneAudioExposureEvent HandwashingEvent ToothbrushingEvent AppleWalkingSteadinessEvent SleepApneaEvent MenstrualFlow IntermenstrualBleeding InfrequentMenstrualCycles IrregularMenstrualCycles PersistentIntermenstrualBleeding ProlongedMenstrualPeriods OvulationTestResult CervicalMucusQuality SexualActivity Contraceptive Pregnancy PregnancyTestResult ProgesteroneTestResult Lactation BleedingAfterPregnancy BleedingDuringPregnancy AbdominalCramps Acne AppetiteChanges BladderIncontinence Bloating BreastPain ChestTightnessOrPain Chills Constipation Coughing Diarrhea Dizziness DrySkin Fainting Fatigue Fever GeneralizedBodyAche HairLoss Headache Heartburn HotFlashes LossOfSmell LossOfTaste LowerBackPain MemoryLapse MoodChanges Nausea NightSweats PelvicPain RapidPoundingOrFlutteringHeartbeat RunnyNose ShortnessOfBreath SinusCongestion SkippedHeartbeat SleepChanges SoreThroat VaginalDryness Vomiting Wheezing".split(separator: " ").map(String.init)
        func snake(_ value: String) -> String {
            value.replacingOccurrences(of: "([A-Z]+)([A-Z][a-z])", with: "$1_$2", options: .regularExpression)
                .replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1_$2", options: .regularExpression).lowercased()
        }
        return quantities.map { suffix in
            let id = "HKQuantityTypeIdentifier" + suffix
            return Entry(name: snake(suffix), type: HKObjectType.quantityType(forIdentifier: HKQuantityTypeIdentifier(rawValue: id)), identifier: id, kind: "quantity")
        } + categories.map { suffix in
            let id = "HKCategoryTypeIdentifier" + suffix
            return Entry(name: snake(suffix), type: HKObjectType.categoryType(forIdentifier: HKCategoryTypeIdentifier(rawValue: id)), identifier: id, kind: "category")
        } + [Entry(name: "workout", type: HKObjectType.workoutType(), identifier: HKObjectType.workoutType().identifier, kind: "workout"),
             Entry(name: "activity_summary", type: HKObjectType.activitySummaryType(), identifier: HKObjectType.activitySummaryType().identifier, kind: "activity_summary")]
    }()
    private func entry(_ raw: String) throws -> Entry {
        let aliases = ["steps": "step_count", "distance": "distance_walking_running", "weight": "body_mass", "sleep": "sleep_analysis", "active_energy": "active_energy_burned", "resting_energy": "basal_energy_burned", "dietary_energy": "dietary_energy_consumed", "protein": "dietary_protein", "carbs": "dietary_carbohydrates", "fat": "dietary_fat_total"]
        let name = aliases[raw] ?? raw
        guard let entry = Self.catalog.first(where: { $0.name == name || $0.identifier == name }), entry.type != nil else { throw unsupported("Health type is not supported by this OS: \(raw)") }
        return entry
    }
    private var protectedDataAvailable: Bool {
        #if os(iOS)
        return UIApplication.shared.isProtectedDataAvailable
        #else
        return true
        #endif
    }
    private func authorize(_ types: Set<HKObjectType>, context: ExecutionContext, write: Set<HKSampleType> = []) async throws {
        try requireUsage("NSHealthShareUsageDescription")
        if !write.isEmpty { try requireUsage("NSHealthUpdateUsageDescription") }
        try context.check()
        #if os(iOS)
        let status = try await store.getRequestStatusForAuthorization(toShare: write, read: types)
        try context.check()
        if status == .shouldRequest, UIApplication.shared.applicationState != .active {
            throw NativeFailure("unavailable", "New HealthKit authorization requires foreground")
        }
        #endif
        try await store.requestAuthorization(toShare: write, read: types)
        try context.check()
    }
    private func typeList(_ args: [String: Any]) throws -> [Entry] {
        guard let raw = args["types"] as? [String], !raw.isEmpty, raw.count <= 20 else { throw NativeFailure("invalid_request", "types must contain 1 through 20 health type names") }
        let entries = try raw.map(entry)
        guard Set(entries.map(\.name)).count == entries.count else { throw NativeFailure("invalid_request", "Duplicate health types") }
        return entries
    }
    private func range(_ a: ExtensionArguments) throws -> (Date, Date) {
        let start = try a.date("start"), end = try a.date("end")
        guard end >= start, end.timeIntervalSince(start) <= 366 * 86400 else { throw NativeFailure("invalid_request", "Health range must be ordered and at most 366 days") }
        return (start, end)
    }
    private func executeAvailable(_ tool: String, _ args: [String: Any], _ context: ExecutionContext, _ onEffect: (() -> Void)?) async throws -> [String: Any] {
        let a = ExtensionArguments(args)
        if tool == "health.types" {
            try a.keys(["kind"])
            let kind = try a.optionalText("kind", max: 30)
            guard kind == nil || ["quantity", "category", "workout", "activity_summary"].contains(kind!) else { throw NativeFailure("invalid_request", "Unknown health kind") }
            return ["types": Self.catalog.filter { kind == nil || $0.kind == kind }.map {
                ["name": $0.name, "identifier": $0.identifier, "kind": $0.kind, "supported": $0.type != nil] as [String: Any]
            }, "source": "public_HealthKit_identifier_catalog", "readAuthorization": "not_disclosed_by_HealthKit"]
        }
        if tool == "health.request_access" {
            try a.keys(["types"]); let entries = try typeList(args)
            try await authorize(Set(entries.compactMap(\.type)), context: context)
            return ["requestedTypes": entries.map(\.name), "readAuthorization": "not_disclosed_by_HealthKit"]
        }
        if tool == "health.watch" || tool == "health.unwatch" {
            try a.keys(["types"]); let entries = try typeList(args)
            guard entries.allSatisfy({ $0.type is HKSampleType }) else { throw unsupported("Activity summaries cannot be watched as samples") }
            if tool == "health.unwatch" {
                for entry in entries { try context.check(); await stopWatch(entry.name, disableDelivery: true) }
                try snapshots?.clear()
                return ["watching": watches.keys.sorted()]
            }
            guard snapshots != nil else { throw NativeFailure("unavailable", "Parent must opt into an owner-scoped Health snapshot directory") }
            try await authorize(Set(entries.compactMap(\.type)), context: context)
            for entry in entries { try await startWatch(entry, context) }
            return ["watching": watches.keys.sorted(), "source": "HealthKit observer", "backgroundDeliveryGuaranteed": false, "leaseExpiresAt": context.expiresAt]
        }
        if tool == "health.write_sample" { return try await write(a, context, onEffect) }
        let summary = tool == "health.summary"
        if summary {
            try a.keys(["metrics", "days"])
            let days = try a.integer("days", default: 7, range: 1...90)
            let raw = args["metrics"] ?? ["steps"]
            guard let metrics = raw as? [String], !metrics.isEmpty, metrics.count <= 20 else { throw NativeFailure("invalid_request", "metrics must contain 1 through 20 names") }
            let entries = try metrics.map(entry)
            guard Set(entries.map(\.name)).count == entries.count else { throw NativeFailure("invalid_request", "Duplicate summary metrics") }
            let calendar = Calendar.current
            let end = Date(), start = calendar.date(byAdding: .day, value: -(days - 1), to: calendar.startOfDay(for: end))!
            let key = "summary:\(days):\(entries.map(\.name).sorted().joined(separator: ",")):\(calendar.timeZone.identifier)"
            return try await cached(key, context) {
                try await self.authorize(Set(entries.compactMap(\.type)), context: context)
                return try await self.dailySummary(entries, start, end, calendar, context)
            }
        }
        guard ["health.samples", "health.sources", "health.workouts", "health.workout_detail"].contains(tool) else { throw unsupported("Unknown health operation") }
        try a.keys(tool == "health.workout_detail" ? ["id", "start", "end"] : tool == "health.workouts" ? ["start", "end", "limit", "anchor"] : tool == "health.sources" ? ["type", "start", "end"] : ["type", "start", "end", "limit", "anchor", "unit"])
        let e = try entry(tool.hasPrefix("health.workout") ? "workout" : a.text("type", max: 200))
        let (start, end) = try range(a)
        let limit = try a.integer("limit", default: 50, range: 1...200)
        var predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [.strictStartDate, .strictEndDate])
        if tool == "health.workout_detail" {
            guard let id = UUID(uuidString: try a.text("id", max: 36)) else { throw NativeFailure("invalid_request", "Workout id must be a UUID") }
            predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [predicate, HKQuery.predicateForObject(with: id)])
        }
        let anchorText = try a.optionalText("anchor", max: 64_000)
        let anchor: HKQueryAnchor?
        if let text = anchorText {
            guard let data = Data(base64Encoded: text), let decoded = try NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data) else { throw NativeFailure("invalid_request", "Invalid HealthKit anchor") }
            anchor = decoded
        } else { anchor = nil }
        let requestedUnit = try a.optionalText("unit", max: 100)
        if let requestedUnit {
            guard e.kind == "quantity", Self.units[requestedUnit] != nil else { throw NativeFailure("invalid_request", "unit must be a supported quantity unit") }
        }
        if e.kind == "activity_summary" { try a.keys(["type", "start", "end"]) }
        let keyData = try JSONSerialization.data(withJSONObject: ["tool": tool, "args": args], options: [.sortedKeys])
        let key = String(decoding: keyData, as: UTF8.self)
        return try await cached(key, context, fallback: {
            guard anchorText == nil, requestedUnit == nil, let snapshot = try self.snapshots?.read(key: "watch:\(e.name)") else { return nil }
            let id = tool == "health.workout_detail" ? try a.text("id", max: 36) : nil
            return try Self.snapshotPage(snapshot, start: start, end: end, limit: limit, id: id, sources: tool == "health.sources")
        }) {
            try await self.authorize([e.type!], context: context)
            if tool == "health.sources" {
                guard let type = e.type as? HKSampleType else { throw unsupported("Sources require a sample type") }
                let result = try await self.sources(type, predicate, context)
                return result
            }
            if e.kind == "activity_summary" { return try await self.activitySummaries(start, end, context) }
            guard let type = e.type as? HKSampleType else { throw unsupported("Health type is not sample-readable") }
            let unit = try await self.unit(type, requestedUnit)
            var result = try await self.samples(type, predicate, anchor, limit, unit, context)
            result["type"] = e.name
            if tool == "health.workout_detail" {
                guard let rows = result["samples"] as? [[String: Any]], let first = rows.first else { throw NativeFailure("unavailable", "Workout not visible; missing or read access denied") }
                result["workout"] = first
            }
            return result
        }
    }
    private func cached(_ key: String, _ context: ExecutionContext, fallback: (() throws -> [String: Any]?)? = nil, _ read: () async throws -> [String: Any]) async throws -> [String: Any] {
        try context.check()
        let revision = snapshots?.revision
        if !protectedDataAvailable {
            guard let result = try snapshots?.read(key: key) ?? fallback?() else { throw NativeFailure("device_locked", "HealthKit locked; no matching owner-scoped snapshot") }
            try context.check(); return result
        }
        do {
            var result = try await read()
            try context.check()
            result["source"] = "HealthKit"; result["asOf"] = milliseconds(Date())
            result["readAuthorization"] = "not_disclosed_by_HealthKit"
            try snapshots?.save(key: key, output: result, context: context, expectedRevision: revision)
            return result
        } catch {
            if (error as? HKError)?.code == .errorDatabaseInaccessible, let result = try snapshots?.read(key: key) ?? fallback?() {
                try context.check(); return result
            }
            throw error
        }
    }
    private func unit(_ type: HKSampleType, _ requested: String?) async throws -> HKUnit? {
        guard let quantity = type as? HKQuantityType else {
            guard requested == nil else { throw NativeFailure("invalid_request", "unit is only valid for quantities") }
            return nil
        }
        let preferred = try await store.preferredUnits(for: [quantity])[quantity]
        guard let preferred else { throw NativeFailure("unavailable", "HealthKit did not provide a unit for this quantity") }
        guard let requested else { return preferred }
        // Never pass arbitrary text to HKUnit's exception-raising parser.
        guard let unit = Self.units[requested], HKQuantity(unit: unit, doubleValue: 1).is(compatibleWith: preferred) else { throw NativeFailure("invalid_request", "Unknown or incompatible health unit") }
        return unit
    }
    private static var units: [String: HKUnit] {
        ["count": .count(), "count/min": HKUnit.count().unitDivided(by: .minute()), "kg": .gramUnit(with: .kilo), "g": .gram(), "m": .meter(), "km": .meterUnit(with: .kilo), "kcal": .kilocalorie(), "s": .second(), "min": .minute(), "%": .percent(), "mmHg": .millimeterOfMercury(), "degC": .degreeCelsius()]
    }
    nonisolated static func snapshotPage(_ snapshot: [String: Any], start: Date, end: Date, limit: Int, id: String? = nil, sources: Bool = false) throws -> [String: Any] {
        guard let windowStart = snapshot["start"] as? Double, let windowEnd = snapshot["end"] as? Double,
              let rows = snapshot["samples"] as? [[String: Any]] else { throw NativeFailure("native_error", "Invalid watched health snapshot") }
        guard milliseconds(start) >= windowStart, milliseconds(start) <= windowEnd else { throw NativeFailure("device_locked", "Requested range starts outside the watched snapshot window") }
        let selected = rows.filter { row in
            guard let from = row["start"] as? Double, let to = row["end"] as? Double else { return false }
            return from >= milliseconds(start) && to <= milliseconds(end) && (id == nil || row["id"] as? String == id)
        }
        var result: [String: Any] = ["source": "snapshot", "asOf": snapshot["asOf"] as Any? ?? NSNull(), "stale": true,
            "readAuthorization": "not_disclosed_by_HealthKit", "cachedWindowStart": windowStart, "cachedWindowEnd": windowEnd,
            "requestedRangeCovered": milliseconds(end) <= windowEnd && snapshot["snapshotComplete"] as? Bool == true]
        if sources {
            var seenSources = Set<String>(), seenDevices = Set<String>()
            result["sources"] = selected.compactMap { $0["source"] as? [String: Any] }.filter {
                seenSources.insert($0["bundleIdentifier"] as? String ?? "").inserted
            }
            result["devices"] = selected.compactMap { $0["device"] as? [String: Any] }.filter {
                seenDevices.insert(((try? JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys])) ?? Data()).base64EncodedString()).inserted
            }
            result["sourceDiscoveryComplete"] = false
        } else {
            result["samples"] = Array(selected.prefix(limit)); result["pageMayHaveMore"] = selected.count > limit
            result["anchor"] = NSNull(); result["deletedIds"] = NSNull(); result["anchorValid"] = false
            if id != nil { result["workout"] = selected.first as Any? ?? NSNull() }
        }
        return result
    }
    private func samples(_ type: HKSampleType, _ predicate: NSPredicate, _ anchor: HKQueryAnchor?, _ limit: Int, _ unit: HKUnit?, _ context: ExecutionContext) async throws -> [String: Any] {
        try context.check()
        return try await queryResult(context) { finish in
            HKAnchoredObjectQuery(type: type, predicate: predicate, anchor: anchor, limit: limit) { _, samples, deleted, next, error in
                if let error { finish(.failure(error)); return }
                do {
                    let text = try next.map { try NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true).base64EncodedString() }
                    finish(.success(["samples": (samples ?? []).map { Self.sampleJSON($0, unit: unit) }, "deletedIds": (deleted ?? []).map { $0.uuid.uuidString }, "anchor": text as Any? ?? NSNull(), "pageMayHaveMore": (samples?.count ?? 0) >= limit]))
                } catch { finish(.failure(error)) }
            }
        }
    }
    private func recent(_ type: HKSampleType, _ predicate: NSPredicate, _ limit: Int, _ context: ExecutionContext) async throws -> [HKSample] {
        try context.check()
        return try await queryResult(context) { finish in
            HKSampleQuery(sampleType: type, predicate: predicate, limit: limit, sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: false)]) { _, samples, error in
                if let error { finish(.failure(error)) } else { finish(.success(samples ?? [])) }
            }
        }
    }
    private func sources(_ type: HKSampleType, _ predicate: NSPredicate, _ context: ExecutionContext) async throws -> [String: Any] {
        let sources: [HKSource] = try await queryResult(context) { finish in
            HKSourceQuery(sampleType: type, samplePredicate: predicate) { _, sources, error in
                if let error { finish(.failure(error)) } else { finish(.success(Array(sources ?? []))) }
            }
        }
        let samples = try await recent(type, predicate, 200, context)
        var seen = Set<String>()
        let devices = samples.compactMap { Self.deviceJSON($0.device) }.filter { device in
            let data = (try? JSONSerialization.data(withJSONObject: device, options: [.sortedKeys])) ?? Data()
            return seen.insert(data.base64EncodedString()).inserted
        }
        return ["sources": sources.sorted { $0.bundleIdentifier < $1.bundleIdentifier }.map { ["name": $0.name, "bundleIdentifier": $0.bundleIdentifier] }, "devices": devices, "devicesSampleLimit": 200, "deviceDiscoveryComplete": samples.count < 200]
    }
    nonisolated static func sampleJSON(_ sample: HKSample, unit: HKUnit?) -> [String: Any] {
        let revision = sample.sourceRevision, os = revision.operatingSystemVersion
        var result: [String: Any] = ["id": sample.uuid.uuidString, "type": sample.sampleType.identifier, "start": milliseconds(sample.startDate), "end": milliseconds(sample.endDate),
            "source": ["name": revision.source.name, "bundleIdentifier": revision.source.bundleIdentifier, "version": revision.version as Any? ?? NSNull(), "productType": revision.productType as Any? ?? NSNull(), "osVersion": "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"],
            "device": deviceJSON(sample.device) as Any? ?? NSNull(), "metadata": metadataJSON(sample.metadata)]
        if let quantity = sample as? HKQuantitySample, let unit, quantity.quantity.is(compatibleWith: unit) {
            result["value"] = quantity.quantity.doubleValue(for: unit); result["unit"] = unit.unitString
        }
        if let category = sample as? HKCategorySample {
            result["value"] = category.value
            if category.categoryType.identifier == HKCategoryTypeIdentifier.sleepAnalysis.rawValue {
                result["valueLabel"] = [0: "in_bed", 1: "asleep_unspecified", 2: "awake", 3: "asleep_core", 4: "asleep_deep", 5: "asleep_rem"][category.value] ?? "unknown"
            }
        }
        if let workout = sample as? HKWorkout {
            result["activityType"] = workout.workoutActivityType.rawValue; result["durationSeconds"] = workout.duration
            result["distanceMeters"] = workout.totalDistance?.doubleValue(for: .meter()) as Any? ?? NSNull()
            result["activeEnergyKcal"] = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie()) as Any? ?? NSNull()
            result["events"] = (workout.workoutEvents ?? []).prefix(200).map { ["type": $0.type.rawValue, "start": milliseconds($0.dateInterval.start), "durationSeconds": $0.dateInterval.duration] as [String: Any] }
        }
        return result
    }
    nonisolated private static func deviceJSON(_ device: HKDevice?) -> [String: Any]? {
        guard let device else { return nil }
        // UDI and localIdentifier intentionally excluded: they identify hardware, not the reading.
        return ["name": device.name as Any? ?? NSNull(), "manufacturer": device.manufacturer as Any? ?? NSNull(), "model": device.model as Any? ?? NSNull(), "hardwareVersion": device.hardwareVersion as Any? ?? NSNull(), "firmwareVersion": device.firmwareVersion as Any? ?? NSNull(), "softwareVersion": device.softwareVersion as Any? ?? NSNull()]
    }
    nonisolated private static func metadataJSON(_ metadata: [String: Any]?) -> [String: Any] {
        var result: [String: Any] = [:]
        for key in (metadata ?? [:]).keys.sorted().prefix(100) {
            let value = metadata![key]!
            if let n = value as? NSNumber {
                result[String(key.prefix(200))] = CFGetTypeID(n) == CFBooleanGetTypeID() ? n.boolValue as Any : n.doubleValue.isFinite ? n.doubleValue as Any : NSNull()
            } else if let date = value as? Date { result[String(key.prefix(200))] = milliseconds(date) }
            else if let text = value as? String { result[String(key.prefix(200))] = String(text.prefix(500)) }
            else if let quantity = value as? HKQuantity { result[String(key.prefix(200))] = String(quantity.description.prefix(500)) }
            else { result[String(key.prefix(200))] = NSNull() }
        }
        return result
    }
    private func activitySummaries(_ start: Date, _ end: Date, _ context: ExecutionContext) async throws -> [String: Any] {
        let calendar = Calendar.current
        var from = calendar.dateComponents([.era, .year, .month, .day], from: start), to = calendar.dateComponents([.era, .year, .month, .day], from: end)
        from.calendar = calendar; to.calendar = calendar
        let predicate = HKQuery.predicate(forActivitySummariesBetweenStart: from, end: to)
        try context.check()
        let rows: [[String: Any]] = try await queryResult(context) { finish in
            HKActivitySummaryQuery(predicate: predicate) { _, summaries, error in
                if let error { finish(.failure(error)); return }
                finish(.success((summaries ?? []).map {
                    ["day": milliseconds(calendar.date(from: $0.dateComponents(for: calendar))!), "activeEnergyKcal": $0.activeEnergyBurned.doubleValue(for: .kilocalorie()), "exerciseMinutes": $0.appleExerciseTime.doubleValue(for: .minute()), "standHours": $0.appleStandHours.doubleValue(for: .count())]
                }))
            }
        }
        return ["days": rows]
    }
    private func dailySummary(_ entries: [Entry], _ start: Date, _ end: Date, _ calendar: Calendar, _ context: ExecutionContext) async throws -> [String: Any] {
        var byDay: [Double: [String: Any]] = [:]
        for entry in entries {
            try context.check()
            if let quantity = entry.type as? HKQuantityType {
                let unit = try await unit(quantity, nil)!
                let cumulative = quantity.aggregationStyle == .cumulative
                let options: HKStatisticsOptions = cumulative ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax]
                let predicate = HKQuery.predicateForSamples(withStart: start, end: end)
                let rows: [(Double, [String: Any])] = try await queryResult(context) { finish in
                    let query = HKStatisticsCollectionQuery(quantityType: quantity, quantitySamplePredicate: predicate, options: options, anchorDate: start, intervalComponents: DateComponents(day: 1))
                    query.initialResultsHandler = { _, collection, error in
                        if let error { finish(.failure(error)); return }
                        var rows: [(Double, [String: Any])] = []
                        collection?.enumerateStatistics(from: start, to: end) { stats, _ in
                            var values: [String: Any] = ["unit": unit.unitString]
                            if let q = stats.sumQuantity() { values["sum"] = q.doubleValue(for: unit) }
                            if let q = stats.averageQuantity() { values["average"] = q.doubleValue(for: unit) }
                            if let q = stats.minimumQuantity() { values["min"] = q.doubleValue(for: unit) }
                            if let q = stats.maximumQuantity() { values["max"] = q.doubleValue(for: unit) }
                            if values.count > 1 { rows.append((milliseconds(stats.startDate), values)) }
                        }
                        finish(.success(rows))
                    }
                    return query
                }
                for (day, values) in rows { byDay[day, default: [:]][entry.name] = values }
            } else if entry.name == "activity_summary" {
                let output = try await activitySummaries(start, end, context)
                for row in output["days"] as? [[String: Any]] ?? [] { if let day = row["day"] as? Double { byDay[day, default: [:]][entry.name] = row } }
            } else if let type = entry.type as? HKSampleType {
                let predicate = HKQuery.predicateForSamples(withStart: start, end: end)
                let rows = try await recent(type, predicate, 10_001, context)
                guard rows.count <= 10_000 else { throw NativeFailure("unavailable", "Summary sample cap exceeded; reduce range") }
                var day = start
                while day < end {
                    let next = calendar.date(byAdding: .day, value: 1, to: day)!, boundary = min(next, end)
                    let samples = rows.filter { $0.endDate > day && $0.startDate < boundary }
                    if !samples.isEmpty {
                        var values: [String: Any] = ["sampleCount": samples.count]
                        if entry.name == "sleep_analysis" {
                            let spans = samples.compactMap { sample -> (Double, Double)? in
                                guard let sample = sample as? HKCategorySample, [1, 3, 4, 5].contains(sample.value) else { return nil }
                                return (max(day, sample.startDate).timeIntervalSince1970, min(boundary, sample.endDate).timeIntervalSince1970)
                            }
                            values["asleepSeconds"] = Self.sleepSeconds(spans)
                        } else if entry.kind == "workout" {
                            values["durationSeconds"] = samples.compactMap { $0 as? HKWorkout }.filter { $0.startDate >= day && $0.startDate < boundary }.reduce(0) { $0 + $1.duration }
                        } else { values["categoryValues"] = samples.compactMap { ($0 as? HKCategorySample)?.value } }
                        byDay[milliseconds(day), default: [:]][entry.name] = values
                    }
                    day = next
                }
            }
        }
        return ["days": byDay.keys.sorted().map { ["day": $0, "metrics": byDay[$0]!, "partial": calendar.isDateInToday(Date(timeIntervalSince1970: $0 / 1000))] as [String: Any] }, "timezone": calendar.timeZone.identifier, "start": milliseconds(start), "end": milliseconds(end)]
    }
    nonisolated static func sleepSeconds(_ spans: [(Double, Double)]) -> Double {
        var end = -Double.infinity, total = 0.0
        for (start, stop) in spans.sorted(by: { $0.0 < $1.0 }) where stop > start {
            total += max(0, stop - max(start, end)); end = max(end, stop)
        }
        return total
    }
    private func queryResult<Value>(_ context: ExecutionContext, make: (@escaping @Sendable (Result<Value, Error>) -> Void) -> HKQuery) async throws -> Value {
        try context.check()
        let waiter = HealthQueryWaiter<Value>()
        let result: Value = try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                waiter.attach(continuation)
                guard !waiter.isFinished else { return }
                let query = make { waiter.finish($0) }
                do { try context.check() } catch { waiter.finish(.failure(error)); return }
                store.execute(query)
                Task { @MainActor [store] in
                    while !waiter.isFinished {
                        do { try context.check() } catch { waiter.finish(.failure(error)); break }
                        try? await Task.sleep(nanoseconds: 250_000_000)
                    }
                    store.stop(query)
                }
            }
        }, onCancel: { waiter.finish(.failure(CancellationError())) })
        try context.check()
        return result
    }
    private func write(_ a: ExtensionArguments, _ context: ExecutionContext, _ onEffect: (() -> Void)?) async throws -> [String: Any] {
        try a.keys(["metric", "value", "start", "end"])
        let metric = try a.text("metric", max: 50)
        guard ["steps", "distance", "active_energy", "weight", "sleep"].contains(metric) else { throw unsupported("Only one approved steps/distance/energy/weight/sleep sample may be saved") }
        let start = try a.date("start")
        let end = a.values["end"] == nil ? start : try a.date("end")
        guard start <= end, end <= Date(), end.timeIntervalSince(start) <= 86400, metric != "sleep" || end > start else { throw NativeFailure("invalid_request", "Health write must be in the past and at most 24 hours") }
        let entry = try entry(metric), type = entry.type as! HKSampleType
        let sample: HKSample
        if metric == "sleep" {
            guard a.values["value"] == nil else { throw NativeFailure("invalid_request", "Sleep uses a time interval, not value") }
            sample = HKCategorySample(type: type as! HKCategoryType, value: HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue, start: start, end: end)
        } else {
            let value = try a.number("value")
            let maximum = ["steps": 200_000.0, "distance": 1_000_000, "active_energy": 50_000, "weight": 1000][metric]!
            guard value >= 0, value <= maximum, metric != "steps" || value.rounded() == value, metric != "weight" || (value > 0 && end == start) else { throw NativeFailure("invalid_request", "Health amount outside safe bounds or non-point weight") }
            let unit: HKUnit = metric == "steps" ? .count() : metric == "distance" ? .meter() : metric == "active_energy" ? .kilocalorie() : .gramUnit(with: .kilo)
            sample = HKQuantitySample(type: type as! HKQuantityType, quantity: HKQuantity(unit: unit, doubleValue: value), start: start, end: end)
        }
        try await authorize([type], context: context, write: [type])
        guard store.authorizationStatus(for: type) == .sharingAuthorized else { throw denied("Health write permission denied") }
        try context.check(); onEffect?(); try await store.save(sample)
        return ["saved": true, "id": sample.uuid.uuidString, "source": "HealthKit"]
    }
    private func startWatch(_ entry: Entry, _ context: ExecutionContext) async throws {
        let type = entry.type as! HKSampleType
        await stopWatch(entry.name, disableDelivery: false)
        let id = UUID()
        let query = HKObserverQuery(sampleType: type, predicate: nil) { [weak self] _, complete, error in
            Task { @MainActor [weak self] in
                defer { complete() }
                guard let self, error == nil, let watch = self.watches[entry.name], watch.id == id, self.protectedDataAvailable,
                      (try? watch.context.check()) != nil else { return }
                try? await self.refresh(entry, watch.context, watchID: id)
            }
        }
        try context.check()
        watches[entry.name] = Watch(query: query, context: context, id: id)
        store.execute(query)
        do {
            try await store.enableBackgroundDelivery(for: type, frequency: .hourly)
            try context.check()
            try await refresh(entry, context, watchID: id)
        } catch { await stopWatch(entry.name, disableDelivery: true); throw error }
        if monitor == nil {
            monitor = Task { [weak self] in
                while !Task.isCancelled {
                    guard let self else { return }
                    for name in self.watches.keys.sorted() {
                        if let watch = self.watches[name], (try? watch.context.check()) == nil { await self.stopWatch(name, disableDelivery: true) }
                    }
                    if self.watches.isEmpty { self.monitor = nil; return }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
            }
        }
    }
    private func stopWatch(_ name: String, disableDelivery: Bool) async {
        guard let watch = watches.removeValue(forKey: name) else { return }
        store.stop(watch.query)
        if disableDelivery, let type = Self.catalog.first(where: { $0.name == name })?.type { try? await store.disableBackgroundDelivery(for: type) }
    }
    private func refresh(_ entry: Entry, _ context: ExecutionContext, watchID: UUID) async throws {
        guard protectedDataAvailable else { throw NativeFailure("device_locked", "Cannot refresh HealthKit snapshot while locked") }
        let revision = snapshots?.revision
        let end = Date(), start = end.addingTimeInterval(-7 * 86400), type = entry.type as! HKSampleType
        let rows = try await recent(type, HKQuery.predicateForSamples(withStart: start, end: end), 2001, context)
        let unit = try await unit(type, nil)
        try context.check()
        guard watches[entry.name]?.id == watchID else { throw NativeFailure("unavailable", "Health watch was stopped during refresh") }
        try snapshots?.save(key: "watch:\(entry.name)", output: ["samples": rows.prefix(2000).map { Self.sampleJSON($0, unit: unit) }, "snapshotComplete": rows.count <= 2000, "start": milliseconds(start), "end": milliseconds(end), "type": entry.name], context: context, expectedRevision: revision)
    }
    #endif
}
