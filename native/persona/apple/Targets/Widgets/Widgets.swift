import SwiftUI
import WidgetKit
import AppIntents
import PersonaSurfaces

struct Entry: TimelineEntry { let date: Date; let title: String; let detail: String }
struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, title: "Paseo", detail: "Open connected session") }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(load()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) { completion(Timeline(entries: [load()], policy: .after(.now.addingTimeInterval(300)))) }
    private func load() -> Entry {
        do { if let data = try SurfaceSnapshotStore(appGroup: "group.sh.paseo.persona").load() { return Entry(date: data.updatedAt, title: data.title, detail: data.updatedAt.timeIntervalSinceNow < -300 ? "Snapshot stale; open Paseo" : data.detail) } }
        catch { return Entry(date: .now, title: "Paseo unavailable", detail: error.localizedDescription) }
        return Entry(date: .now, title: "Paseo", detail: "No connected session snapshot")
    }
}
struct PaseoWidget: Widget {
    let kind = "sh.paseo.persona.session"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            VStack(alignment: .leading) { Text(entry.title); Text(entry.detail) }.containerBackground(.background, for: .widget).widgetURL(URL(string: "paseo-persona://assistant"))
        }.configurationDisplayName("Paseo Session").description("Latest connected session projection")
    }
}
#if os(iOS)
struct PaseoActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PaseoActivityAttributes.self) { context in
            VStack {
                Text(context.state.title); Text(context.state.detail)
                HStack {
                    if !context.state.paused { Button("Pause", intent: PausePaseoRecordingIntent(key: context.attributes.key)) }
                    Button("Stop", intent: StopPaseoRecordingIntent(key: context.attributes.key))
                }
            }.activityBackgroundTint(.black).activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.center) { Text(context.state.detail) }
                DynamicIslandExpandedRegion(.bottom) {
                    Button("Stop", intent: StopPaseoRecordingIntent(key: context.attributes.key))
                }
            }
                compactLeading: { Image(systemName: "bubble.left") } compactTrailing: { Text("Paseo") } minimal: { Image(systemName: "bubble.left") }
        }
    }
}
@available(iOSApplicationExtension 18.0, *)
struct PaseoControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "sh.paseo.persona.assistant.control") {
            ControlWidgetButton(action: RecordPaseoIntent()) { Label("Record with Paseo", systemImage: "mic") }
        }.displayName("Paseo Assistant")
    }
}
#endif
@main struct PaseoWidgets: WidgetBundle {
    var body: some Widget {
        PaseoWidget()
        #if os(iOS)
        PaseoActivityWidget()
        if #available(iOSApplicationExtension 18.0, *) { PaseoControl() }
        #endif
    }
}
