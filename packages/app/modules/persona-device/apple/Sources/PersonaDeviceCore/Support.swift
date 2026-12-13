// Adapted from Persona PhoneToolSupport; see native/persona/LICENSE.persona.
import Foundation

public struct NativeFailure: LocalizedError {
    public let code: String
    public let message: String
    public init(_ code: String, _ message: String) { self.code = code; self.message = message }
    public var errorDescription: String? { message }
}
struct Arguments {
    let values: [String: Any]
    let context: ExecutionContext
    init(_ values: [String: Any], context: ExecutionContext = .denied) { self.values = values; self.context = context }
    func string(_ key: String) throws -> String {
        guard let value = values[key] as? String else { throw NativeFailure("invalid_request", "Missing string: \(key)") }
        return value
    }
    func number(_ key: String) throws -> Double {
        guard let value = values[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite else {
            throw NativeFailure("invalid_request", "Missing finite number: \(key)")
        }
        return value.doubleValue
    }
    func date(_ key: String) throws -> Date { Date(timeIntervalSince1970: try number(key) / 1000) }
    var limit: Int { min(200, max(1, (values["limit"] as? NSNumber)?.intValue ?? 50)) }
    func bool(_ key: String, _ fallback: Bool = false) -> Bool { values[key] as? Bool ?? fallback }
}
func milliseconds(_ date: Date) -> Double { date.timeIntervalSince1970 * 1000 }
func requireUsage(_ key: String) throws {
    guard Bundle.main.object(forInfoDictionaryKey: key) is String else {
        throw NativeFailure("unavailable", "Host target must provide \(key) before requesting permission")
    }
}
func unsupported(_ message: String) -> NativeFailure { NativeFailure("unsupported", message) }
func denied(_ message: String) -> NativeFailure { NativeFailure("permission_denied", message) }
import CoreFoundation
