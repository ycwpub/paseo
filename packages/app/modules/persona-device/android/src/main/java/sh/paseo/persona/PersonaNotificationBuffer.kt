package sh.paseo.persona

import android.app.Notification
import android.service.notification.StatusBarNotification
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.ArrayDeque

/**
 * Bounded, in-memory retained system-notification feed. Only [PersonaMediaListener] writes here,
 * and only while Android's notification access is connected AND the parent has opted into
 * retention. Entries stay in memory only (never logged or persisted), Paseo's own notifications
 * are skipped, and the buffer is cleared the moment access is lost or retention is disabled.
 */
object PersonaNotificationBuffer {
    private const val MAX_ENTRIES = 200
    private val entries = ArrayDeque<RetainedNotification>(MAX_ENTRIES)
    private val connected = MutableStateFlow(false)
    private val enabled = MutableStateFlow(false)

    /** True while Android has the notification listener bound (notification access granted). */
    val isConnected: StateFlow<Boolean> = connected.asStateFlow()

    /** True while the authenticated session has opted into retaining the system feed. */
    val isEnabled: StateFlow<Boolean> = enabled.asStateFlow()

    @Synchronized
    fun onListenerConnected() {
        connected.value = true
    }

    @Synchronized
    fun onListenerDisconnected() {
        connected.value = false
        entries.clear()
    }

    @Synchronized
    fun setRetentionEnabled(value: Boolean) {
        enabled.value = value
        if (!value) entries.clear()
    }

    @Synchronized
    fun record(sbn: StatusBarNotification, ownPackage: String) {
        if (!connected.value || !enabled.value) return
        val entry = entryOf(sbn, ownPackage) ?: return
        entries.addLast(entry)
        while (entries.size > MAX_ENTRIES) entries.removeFirst()
    }

    /** Newest first, at most [limit] entries; empty unless connected and enabled. */
    @Synchronized
    fun snapshot(limit: Int): List<Map<String, Any?>> =
        entries.reversed().take(limit.coerceIn(1, MAX_ENTRIES)).map {
            mapOf(
                "id" to it.id,
                "package" to it.packageName,
                "title" to it.title,
                "text" to it.text,
                "subText" to it.subText,
                "postedAtMs" to it.postedAtMs,
            )
        }

    private fun entryOf(sbn: StatusBarNotification, ownPackage: String): RetainedNotification? {
        if (sbn.packageName == ownPackage) return null
        val extras = sbn.notification?.extras ?: return null
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString().orEmpty()
        val text = bigText.ifBlank { extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty() }
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString().orEmpty()
        if (title.isBlank() && text.isBlank()) return null
        val postedAt = sbn.postTime.takeIf { it > 0L } ?: System.currentTimeMillis()
        return RetainedNotification(
            id = "${sbn.key.orEmpty()}:$postedAt",
            packageName = sbn.packageName.orEmpty(),
            title = title,
            text = text,
            subText = subText,
            postedAtMs = postedAt,
        )
    }
}

private data class RetainedNotification(
    val id: String,
    val packageName: String,
    val title: String,
    val text: String,
    val subText: String,
    val postedAtMs: Long,
)
