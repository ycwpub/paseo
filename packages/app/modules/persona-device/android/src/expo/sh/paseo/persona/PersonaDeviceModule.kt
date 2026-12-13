package sh.paseo.persona

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Coroutine
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import org.json.JSONObject
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive

class PersonaDeviceModule : Module() {
    private val executions = ExecutionRegistry()
    private fun adapter(): AndroidDeviceAdapter {
        val context = appContext.reactContext ?: throw IllegalStateException("Paseo React context unavailable")
        return AndroidDeviceAdapter(context) {
            (appContext.currentActivity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
        }
    }
    override fun definition() = ModuleDefinition {
        Name("PersonaDevice")
        AsyncFunction("capabilities") { adapter().capabilities().filter { it != "system.shortcut" } }
        Function("installScreenGate") { enabled: Boolean ->
            // Session-level gate: per-operation permission is already enforced at the claim
            // boundary; the phone-local payment/OTP confirmation stays null so gated targets
            // default-deny. This is never a remote Boolean.
            adapter().installScreenGate(authorized = { _ -> enabled }, deviceConfirmation = null)
        }
        Function("clearScreenGate") { adapter().clearScreenGate() }
        Function("setNotificationRetention") { enabled: Boolean -> adapter().setNotificationRetention(enabled) }
        Function("cancelExecution") { id: String, expiresAt: Double -> executions.cancel(id, expiresAt) }
        AsyncFunction("execute") Coroutine { call: Map<String, Any?>, lease: Map<String, Any?> ->
            val tool = call["tool"] as? String ?: throw IllegalArgumentException("Missing tool")
            require(tool != "system.shortcut") { "Use a completion-aware native shortcut adapter; the legacy bypass is disabled" }
            val args = call["args"] as? Map<*, *> ?: throw IllegalArgumentException("Missing args")
            val id = lease["executionId"] as? String ?: throw IllegalArgumentException("Missing execution ID")
            val expiresAt = (lease["expiresAt"] as? Number)?.toDouble() ?: throw IllegalArgumentException("Missing expiration")
            val coroutine = currentCoroutineContext()
            adapter().execute(tool, JSONObject(args), executions.context(id, expiresAt) { !coroutine.isActive })
        }
    }
}
