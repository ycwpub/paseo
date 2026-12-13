#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import Foundation

public struct PaseoActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public let title: String; public let detail: String; public let paused: Bool
        public init(title: String, detail: String, paused: Bool = false) { self.title = title; self.detail = detail; self.paused = paused }
    }
    public let key: SessionKey
    public init(key: SessionKey) { self.key = key }
}
@MainActor public final class PaseoLiveActivity {
    private var activity: Activity<PaseoActivityAttributes>?
    public init() {}
    public func start(key: SessionKey, snapshot: SurfaceSnapshot) throws {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { throw SurfaceFailure("permission_denied", "Live Activities disabled") }
        guard activity == nil else { throw SurfaceFailure("unavailable", "Activity already started") }
        activity = try Activity.request(attributes: PaseoActivityAttributes(key: key), content: content(snapshot), pushType: nil)
    }
    public func update(_ snapshot: SurfaceSnapshot, paused: Bool = false) async throws {
        guard let activity else { throw SurfaceFailure("unavailable", "No Live Activity") }
        await activity.update(content(snapshot, paused: paused))
    }
    public func end() async { await activity?.end(nil, dismissalPolicy: .immediate); activity = nil }
    private func content(_ snapshot: SurfaceSnapshot, paused: Bool = false) -> ActivityContent<PaseoActivityAttributes.ContentState> {
        ActivityContent(state: .init(title: snapshot.title, detail: snapshot.detail, paused: paused), staleDate: snapshot.updatedAt.addingTimeInterval(300))
    }
}
#endif
