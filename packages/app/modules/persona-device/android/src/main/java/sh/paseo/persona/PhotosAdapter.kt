package sh.paseo.persona

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.provider.MediaStore
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.sqrt

internal class PhotosAdapter(private val context: Context) {
    companion object { val tools = listOf("photos.list", "photos.read") }
    fun execute(tool: String, a: JSONObject): Map<String, Any?> {
        if (Build.VERSION.SDK_INT >= 33) {
            val full = context.checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
            val partial = Build.VERSION.SDK_INT >= 34 && context.checkSelfPermission(
                Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
            if (!full && !partial) throw NativeFailure("permission_denied", "Grant photo access or select photos in Paseo")
        } else context.permission(Manifest.permission.READ_EXTERNAL_STORAGE)
        val resolver = context.contentResolver
        val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        if (tool == "photos.list") {
            var selection: String? = null; var selectionArgs: Array<String>? = null
            if (a.has("after")) {
                val id = a.text("after").toLongOrNull() ?: invalid("Invalid photo cursor")
                resolver.query(ContentUris.withAppendedId(collection, id), arrayOf(MediaStore.Images.Media.DATE_ADDED),
                    null, null, null)?.use {
                    if (!it.moveToFirst()) invalid("Photo cursor no longer visible")
                    val date = it.number(MediaStore.Images.Media.DATE_ADDED).toString()
                    selection = "(" + MediaStore.Images.Media.DATE_ADDED + "<? OR (" +
                        MediaStore.Images.Media.DATE_ADDED + "=? AND " + MediaStore.Images.Media._ID + "<?))"
                    selectionArgs = arrayOf(date, date, id.toString())
                } ?: unavailable("Photo provider unavailable")
            }
            val rows = mutableListOf<Map<String, Any?>>()
            resolver.query(collection, arrayOf(MediaStore.Images.Media._ID, MediaStore.Images.Media.WIDTH,
                MediaStore.Images.Media.HEIGHT, MediaStore.Images.Media.DATE_ADDED), selection, selectionArgs,
                MediaStore.Images.Media.DATE_ADDED + " DESC," + MediaStore.Images.Media._ID + " DESC")?.use {
                while (it.moveToNext() && rows.size < a.limit) rows.add(mapOf("id" to it.number(MediaStore.Images.Media._ID).toString(),
                    "width" to it.number(MediaStore.Images.Media.WIDTH), "height" to it.number(MediaStore.Images.Media.HEIGHT),
                    "createdAt" to it.number(MediaStore.Images.Media.DATE_ADDED) * 1000))
            } ?: unavailable("Photo provider unavailable")
            return mapOf("photos" to rows, "after" to rows.lastOrNull()?.get("id"))
        }
        val uri = ContentUris.withAppendedId(collection, a.id())
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) } ?: unavailable("Photo not accessible")
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) invalid("Unsupported photo encoding")
        val max = a.optInt("maxPixels", 1_000_000).coerceIn(1, 16_000_000)
        val options = BitmapFactory.Options()
        while (bounds.outWidth.toLong() * bounds.outHeight / (options.inSampleSize.coerceAtLeast(1).toLong() *
            options.inSampleSize.coerceAtLeast(1)) > max * 2L) options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
        val decoded = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: unavailable("Photo decode failed")
        val factor = sqrt(max.toDouble() / (decoded.width.toDouble() * decoded.height)).coerceAtMost(1.0)
        val scaled = Bitmap.createScaledBitmap(decoded, (decoded.width * factor).toInt().coerceAtLeast(1),
            (decoded.height * factor).toInt().coerceAtLeast(1), true)
        try {
            val bytes = ByteArrayOutputStream()
            if (!scaled.compress(Bitmap.CompressFormat.JPEG, 80, bytes)) unavailable("Photo encoder rejected image")
            return mapOf("id" to a.text("id"), "mimeType" to "image/jpeg", "width" to scaled.width, "height" to scaled.height,
                "base64" to Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
        } finally { if (scaled !== decoded) scaled.recycle(); decoded.recycle() }
    }
}
