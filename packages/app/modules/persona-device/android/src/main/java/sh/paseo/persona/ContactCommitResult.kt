package sh.paseo.persona

/** applyBatch already committed. Any aggregate lookup failure is uncertainty, never safe to retry. */
internal fun committedContactResult(rawContactUri: String?, lookup: () -> Map<String, Any?>): Map<String, Any?> =
    try { lookup() }
    catch (_: Exception) {
        throw NativeUnknown("Contact batch committed; rawContactUri=${rawContactUri ?: "not_returned"}; " +
            "aggregate ID unavailable. Inspect this raw contact; do not retry")
    }
