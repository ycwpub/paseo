package sh.paseo.persona

import android.app.Notification
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/**
 * Real notification-listener service. Besides serving the media-session binding
 * (`system.media`), it feeds the retained system-notification buffer; it records nothing unless
 * notification access is connected and retention is opted in, and clears the buffer on disconnect.
 */
class PersonaMediaListener : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        PersonaNotificationBuffer.onListenerConnected()
        // Seed with notifications that were posted while the listener was unbound (e.g. right after access was granted).
        runCatching { activeNotifications?.forEach { PersonaNotificationBuffer.record(it, packageName) } }
    }
    override fun onListenerDisconnected() {
        PersonaNotificationBuffer.onListenerDisconnected()
        super.onListenerDisconnected()
    }
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn != null) PersonaNotificationBuffer.record(sbn, packageName)
    }
}
class PersonaNotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.lastPathSegment ?: return
        val prefs = context.getSharedPreferences("persona.notifications", Context.MODE_PRIVATE)
        val raw = prefs.getString(id, null) ?: return
        try {
            val data = JSONObject(raw)
            val manager = context.getSystemService(NotificationManager::class.java)
            if (!manager.areNotificationsEnabled()) return
            val notification = Notification.Builder(context, "paseo-persona")
                .setSmallIcon(context.applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.ic_dialog_info)
                .setContentTitle(data.getString("title")).setContentText(data.getString("body"))
                .setAutoCancel(true).build()
            manager.notify(id, 0, notification)
            prefs.edit().remove(id).commit()
        } catch (error: Exception) {
            android.util.Log.e("PaseoPersona", "Scheduled notification delivery failed", error)
        }
    }
}
