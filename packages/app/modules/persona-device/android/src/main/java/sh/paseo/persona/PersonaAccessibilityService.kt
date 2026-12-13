package sh.paseo.persona

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** User must enable in Settings; parent must authorize each screen operation independently. */
class PersonaAccessibilityService : AccessibilityService() {
    companion object {
        private var current = WeakReference<PersonaAccessibilityService>(null)
        fun connected(): PersonaAccessibilityService? = current.get()
        /** Install from the authenticated Paseo session; default-deny and revoke on session logout. */
        @Volatile var authorized: ((String) -> Boolean)? = null
        @Volatile var safetyConfig: () -> SafetyGateConfig = { SafetyGateConfig() }
        /** Only a phone-local, target-bound confirmation may release a gated operation. No remote Boolean. */
        @Volatile var deviceConfirmation: ((ActionRiskContext, GateDecision.RequirePhone) -> Boolean)? = null
    }
    override fun onServiceConnected() { current = WeakReference(this) }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}
    override fun onDestroy() { if (current.get() === this) { current.clear(); authorized = null; deviceConfirmation = null; safetyConfig = { SafetyGateConfig() } }; super.onDestroy() }
    private val safetyGate = SafetyGatePolicy { safetyConfig() }
    private fun require(operation: String) {
        if (current.get() !== this || authorized?.invoke(operation) != true)
            throw NativeFailure("permission_denied", "Paseo screen permission absent or revoked")
    }
    private fun requireSafe(action: String, target: AccessibilityNodeInfo? = null, x: Float? = null, y: Float? = null) {
        val root = rootInActiveWindow ?: unavailable("No foreground window for safety check")
        val visible = mutableListOf<String>()
        val labels = mutableListOf<String>()
        val ids = mutableListOf<String>()
        var password = target?.isPassword == true
        var count = 0
        fun walk(node: AccessibilityNodeInfo, depth: Int) {
            if (++count > 400 || depth > 24) unavailable("Screen exceeds safety inspection bounds; complete on device")
            if (!node.isVisibleToUser) return
            val label = listOfNotNull(node.text, node.contentDescription, node.hintText).joinToString(" ").take(4000)
            if (!node.isPassword) visible.add(label)
            val rect = Rect(); node.getBoundsInScreen(rect)
            if (x != null && y != null && rect.contains(x.toInt(), y.toInt())) {
                if (!node.isPassword) labels.add(label)
                node.viewIdResourceName?.let(ids::add)
                password = password || node.isPassword
            }
            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                try { walk(child, depth + 1) } finally { child.recycle() }
            }
        }
        val risk: ActionRiskContext
        try {
            walk(root, 0)
            risk = ActionRiskContext(action,
                targetLabel = if (target != null) listOfNotNull(target.text, target.contentDescription, target.hintText).joinToString(" ") else labels.joinToString(" "),
                targetResourceId = target?.viewIdResourceName ?: ids.joinToString(" "),
                currentPackage = root.packageName?.toString().orEmpty(), visibleTexts = visible, hasPasswordField = password)
        } finally { root.recycle() }
        val decision = safetyGate.evaluate(risk)
        if (decision is GateDecision.RequirePhone && deviceConfirmation?.invoke(risk, decision) != true)
            throw NativeFailure("permission_denied", "Device confirmation required: ${decision.waitingFor}")
        // The confirmation callback itself may revoke the authenticated screen grant.
        require(if (action == "observe") "screen.accessibility" else "screen.input")
    }
    fun tree(): List<Map<String, Any?>> {
        require("screen.accessibility")
        requireSafe("observe")
        val root = rootInActiveWindow ?: unavailable("No accessible foreground window")
        val rows = mutableListOf<Map<String, Any?>>()
        fun walk(node: AccessibilityNodeInfo, depth: Int) {
            if (rows.size >= 400 || depth > 24) return
            val rect = Rect(); node.getBoundsInScreen(rect)
            rows.add(mapOf("role" to node.className?.toString(), "text" to if (node.isPassword) null else node.text?.toString()?.take(4000),
                "description" to if (node.isPassword) null else node.contentDescription?.toString()?.take(4000),
                "password" to node.isPassword, "clickable" to node.isClickable,
                "bounds" to listOf(rect.left, rect.top, rect.right, rect.bottom), "depth" to depth))
            for (i in 0 until node.childCount) {
                val child = node.getChild(i) ?: continue
                try { walk(child, depth + 1) } finally { child.recycle() }
            }
        }
        try { walk(root, 0) } finally { root.recycle() }
        require("screen.accessibility")
        return rows
    }
    fun text(value: String) {
        require("screen.input")
        if (value.length > 100000) invalid("Text exceeds limit")
        val root = rootInActiveWindow ?: unavailable("No foreground window")
        val focus = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        try {
            if (focus == null || !focus.isEditable || focus.isPassword)
                throw NativeFailure("permission_denied", "Input requires a focused non-password editable node")
            val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
            requireSafe("input_text", target = focus)
            if (!focus.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) unavailable("Focused app rejected text")
        } finally { focus?.recycle(); root.recycle() }
    }
    fun globalAction(action: String) {
        require("screen.input")
        val code = when (action) {
            "back" -> GLOBAL_ACTION_BACK; "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS; "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            else -> invalid("Global action not allowed")
        }
        requireSafe("global_action")
        if (!performGlobalAction(code)) unavailable("System rejected global action")
    }
    suspend fun gesture(x: Float, y: Float, toX: Float = x, toY: Float = y, durationMs: Long = 80) {
        require("screen.input")
        val metrics = resources.displayMetrics
        if (listOf(x, y, toX, toY).any { !it.isFinite() } || x < 0 || toX < 0 || y < 0 || toY < 0 ||
            x >= metrics.widthPixels || toX >= metrics.widthPixels || y >= metrics.heightPixels ||
            toY >= metrics.heightPixels || durationMs !in 1..5000) invalid("Gesture outside display or duration limit")
        val path = Path().apply { moveTo(x, y); if (x != toX || y != toY) lineTo(toX, toY) }
        val gesture = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, durationMs)).build()
        suspendCancellableCoroutine<Unit> { continuation ->
            if (!continuation.isActive) return@suspendCancellableCoroutine
            requireSafe("tap_xy", x = x, y = y)
            if (x != toX || y != toY) requireSafe("tap_xy", x = toX, y = toY)
            val accepted = dispatchGesture(gesture, object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (continuation.isActive) continuation.resume(Unit)
                }
                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (continuation.isActive) continuation.resumeWithException(
                        NativeFailure("native_error", "Gesture interrupted after dispatch; inspect screen before retry"))
                }
            }, null)
            if (!accepted && continuation.isActive) continuation.resumeWithException(NativeFailure("unavailable", "Gesture not accepted"))
        }
    }
    suspend fun screenshot(): Map<String, Any?> {
        require("screen.capture")
        requireSafe("observe")
        return suspendCancellableCoroutine { continuation ->
            takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val hardware = result.hardwareBuffer
                    var bitmap: Bitmap? = null
                    try {
                        require("screen.capture")
                        requireSafe("observe")
                        if (!continuation.isActive) return
                        val wrapped = Bitmap.wrapHardwareBuffer(hardware, result.colorSpace) ?: unavailable("Screenshot bitmap unavailable")
                        bitmap = wrapped.copy(Bitmap.Config.ARGB_8888, false); wrapped.recycle()
                        val decoded = bitmap ?: unavailable("Screenshot copy failed")
                        val bytes = ByteArrayOutputStream()
                        if (!decoded.compress(Bitmap.CompressFormat.PNG, 100, bytes)) unavailable("Screenshot encoding failed")
                        continuation.resume(mapOf("mimeType" to "image/png", "width" to decoded.width, "height" to decoded.height,
                            "base64" to Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)))
                    } catch (error: Exception) { if (continuation.isActive) continuation.resumeWithException(error) }
                    finally { bitmap?.recycle(); hardware.close() }
                }
                override fun onFailure(errorCode: Int) {
                    if (continuation.isActive) continuation.resumeWithException(NativeFailure("unavailable",
                        "Accessibility screenshot denied ($errorCode); secure windows cannot be captured"))
                }
            })
        }
    }
}
