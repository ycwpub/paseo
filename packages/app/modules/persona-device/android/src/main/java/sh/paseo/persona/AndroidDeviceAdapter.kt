package sh.paseo.persona

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONObject

/** No socket, permission decision or daemon. Called only by the parent's durable claim executor. */
class AndroidDeviceAdapter(private val context: Context, private val foreground: () -> Boolean) {
    private val screen = ScreenAdapter()
    private val health = HealthConnectAdapter(context)

    fun capabilities(): List<String> = ContactsAdapter.tools + CalendarAdapter.tools + PhotosAdapter.tools +
        SystemAdapter.tools + listOf("location.current") + ScreenAdapter.tools +
        (if (health.available()) HealthConnectAdapter.tools else emptyList()) +
        listOf("notifications.read_retained")

    /**
     * Install the authenticated session's screen gates into the accessibility service. These are
     * process-wide and persist across adapter instances; the host-runner (or the Android host app)
     * binds them once per authenticated session and clears them on logout/revocation.
     *
     * [authorized] answers per-operation screen permission (`screen.accessibility`, `screen.input`,
     * `screen.capture`); [deviceConfirmation] is the phone-local, target-bound confirmation for
     * payment/OTP/biometric gates and must never be replaced by a remote Boolean.
     */
    fun installScreenGate(
        authorized: (String) -> Boolean,
        deviceConfirmation: ((ActionRiskContext, GateDecision.RequirePhone) -> Boolean)? = null,
        safetyConfig: () -> SafetyGateConfig = { SafetyGateConfig() },
    ) {
        PersonaAccessibilityService.authorized = authorized
        PersonaAccessibilityService.deviceConfirmation = deviceConfirmation
        PersonaAccessibilityService.safetyConfig = safetyConfig
    }

    /** Default-deny: clears the screen gates so no screen operation can run. */
    fun clearScreenGate() {
        PersonaAccessibilityService.authorized = null
        PersonaAccessibilityService.deviceConfirmation = null
        PersonaAccessibilityService.safetyConfig = { SafetyGateConfig() }
    }

    /** Opt-in switch for retaining the system notification feed; off by default. */
    fun setNotificationRetention(enabled: Boolean) = PersonaNotificationBuffer.setRetentionEnabled(enabled)

    suspend fun execute(tool: String, args: JSONObject, execution: ExecutionContext = ExecutionContext.denied()): Map<String, Any?> = try {
        if (tool !in capabilities()) unsupported("$tool has no implemented Android provider")
        if ((tool.startsWith("clipboard.") || tool == "location.current" ||
            tool in listOf("system.open_url", "system.call", "system.compose_message", "system.alarm")) && !foreground())
            unavailable("Open Paseo on this device first")
        currentCoroutineContext().ensureActive()
        execution.check()
        val result = when {
            tool in ContactsAdapter.tools -> withContext(Dispatchers.IO) { ContactsAdapter(context, execution).execute(tool, args) }
            tool in CalendarAdapter.tools -> withContext(Dispatchers.IO) { CalendarAdapter(context, execution).execute(tool, args) }
            tool in PhotosAdapter.tools -> withContext(Dispatchers.IO) { PhotosAdapter(context).execute(tool, args) }
            tool == "location.current" -> withContext(Dispatchers.Main.immediate) { LocationAdapter(context).current(args) }
            tool in ScreenAdapter.tools -> withContext(Dispatchers.Main.immediate) { screen.execute(tool, args, execution) }
            tool in HealthConnectAdapter.tools -> withContext(Dispatchers.IO) { health.execute(tool, args, execution, foreground()) }
            tool == "notifications.read_retained" -> {
                if (!PersonaNotificationBuffer.isEnabled.value)
                    throw NativeFailure("unavailable", "System notification retention is not enabled for this session")
                if (!PersonaNotificationBuffer.isConnected.value)
                    throw NativeFailure("unavailable", "Grant Paseo notification access to read the retained system feed")
                mapOf("notifications" to PersonaNotificationBuffer.snapshot(args.limit), "scope" to "system_retained")
            }
            else -> withContext(Dispatchers.Main.immediate) { SystemAdapter(context, execution).execute(tool, args) }
        }
        success(result)
    } catch (error: NativeUnknown) { unknownOutcome(error) }
    catch (error: NativeFailure) { failure(error) }
    catch (error: SecurityException) { failure(NativeFailure("permission_denied", error.message ?: "Platform permission denied")) }
    catch (error: Exception) {
        // Provider failure can follow a committed mutation. Never claim that a retry is safe.
        mapOf("status" to "unknown", "error" to mapOf("code" to "native_error",
            "message" to (error.message ?: "Native operation interrupted").take(2000)))
    }
}
