import UserNotifications
import Foundation

@MainActor final class NotificationsAdapter {
    static let tools = ["notifications.list", "notifications.schedule", "notifications.cancel"]
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        guard Bundle.main.bundleIdentifier != nil else { throw NativeFailure("unavailable", "Notifications require an application bundle") }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            guard try await center.requestAuthorization(options: [.alert, .sound, .badge]) else { throw denied("Notification access denied") }
        } else if settings.authorizationStatus == .denied { throw denied("Notification access denied") }
        if tool == "notifications.list" {
            let pending = await center.pendingNotificationRequests()
            let delivered = await center.deliveredNotifications()
            return ["pending": pending.prefix(a.limit).map { ["id": $0.identifier, "title": $0.content.title, "body": $0.content.body] },
                    "delivered": delivered.prefix(a.limit).map { ["id": $0.request.identifier, "title": $0.request.content.title, "body": $0.request.content.body] }]
        }
        if tool == "notifications.cancel" {
            let id = try a.string("id")
            try a.context.check()
            center.removePendingNotificationRequests(withIdentifiers: [id]); center.removeDeliveredNotifications(withIdentifiers: [id])
            return ["id": id, "cancellationRequested": true]
        }
        let content = UNMutableNotificationContent(); content.title = try a.string("title"); content.body = try a.string("body"); content.sound = .default
        let interval = a.values["at"] == nil ? 1 : try a.date("at").timeIntervalSinceNow
        guard interval > 0 else { throw NativeFailure("invalid_request", "Notification time must be in the future") }
        let id = UUID().uuidString
        try a.context.check()
        try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)))
        return ["id": id, "scheduled": true, "deliveryGuaranteed": false]
    }
}
