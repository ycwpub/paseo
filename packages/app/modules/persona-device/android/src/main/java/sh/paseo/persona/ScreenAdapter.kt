package sh.paseo.persona

import org.json.JSONObject

/**
 * Dispatches the shared screen/control tools to the bounded accessibility service. The service
 * itself enforces the authenticated session (`authorized`), the safety gate, and device
 * confirmation for payment/OTP targets; this adapter only resolves the tool to an operation and
 * requires the live claim lease before dispatch. It never fabricates an observed, captured or
 * dispatched result.
 */
internal class ScreenAdapter {
    companion object {
        val tools = listOf("screen.tree", "screen.screenshot", "screen.tap", "screen.text", "screen.global_action")
    }

    suspend fun execute(tool: String, args: JSONObject, execution: ExecutionContext): Map<String, Any?> {
        execution.check()
        val service = PersonaAccessibilityService.connected()
            ?: unavailable("Enable Paseo accessibility service in Android settings first")
        return when (tool) {
            "screen.tree" -> {
                val tree = service.tree()
                mapOf("nodes" to tree, "count" to tree.size)
            }
            "screen.screenshot" -> service.screenshot()
            "screen.tap" -> {
                val x = args.optDouble("x", Double.NaN).toFloat()
                val y = args.optDouble("y", Double.NaN).toFloat()
                val toX = args.optDouble("toX", x.toDouble()).toFloat()
                val toY = args.optDouble("toY", y.toDouble()).toFloat()
                val durationMs = args.optInt("durationMs", 80).toLong()
                service.gesture(x, y, toX, toY, durationMs)
                mapOf("dispatched" to true)
            }
            "screen.text" -> {
                val text = args.text("text")
                if (text.isEmpty()) invalid("Text is required")
                service.text(text)
                mapOf("entered" to true, "characters" to text.codePointCount(0, text.length))
            }
            "screen.global_action" -> {
                service.globalAction(args.text("action"))
                mapOf("dispatched" to true)
            }
            else -> unsupported("$tool is unavailable on Android")
        }
    }
}
