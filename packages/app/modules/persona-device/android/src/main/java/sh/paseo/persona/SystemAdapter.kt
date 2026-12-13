package sh.paseo.persona

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.session.MediaSessionManager
import android.net.Uri
import android.os.Build
import android.provider.AlarmClock
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

internal class SystemAdapter(private val context: Context, private val execution: ExecutionContext) {
    companion object { val tools = listOf("system.info", "system.open_url", "system.call", "system.compose_message",
        "system.alarm", "system.media", "clipboard.read", "clipboard.write",
        "notifications.list", "notifications.schedule", "notifications.cancel") }
    fun execute(tool: String, a: JSONObject): Map<String, Any?> = when (tool) {
        "system.info" -> mapOf("platform" to "android", "model" to Build.MODEL, "manufacturer" to Build.MANUFACTURER,
            "version" to Build.VERSION.RELEASE, "sdk" to Build.VERSION.SDK_INT, "timezone" to ZoneId.systemDefault().id)
        "clipboard.read" -> {
            val clipboard = context.getSystemService(ClipboardManager::class.java)
            mapOf("text" to clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString())
        }
        "clipboard.write" -> {
            execution.check()
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Paseo", a.text("text")))
            mapOf("characters" to a.text("text").codePointCount(0, a.text("text").length))
        }
        "system.open_url" -> {
            val uri = Uri.parse(a.text("url"))
            if (uri.scheme?.lowercase() !in listOf("http", "https") || uri.host.isNullOrBlank()) invalid("Only HTTP(S) URLs allowed")
            launch(Intent(Intent.ACTION_VIEW, uri)); mapOf("handoff" to "browser", "opened" to true)
        }
        "system.call" -> {
            val number = a.text("number")
            if (!Regex("^\\+?[0-9 ()-]{3,40}$").matches(number)) invalid("Invalid telephone number")
            launch(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)))
            mapOf("handoff" to "dialer", "callPlaced" to false)
        }
        "system.compose_message" -> {
            launch(Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", a.text("to"), null)).putExtra("sms_body", a.text("body")))
            mapOf("handoff" to "message_composer", "sent" to false)
        }
        "system.alarm" -> {
            val at = a.getLong("at")
            if (at <= System.currentTimeMillis() || at - System.currentTimeMillis() > 86_400_000)
                unsupported("Android AlarmClock handoff supports next-day local time, not arbitrary dated alarms")
            val time = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault())
            launch(Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, time.hour)
                .putExtra(AlarmClock.EXTRA_MINUTES, time.minute).putExtra(AlarmClock.EXTRA_MESSAGE, a.text("label"))
                .putExtra(AlarmClock.EXTRA_SKIP_UI, false))
            mapOf("handoff" to "alarm_app", "created" to false)
        }
        "system.media" -> {
            val sessions = context.getSystemService(MediaSessionManager::class.java)
                .getActiveSessions(ComponentName(context, PersonaMediaListener::class.java))
            if (sessions.size != 1) throw NativeFailure("ambiguous", "Enable Paseo notification access and select a single active media session")
            val controls = sessions.single().transportControls
            execution.check()
            when (a.text("action")) {
                "play" -> controls.play(); "pause" -> controls.pause()
                "next" -> controls.skipToNext(); "previous" -> controls.skipToPrevious()
                else -> invalid("Invalid media action")
            }
            mapOf("commandDispatched" to true, "playbackConfirmed" to false)
        }
        "notifications.list" -> {
            val delivered = context.getSystemService(NotificationManager::class.java).activeNotifications.take(a.limit)
                .map { mapOf("id" to (it.tag ?: it.id.toString()), "title" to it.notification.extras.getString("android.title"),
                    "body" to it.notification.extras.getString("android.text"), "at" to it.postTime) }
            val prefs = context.getSharedPreferences("persona.notifications", Context.MODE_PRIVATE)
            mapOf("delivered" to delivered, "pending" to prefs.all.entries.take(a.limit).map {
                mapOf("id" to it.key, "request" to (it.value as? String)) }, "scope" to "this_app_only")
        }
        "notifications.schedule" -> {
            if (Build.VERSION.SDK_INT >= 33) context.permission(Manifest.permission.POST_NOTIFICATIONS)
            val manager = context.getSystemService(NotificationManager::class.java)
            if (!manager.areNotificationsEnabled()) throw NativeFailure("permission_denied", "Notifications disabled")
            execution.check()
            manager.createNotificationChannel(NotificationChannel("paseo-persona", "Paseo", NotificationManager.IMPORTANCE_DEFAULT))
            val at = a.optLong("at", System.currentTimeMillis() + 1000)
            if (at <= System.currentTimeMillis()) invalid("Notification time must be in the future")
            val id = UUID.randomUUID().toString()
            val body = JSONObject().put("title", a.text("title")).put("body", a.text("body")).put("at", at).toString()
            execution.check()
            if (!context.getSharedPreferences("persona.notifications", Context.MODE_PRIVATE).edit().putString(id, body).commit())
                unavailable("Cannot durably store notification")
            context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(id))
            mapOf("id" to id, "at" to at, "timing" to "inexact", "survivesReboot" to false)
        }
        "notifications.cancel" -> {
            val id = a.text("id")
            execution.check()
            context.getSystemService(AlarmManager::class.java).cancel(pending(id))
            context.getSystemService(NotificationManager::class.java).cancel(id, 0)
            if (!context.getSharedPreferences("persona.notifications", Context.MODE_PRIVATE).edit().remove(id).commit())
                unavailable("Cannot persist notification cancellation")
            mapOf("id" to id, "cancelled" to true)
        }
        else -> unsupported("$tool is unavailable on Android")
    }
    private fun launch(intent: Intent) {
        execution.check()
        try { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        catch (_: android.content.ActivityNotFoundException) { unavailable("No app accepts this handoff") }
    }
    private fun pending(id: String): PendingIntent = PendingIntent.getBroadcast(context, 0,
        Intent(context, PersonaNotificationReceiver::class.java).setData(Uri.parse("paseo-persona://notification/$id")),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
}
