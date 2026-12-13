// Public AlarmKit operations, adapted from Persona AlarmsTool; see LICENSE.persona.
import Foundation
#if os(iOS) && canImport(AlarmKit) && canImport(SwiftUI)
import AlarmKit
import SwiftUI
import UIKit
#endif

struct AlarmRequest {
    static let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    let date: Date?
    let hour: Int?
    let minute: Int?
    let weekdays: [String]
    let label: String
    static func parse(_ args: [String: Any], now: Date = Date()) throws -> AlarmRequest {
        let a = ExtensionArguments(args); try a.keys(["time", "repeat", "label"])
        let raw = try a.text("time", max: 100)
        let label = try a.optionalText("label", max: 200) ?? "Paseo Alarm"
        let days: [String]
        if args["repeat"] != nil {
            guard let list = args["repeat"] as? [String], list.count <= 7, list.allSatisfy(Self.days.contains) else {
                throw NativeFailure("invalid_request", "repeat must contain mon through sun")
            }
            days = Self.days.filter(list.contains)
        } else { days = [] }
        if raw.range(of: "^[0-9]{2}:[0-9]{2}$", options: .regularExpression) != nil {
            let parts = raw.split(separator: ":"); let hour = Int(parts[0])!, minute = Int(parts[1])!
            guard hour <= 23, minute <= 59 else { throw NativeFailure("invalid_request", "Alarm time must be 00:00 through 23:59") }
            return AlarmRequest(date: nil, hour: hour, minute: minute, weekdays: days, label: label)
        }
        guard days.isEmpty, raw.range(of: "(Z|[+-][0-9]{2}:[0-9]{2})$", options: .regularExpression) != nil else {
            throw NativeFailure("invalid_request", "Fixed alarm needs ISO 8601 timezone and cannot repeat")
        }
        let parser = ISO8601DateFormatter()
        var date = parser.date(from: raw)
        if date == nil { parser.formatOptions.insert(.withFractionalSeconds); date = parser.date(from: raw) }
        guard let date, date > now else { throw NativeFailure("invalid_request", "Fixed alarm must be in the future") }
        return AlarmRequest(date: date, hour: nil, minute: nil, weekdays: [], label: label)
    }
    static func timerSeconds(_ args: [String: Any]) throws -> Int {
        try ExtensionArguments(args).integer("seconds", default: nil, range: 1...86_400)
    }
}

