// Adapted from Persona CalendarTool/RemindersTool (MIT). Wire timestamps are milliseconds.
import EventKit
import Foundation

@MainActor final class EventKitAdapter {
    static let tools = ["calendar.list", "calendar.create", "calendar.update", "calendar.delete", "reminders.list", "reminders.create", "reminders.update", "reminders.complete", "reminders.delete"]
    private let store = EKEventStore()
    private func authorize(_ type: EKEntityType) async throws {
        if EKEventStore.authorizationStatus(for: type) == .notDetermined {
            try requireUsage(type == .event ? "NSCalendarsFullAccessUsageDescription" : "NSRemindersFullAccessUsageDescription")
            let granted = type == .event ? try await store.requestFullAccessToEvents() : try await store.requestFullAccessToReminders()
            guard granted else { throw denied("EventKit access denied") }
        }
        guard EKEventStore.authorizationStatus(for: type) == .fullAccess else { throw denied("Full EventKit access required") }
    }
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        try await authorize(tool.hasPrefix("calendar.") ? .event : .reminder)
        return try await (tool.hasPrefix("calendar.") ? calendar(tool, a) : reminder(tool, a))
    }
    private func calendar(_ tool: String, _ a: Arguments) async throws -> Any {
        if tool == "calendar.list" {
            let start = try a.date("start"), end = try a.date("end")
            guard end > start else { throw NativeFailure("invalid_request", "Invalid calendar range") }
            let query = (a.values["query"] as? String)?.lowercased()
            let events = store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil)).filter {
                guard let query else { return true }
                return ($0.title ?? "").lowercased().contains(query) || ($0.location ?? "").lowercased().contains(query) || ($0.notes ?? "").lowercased().contains(query)
            }.sorted { $0.startDate < $1.startDate }
            return ["events": events.prefix(a.limit).map(eventJSON)]
        }
        let e: EKEvent
        if tool == "calendar.create" { e = EKEvent(eventStore: store) }
        else {
            guard let found = store.event(withIdentifier: try a.string("id")) else { throw NativeFailure("unavailable", "Event no longer exists") }
            if let occurrence = a.values["occurrenceStart"] as? NSNumber {
                let date = Date(timeIntervalSince1970: occurrence.doubleValue / 1000)
                let items = store.events(matching: store.predicateForEvents(withStart: date.addingTimeInterval(-1), end: date.addingTimeInterval(1), calendars: [found.calendar]))
                guard let exact = items.first(where: { $0.calendarItemIdentifier == found.calendarItemIdentifier && abs($0.startDate.timeIntervalSince(date)) < 0.001 }) else { throw NativeFailure("unavailable", "Event occurrence no longer exists") }
                e = exact
            } else if found.hasRecurrenceRules { throw NativeFailure("invalid_request", "Recurring events require occurrenceStart") }
            else { e = found }
        }
        let span: EKSpan = (a.values["span"] as? String) == "future" ? .futureEvents : .thisEvent
        if tool == "calendar.delete" { try a.context.check(); try store.remove(e, span: span, commit: true); return ["deleted": true] }
        if let id = a.values["calendarId"] as? String { guard let c = store.calendar(withIdentifier: id), c.allowsContentModifications else { throw denied("Calendar is unavailable or read-only") }; e.calendar = c }
        else if e.calendar == nil { e.calendar = store.defaultCalendarForNewEvents }
        guard let calendar = e.calendar, calendar.allowsContentModifications else { throw NativeFailure("unavailable", "No writable calendar") }
        if let v = a.values["title"] as? String { e.title = v }
        if a.values["start"] != nil {
            let start = try a.date("start")
            if a.values["end"] == nil, let previousStart = e.startDate, let previousEnd = e.endDate {
                e.endDate = start.addingTimeInterval(previousEnd.timeIntervalSince(previousStart))
            }
            e.startDate = start
        }
        if a.values["end"] != nil { e.endDate = try a.date("end") }
        guard let start = e.startDate, let end = e.endDate, end > start else { throw NativeFailure("invalid_request", "Invalid event range") }
        if let v = a.values["location"] as? String { e.location = v }
        if let v = a.values["notes"] as? String { e.notes = v }
        if a.values["allDay"] != nil { e.isAllDay = a.bool("allDay") }
        try a.context.check()
        try store.save(e, span: span, commit: true)
        return eventJSON(e)
    }
    private func eventJSON(_ e: EKEvent) -> [String: Any] {
        ["id": e.eventIdentifier ?? e.calendarItemIdentifier, "title": e.title ?? "", "start": milliseconds(e.startDate), "end": milliseconds(e.endDate), "allDay": e.isAllDay, "calendarId": e.calendar.calendarIdentifier, "calendar": e.calendar.title, "location": e.location ?? "", "notes": e.notes ?? "", "recurring": e.hasRecurrenceRules]
    }
    private func reminder(_ tool: String, _ a: Arguments) async throws -> Any {
        if tool == "reminders.list" {
            let calendars: [EKCalendar]?
            if let id = a.values["listId"] as? String { guard let c = store.calendar(withIdentifier: id) else { throw NativeFailure("unavailable", "Reminder list not found") }; calendars = [c] } else { calendars = nil }
            let predicate = store.predicateForReminders(in: calendars)
            let reminders: [EKReminder] = await withCheckedContinuation { cont in store.fetchReminders(matching: predicate) { cont.resume(returning: $0 ?? []) } }
            return ["reminders": reminders.filter { a.bool("includeCompleted") || !$0.isCompleted }.prefix(a.limit).map(reminderJSON)]
        }
        let r: EKReminder
        if tool == "reminders.create" { r = EKReminder(eventStore: store); r.calendar = store.defaultCalendarForNewReminders() }
        else { guard let item = store.calendarItem(withIdentifier: try a.string("id")) as? EKReminder else { throw NativeFailure("unavailable", "Reminder no longer exists") }; r = item }
        if let id = a.values["listId"] as? String { guard let c = store.calendar(withIdentifier: id), c.allowedEntityTypes.contains(.reminder), c.allowsContentModifications else { throw denied("Reminder list unavailable") }; r.calendar = c }
        guard r.calendar?.allowsContentModifications == true else { throw denied("Reminder list is read-only or missing") }
        if tool == "reminders.delete" { try a.context.check(); try store.remove(r, commit: true); return ["deleted": true] }
        if let v = a.values["title"] as? String { r.title = v }
        if a.values["notes"] is NSNull { r.notes = nil } else if let v = a.values["notes"] as? String { r.notes = v }
        if a.values["due"] is NSNull { r.dueDateComponents = nil } else if a.values["due"] != nil { r.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second, .timeZone], from: try a.date("due")) }
        if let v = a.values["priority"] as? NSNumber { r.priority = v.intValue }
        if tool == "reminders.complete" { r.isCompleted = a.bool("completed") }
        if a.values["location"] is NSNull { r.alarms = r.alarms?.filter { $0.structuredLocation == nil } }
        else if let v = a.values["location"] as? [String: Any] {
            let location = Arguments(v)
            let alarm = EKAlarm()
            let place = EKStructuredLocation(title: r.title)
            place.geoLocation = CLLocation(latitude: try location.number("latitude"), longitude: try location.number("longitude"))
            place.radius = (v["radiusMeters"] as? NSNumber)?.doubleValue ?? 100
            alarm.structuredLocation = place
            alarm.proximity = (v["trigger"] as? String) == "leave" ? .leave : .enter
            r.alarms = (r.alarms ?? []).filter { $0.structuredLocation == nil } + [alarm]
        }
        try a.context.check()
        try store.save(r, commit: true)
        return reminderJSON(r)
    }
    private func reminderJSON(_ r: EKReminder) -> [String: Any] {
        var result: [String: Any] = ["id": r.calendarItemIdentifier, "title": r.title ?? "", "listId": r.calendar.calendarIdentifier, "completed": r.isCompleted, "priority": r.priority, "notes": r.notes ?? ""]
        result["due"] = r.dueDateComponents.flatMap { Calendar.current.date(from: $0) }.map(milliseconds) as Any? ?? NSNull()
        if let alarm = r.alarms?.first(where: { $0.structuredLocation != nil && $0.proximity != .none }),
           let place = alarm.structuredLocation, let fix = place.geoLocation {
            result["location"] = [
                "title": place.title ?? "",
                "latitude": fix.coordinate.latitude,
                "longitude": fix.coordinate.longitude,
                "radiusMeters": place.radius > 0 ? place.radius : 100,
                "trigger": alarm.proximity == .enter ? "arrive" : "leave",
            ]
        }
        return result
    }
}
import CoreLocation
