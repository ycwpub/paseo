package sh.paseo.persona

import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import org.json.JSONObject

internal fun invalid(message: String): Nothing = throw NativeFailure("invalid_request", message)
internal fun unavailable(message: String): Nothing = throw NativeFailure("unavailable", message)
internal fun unsupported(message: String): Nothing = throw NativeFailure("unsupported", message)
internal fun Context.permission(name: String) {
    if (checkSelfPermission(name) != PackageManager.PERMISSION_GRANTED)
        throw NativeFailure("permission_denied", "Grant $name in the Paseo parent app")
}
internal fun JSONObject.text(key: String): String =
    if (has(key) && get(key) is String) getString(key) else invalid("Missing string: $key")
internal fun JSONObject.id(key: String = "id"): Long =
    text(key).toLongOrNull()?.takeIf { it >= 0 } ?: invalid("Invalid numeric identifier")
internal val JSONObject.limit: Int get() = optInt("limit", 50).coerceIn(1, 200)
internal fun Cursor.string(key: String): String? {
    val index = getColumnIndexOrThrow(key)
    return if (isNull(index)) null else getString(index)
}
internal fun Cursor.number(key: String): Long = getLong(getColumnIndexOrThrow(key))
internal fun success(output: Map<String, Any?>): Map<String, Any?> = mapOf("status" to "succeeded", "output" to output)
internal fun failure(error: NativeFailure): Map<String, Any?> = mapOf(
    "status" to "failed", "error" to mapOf("code" to error.code, "message" to error.message.take(2000)))
