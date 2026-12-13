#if canImport(HealthKit)
import HealthKit
import Foundation

@MainActor final class HealthAdapter {
    static var tools: [String] { HKHealthStore.isHealthDataAvailable() ? ["health.query", "health.write"] : [] }
    private let store = HKHealthStore()
    private let catalog: [String: (HKQuantityTypeIdentifier, HKUnit)] = [
        "steps": (.stepCount, .count()), "heart_rate": (.heartRate, HKUnit.count().unitDivided(by: .minute())),
        "weight": (.bodyMass, .gramUnit(with: .kilo)), "height": (.height, .meter()),
        "active_energy": (.activeEnergyBurned, .kilocalorie()), "distance": (.distanceWalkingRunning, .meter()),
        "blood_oxygen": (.oxygenSaturation, .percent()),
    ]
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        guard HKHealthStore.isHealthDataAvailable() else { throw unsupported("HealthKit unavailable on this device") }
        let name = try a.string("type")
        guard let (identifier, unit) = catalog[name], let type = HKObjectType.quantityType(forIdentifier: identifier) else { throw unsupported("Unsupported health quantity: \(name)") }
        try requireUsage("NSHealthShareUsageDescription")
        if tool == "health.write" { try requireUsage("NSHealthUpdateUsageDescription") }
        try await store.requestAuthorization(toShare: tool == "health.write" ? [type] : [], read: [type])
        let start = try a.date("start"), end = try a.date("end")
        guard end >= start else { throw NativeFailure("invalid_request", "Invalid health range") }
        if tool == "health.write" {
            guard store.authorizationStatus(for: type) == .sharingAuthorized else { throw denied("Health write authorization denied") }
            let units: [String: HKUnit] = [
                "count": .count(), "count/min": HKUnit.count().unitDivided(by: .minute()),
                "kg": .gramUnit(with: .kilo), "g": .gram(), "lb": .pound(),
                "m": .meter(), "cm": .meterUnit(with: .centi),
                "kcal": .kilocalorie(), "kJ": .jouleUnit(with: .kilo), "%": .percent()
            ]
            guard let requested = units[try a.string("unit")] else { throw unsupported("Health unit not supported") }
            guard HKQuantity(unit: requested, doubleValue: 1).is(compatibleWith: unit) else { throw NativeFailure("invalid_request", "Health unit is incompatible") }
            let sample = HKQuantitySample(type: type, quantity: HKQuantity(unit: requested, doubleValue: try a.number("value")), start: start, end: end)
            try a.context.check()
            try await store.save(sample)
            return ["id": sample.uuid.uuidString, "saved": true]
        }
        var anchor: HKQueryAnchor?
        if let encoded = a.values["anchor"] as? String {
            guard let data = Data(base64Encoded: encoded) else { throw NativeFailure("invalid_request", "Invalid health anchor") }
            anchor = try NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
            guard anchor != nil else { throw NativeFailure("invalid_request", "Invalid health anchor") }
        }
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [.strictStartDate, .strictEndDate])
        return try await withCheckedThrowingContinuation { cont in
            let query = HKAnchoredObjectQuery(type: type, predicate: predicate, anchor: anchor, limit: a.limit) { _, samples, deleted, next, error in
                if let error { cont.resume(throwing: error); return }
                do {
                    let data = try next.map { try NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true).base64EncodedString() }
                    let rows = (samples as? [HKQuantitySample] ?? []).map { s -> [String: Any] in
                        ["id": s.uuid.uuidString, "value": s.quantity.doubleValue(for: unit), "unit": unit.unitString, "start": milliseconds(s.startDate), "end": milliseconds(s.endDate)]
                    }
                    cont.resume(returning: ["samples": rows, "deletedIds": (deleted ?? []).map { $0.uuid.uuidString }, "anchor": data as Any? ?? NSNull(), "readAuthorization": "not_disclosed_by_HealthKit"])
                } catch { cont.resume(throwing: error) }
            }
            store.execute(query)
        }
    }
}
#endif
