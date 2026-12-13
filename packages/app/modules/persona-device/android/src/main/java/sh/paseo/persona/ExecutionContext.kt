package sh.paseo.persona

import java.util.concurrent.ConcurrentHashMap

class ExecutionContext(
    val expiresAt: Double,
    private val currentAuthority: () -> Boolean,
    private val cancelled: () -> Boolean = { false },
    private val now: () -> Long = System::currentTimeMillis,
) {
    fun check() {
        if (!expiresAt.isFinite() || now() >= expiresAt || cancelled() || !currentAuthority())
            throw NativeFailure("unavailable", "Native claim expired, cancelled or authority revoked before mutation")
    }
    companion object { fun denied() = ExecutionContext(0.0, { false }) }
}

/** Synchronous cancellation retains a tombstone even if it arrives before async execution. */
class ExecutionRegistry {
    private val revoked = ConcurrentHashMap<String, Double>()
    fun cancel(id: String, expiresAt: Double) { revoked.merge(id, expiresAt, ::maxOf) }
    fun context(id: String, expiresAt: Double, cancelled: () -> Boolean): ExecutionContext =
        ExecutionContext(expiresAt, {
            revoked.entries.removeIf { it.value <= System.currentTimeMillis() }
            !revoked.containsKey(id)
        }, cancelled)
}
