package sh.paseo.persona

internal class NativeFailure(val code: String, override val message: String) : Exception(message)
internal class NativeUnknown(override val message: String) : Exception(message)
internal fun unknownOutcome(error: NativeUnknown): Map<String, Any?> = mapOf(
    "status" to "unknown", "error" to mapOf("code" to "native_error", "message" to error.message.take(2000)))