@MainActor public final class AlarmAdapter {
    public static var tools: [String] {
        #if os(iOS) && canImport(AlarmKit) && canImport(SwiftUI)
        if #available(iOS 26.0, *) {
            return ["alarms.list", "alarms.create", "alarms.timer", "alarms.cancel", "alarms.pause", "alarms.resume"]
        }
        #endif
        return []
    }
    private let defaults: UserDefaults
    private let labelsKey = "paseo.persona.alarms.labels.v1"
    public init(defaults: UserDefaults) { self.defaults = defaults }
    public func execute(_ tool: String, args: [String: Any], context: ExecutionContext, onEffect: (() -> Void)? = nil) async throws -> [String: Any] {
        try context.check()
        #if os(iOS) && canImport(AlarmKit) && canImport(SwiftUI)
        if #available(iOS 26.0, *) { return try await executeAvailable(tool, args, context, onEffect) }
        #endif
        throw unsupported("Public AlarmKit requires an iOS 26+ host and AlarmKit SDK; Clock app alarms are inaccessible")
    }
    #if os(iOS) && canImport(AlarmKit) && canImport(SwiftUI)
    @available(iOS 26.0, *) private func executeAvailable(_ tool: String, _ args: [String: Any], _ context: ExecutionContext, _ onEffect: (() -> Void)?) async throws -> [String: Any] {
        guard Self.tools.contains(tool) else { throw unsupported("Unknown AlarmKit operation") }
        let a = ExtensionArguments(args)
        let request = tool == "alarms.create" ? try AlarmRequest.parse(args) : nil
        let seconds: Int?
        if tool == "alarms.timer" {
            try a.keys(["seconds", "label"]); seconds = try AlarmRequest.timerSeconds(args)
        } else { seconds = nil }
        if tool == "alarms.list" { try a.keys([]) }
        if ["alarms.cancel", "alarms.pause", "alarms.resume"].contains(tool) {
            try a.keys(["id"])
            guard UUID(uuidString: try a.text("id", max: 36)) != nil else { throw NativeFailure("invalid_request", "Alarm id must be a UUID") }
        }
        let label = try a.optionalText("label", max: 200) ?? request?.label ?? "Paseo Timer"
        try requireUsage("NSAlarmKitUsageDescription")
        let manager = AlarmManager.shared
        if manager.authorizationState == .notDetermined {
            guard UIApplication.shared.applicationState == .active else { throw NativeFailure("unavailable", "AlarmKit authorization requires foreground") }
            _ = try await manager.requestAuthorization()
        }
        try context.check()
        guard manager.authorizationState == .authorized else { throw denied("AlarmKit permission denied") }
        if tool == "alarms.list" {
            return ["alarms": try manager.alarms.map(row), "source": "AlarmKit", "scope": "this_app_only", "clockAppAlarmsVisible": false]
        }
        if let request {
            let schedule: Alarm.Schedule
            if let date = request.date {
                guard date > Date() else { throw NativeFailure("invalid_request", "Alarm time elapsed during authorization") }
                schedule = .fixed(date)
            } else {
                let weekdays = request.weekdays.compactMap(weekday)
                schedule = .relative(.init(time: .init(hour: request.hour!, minute: request.minute!), repeats: weekdays.isEmpty ? .never : .weekly(weekdays)))
            }
            let id = UUID()
            let configuration = AlarmManager.AlarmConfiguration<PaseoAlarmMetadata>.alarm(schedule: schedule, attributes: attributes(label: request.label, timer: false))
            try context.check()
            onEffect?()
            let alarm = try await manager.schedule(id: id, configuration: configuration)
            remember(id, label: request.label)
            return row(alarm)
        }
        if let seconds {
            let id = UUID()
            let configuration = AlarmManager.AlarmConfiguration<PaseoAlarmMetadata>.timer(duration: TimeInterval(seconds), attributes: attributes(label: label, timer: true))
            try context.check()
            onEffect?()
            let alarm = try await manager.schedule(id: id, configuration: configuration)
            remember(id, label: label)
            return row(alarm)
        }
        let id = UUID(uuidString: try a.text("id", max: 36))!
        guard try manager.alarms.contains(where: { $0.id == id }) else { throw NativeFailure("invalid_request", "No app-owned alarm has this id") }
        try context.check()
        onEffect?()
        switch tool {
        case "alarms.cancel": try manager.cancel(id: id); remember(id, label: nil)
        case "alarms.pause": try manager.pause(id: id)
        case "alarms.resume": try manager.resume(id: id)
        default: throw unsupported("Unknown AlarmKit operation")
        }
        return ["id": id.uuidString, "operation": tool, "commandSubmitted": true, "source": "AlarmKit",
                "observedAlarm": try manager.alarms.first(where: { $0.id == id }).map(row) as Any? ?? NSNull()]
    }
    @available(iOS 26.0, *) private func row(_ alarm: Alarm) -> [String: Any] {
        var schedule: [String: Any] = [:]
        if case .fixed(let date)? = alarm.schedule { schedule = ["at": milliseconds(date)] }
        if case .relative(let relative)? = alarm.schedule {
            schedule = ["time": String(format: "%02d:%02d", relative.time.hour, relative.time.minute)]
            if case .weekly(let days) = relative.repeats { schedule["repeat"] = days.map { String(describing: $0).prefix(3).lowercased() } }
        }
        let state: String
        switch alarm.state {
        case .scheduled: state = "scheduled"
        case .countdown: state = "countdown"
        case .paused: state = "paused"
        case .alerting: state = "alerting"
        @unknown default: state = "unknown"
        }
        let labels = defaults.dictionary(forKey: labelsKey) as? [String: String] ?? [:]
        return ["id": alarm.id.uuidString, "state": state, "schedule": schedule, "label": labels[alarm.id.uuidString] as Any? ?? NSNull(),
                "labelSource": "local_app_metadata", "timerSeconds": alarm.countdownDuration?.preAlert as Any? ?? NSNull(), "source": "AlarmKit"]
    }
    private func remember(_ id: UUID, label: String?) {
        var labels = defaults.dictionary(forKey: labelsKey) as? [String: String] ?? [:]
        labels[id.uuidString] = label; defaults.set(labels, forKey: labelsKey)
    }
    @available(iOS 26.0, *) private func attributes(label: String, timer: Bool) -> AlarmAttributes<PaseoAlarmMetadata> {
        let title = LocalizedStringResource(stringLiteral: label)
        func button(_ text: String, _ symbol: String) -> AlarmButton {
            .init(text: LocalizedStringResource(stringLiteral: text), textColor: .blue, systemImageName: symbol)
        }
        let alert = AlarmPresentation.Alert(title: title, stopButton: button("Stop", "stop.fill"))
        let presentation = timer
            ? AlarmPresentation(alert: alert, countdown: .init(title: title, pauseButton: button("Pause", "pause.fill")), paused: .init(title: title, resumeButton: button("Resume", "play.fill")))
            : AlarmPresentation(alert: alert)
        return AlarmAttributes(presentation: presentation, metadata: PaseoAlarmMetadata(label: label), tintColor: .blue)
    }
    @available(iOS 26.0, *) private func weekday(_ raw: String) -> Locale.Weekday? {
        switch raw {
        case "mon": return .monday
        case "tue": return .tuesday
        case "wed": return .wednesday
        case "thu": return .thursday
        case "fri": return .friday
        case "sat": return .saturday
        case "sun": return .sunday
        default: return nil
        }
    }
    #endif
}
#if os(iOS) && canImport(AlarmKit) && canImport(SwiftUI)
@available(iOS 26.0, *) private struct PaseoAlarmMetadata: AlarmMetadata { let label: String }
#endif
