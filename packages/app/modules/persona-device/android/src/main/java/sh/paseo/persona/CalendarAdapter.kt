package sh.paseo.persona

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.provider.CalendarContract as C
import org.json.JSONObject
import java.time.ZoneId

internal class CalendarAdapter(private val context: Context, private val execution: ExecutionContext) {
    companion object { val tools = listOf("calendar.list", "calendar.create", "calendar.update", "calendar.delete") }
    private val resolver = context.contentResolver
    fun execute(tool: String, a: JSONObject): Map<String, Any?> {
        context.permission(Manifest.permission.READ_CALENDAR)
        if (tool == "calendar.list") {
            val start = a.getLong("start"); val end = a.getLong("end")
            if (end <= start) invalid("Invalid calendar range")
            val builder = C.Instances.CONTENT_URI.buildUpon()
            ContentUris.appendId(builder, start); ContentUris.appendId(builder, end)
            val rows = mutableListOf<Map<String, Any?>>()
            resolver.query(builder.build(), arrayOf(C.Instances.EVENT_ID, C.Instances.TITLE, C.Instances.BEGIN,
                C.Instances.END, C.Instances.ALL_DAY, C.Instances.CALENDAR_ID, C.Instances.EVENT_LOCATION),
                null, null, C.Instances.BEGIN + " ASC")?.use {
                while (it.moveToNext() && rows.size < a.limit) {
                    val title = it.string(C.Instances.TITLE) ?: ""
                    if (a.has("query") && !title.contains(a.text("query"), ignoreCase = true)) continue
                    rows.add(mapOf("id" to it.number(C.Instances.EVENT_ID).toString(), "title" to title,
                        "start" to it.number(C.Instances.BEGIN), "end" to it.number(C.Instances.END),
                        "occurrenceStart" to it.number(C.Instances.BEGIN), "allDay" to (it.number(C.Instances.ALL_DAY) == 1L),
                        "calendarId" to it.number(C.Instances.CALENDAR_ID).toString(), "location" to it.string(C.Instances.EVENT_LOCATION)))
                }
            } ?: unavailable("Calendar provider unavailable")
            return mapOf("events" to rows)
        }
        context.permission(Manifest.permission.WRITE_CALENDAR)
        val create = tool == "calendar.create"
        val uri = if (create) C.Events.CONTENT_URI else ContentUris.withAppendedId(C.Events.CONTENT_URI, a.id())
        var calendar = if (a.has("calendarId")) a.id("calendarId") else -1L
        var start = if (a.has("start")) a.getLong("start") else 0L
        var end = if (a.has("end")) a.getLong("end") else 0L
        var allDay = a.optBoolean("allDay", false)
        if (!create) {
            resolver.query(uri, arrayOf(C.Events.CALENDAR_ID, C.Events.DTSTART, C.Events.DTEND,
                C.Events.RRULE, C.Events.RDATE, C.Events.ORIGINAL_ID, C.Events.ALL_DAY), null, null, null)?.use {
                if (!it.moveToFirst()) unavailable("Event no longer exists")
                if (!it.string(C.Events.RRULE).isNullOrEmpty() || !it.string(C.Events.RDATE).isNullOrEmpty() ||
                    it.string(C.Events.ORIGINAL_ID) != null)
                    unsupported("Recurring Android event edits require an exception/split planner; no series was modified")
                if (calendar < 0) calendar = it.number(C.Events.CALENDAR_ID)
                if (!a.has("start")) start = it.number(C.Events.DTSTART)
                if (!a.has("end")) end = it.number(C.Events.DTEND)
                if (!a.has("allDay")) allDay = it.number(C.Events.ALL_DAY) == 1L
            } ?: unavailable("Calendar provider unavailable")
        }
        if (calendar < 0) {
            val candidates = mutableListOf<Long>()
            resolver.query(C.Calendars.CONTENT_URI, arrayOf(C.Calendars._ID),
                C.Calendars.CALENDAR_ACCESS_LEVEL + ">=?", arrayOf(C.Calendars.CAL_ACCESS_CONTRIBUTOR.toString()), null)?.use {
                while (it.moveToNext()) candidates.add(it.number(C.Calendars._ID))
            }
            if (candidates.size != 1) throw NativeFailure("ambiguous", "Specify calendarId when multiple writable calendars exist")
            calendar = candidates.single()
        }
        resolver.query(ContentUris.withAppendedId(C.Calendars.CONTENT_URI, calendar),
            arrayOf(C.Calendars.CALENDAR_ACCESS_LEVEL), null, null, null)?.use {
            if (!it.moveToFirst() || it.number(C.Calendars.CALENDAR_ACCESS_LEVEL) < C.Calendars.CAL_ACCESS_CONTRIBUTOR)
                throw NativeFailure("permission_denied", "Calendar is read-only")
        } ?: unavailable("Calendar absent")
        if (tool == "calendar.delete") {
            execution.check()
            if (resolver.delete(uri, null, null) != 1) unavailable("Event was not deleted")
            return mapOf("id" to a.text("id"), "deleted" to true)
        }
        if (end <= start) invalid("Invalid event range")
        val values = ContentValues().apply {
            put(C.Events.CALENDAR_ID, calendar); put(C.Events.DTSTART, start); put(C.Events.DTEND, end)
            if (create) put(C.Events.EVENT_TIMEZONE, ZoneId.systemDefault().id)
            for ((key, column) in listOf("title" to C.Events.TITLE, "notes" to C.Events.DESCRIPTION, "location" to C.Events.EVENT_LOCATION))
                if (a.has(key)) put(column, a.text(key))
            if (a.has("allDay")) put(C.Events.ALL_DAY, if (a.getBoolean("allDay")) 1 else 0)
        }
        // All-day CalendarProvider timestamps are UTC midnight, not local clock midnight.
        if (allDay) {
            if (start % 86_400_000L != 0L || end % 86_400_000L != 0L) invalid("All-day events require UTC-midnight boundaries")
            values.put(C.Events.EVENT_TIMEZONE, "UTC")
        }
        execution.check()
        val id = if (create) resolver.insert(uri, values)?.let(ContentUris::parseId)?.toString()
            ?: unavailable("Calendar insert rejected") else {
            if (resolver.update(uri, values, null, null) != 1) unavailable("Event was not updated")
            a.text("id")
        }
        return mapOf("id" to id)
    }
}
