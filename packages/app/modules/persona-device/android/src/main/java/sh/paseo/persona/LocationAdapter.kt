package sh.paseo.persona

import android.Manifest
import android.content.Context
import android.location.LocationManager
import android.os.CancellationSignal
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class LocationAdapter(private val context: Context) {
    suspend fun current(a: JSONObject): Map<String, Any?> {
        context.permission(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (a.optString("accuracy") == "high") context.permission(Manifest.permission.ACCESS_FINE_LOCATION)
        val manager = context.getSystemService(LocationManager::class.java)
        if (!manager.isLocationEnabled) unavailable("Enable system Location Services")
        val provider = if (a.optString("accuracy") == "high" && manager.isProviderEnabled(LocationManager.GPS_PROVIDER))
            LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER
        if (!manager.isProviderEnabled(provider)) unavailable("Requested location provider unavailable")
        return withTimeout(20_000) {
            suspendCancellableCoroutine { continuation ->
                val cancel = CancellationSignal()
                continuation.invokeOnCancellation { cancel.cancel() }
                manager.getCurrentLocation(provider, cancel, context.mainExecutor) { location ->
                    if (!continuation.isActive) return@getCurrentLocation
                    if (location == null) continuation.resumeWithException(NativeFailure("unavailable", "Location unavailable"))
                    else continuation.resume(mapOf("latitude" to location.latitude, "longitude" to location.longitude,
                        "accuracyMeters" to location.accuracy, "timestamp" to location.time))
                }
            }
        }
    }
}
