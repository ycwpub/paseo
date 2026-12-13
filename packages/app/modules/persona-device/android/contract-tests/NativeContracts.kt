package sh.paseo.persona

/** Runs without Android SDK; exercises the same lease, post-commit result and safety policy as providers. */
fun main() {
    var now = 100L
    var current = true
    var cancelled = false
    var writes = 0
    val context = ExecutionContext(200.0, { current }, { cancelled }, { now })
    fun mutateAfterPermission(permission: () -> Unit) {
        permission()
        context.check()
        writes++
    }
    mutateAfterPermission {}
    check(writes == 1)
    for (reason in listOf("expiry", "logout", "cancel")) {
        now = 100; current = true; cancelled = false
        val error = runCatching { mutateAfterPermission {
            when (reason) { "expiry" -> now = 200; "logout" -> current = false; "cancel" -> cancelled = true }
        } }.exceptionOrNull()
        check(error is NativeFailure && error.code == "unavailable")
        check(writes == 1)
    }
    val registry = ExecutionRegistry()
    val expires = System.currentTimeMillis() + 60_000.0
    registry.cancel("cancel-before-start", expires)
    check(runCatching { registry.context("cancel-before-start", expires) { false }.check() }.exceptionOrNull() is NativeFailure)
    val active = registry.context("logout-while-authorizing", expires) { false }
    active.check()
    registry.cancel("logout-while-authorizing", expires)
    check(runCatching { active.check() }.exceptionOrNull() is NativeFailure)
    for (reason in listOf("expiry", "logout", "cancel")) {
        val entered = java.util.concurrent.CountDownLatch(1)
        val authorized = java.util.concurrent.CountDownLatch(1)
        val expired = java.util.concurrent.atomic.AtomicLong(100)
        val aborted = java.util.concurrent.atomic.AtomicBoolean(false)
        val live = java.util.concurrent.atomic.AtomicBoolean(true)
        val committed = java.util.concurrent.atomic.AtomicBoolean(false)
        val lease = ExecutionContext(200.0, { live.get() }, { aborted.get() }, { expired.get() })
        val thread = kotlin.concurrent.thread {
            lease.check()
            entered.countDown()
            check(authorized.await(5, java.util.concurrent.TimeUnit.SECONDS))
            runCatching { lease.check(); committed.set(true) }
        }
        check(entered.await(5, java.util.concurrent.TimeUnit.SECONDS))
        when (reason) { "expiry" -> expired.set(200); "logout" -> live.set(false); "cancel" -> aborted.set(true) }
        authorized.countDown()
        thread.join(5000)
        check(!thread.isAlive && !committed.get())
    }
    val uri = "content://com.android.contacts/raw_contacts/42"
    for (failure in listOf(NativeFailure("native_error", "missing aggregate"),
            NativeFailure("unavailable", "null cursor"), SecurityException("READ_CONTACTS revoked"), IllegalStateException("provider died"))) {
        val error = runCatching { committedContactResult(uri) { throw failure } }.exceptionOrNull()
        check(error is NativeUnknown)
        check(error.message.contains(uri) && error.message.contains("committed") && error.message.contains("do not retry"))
        val outcome = unknownOutcome(error)
        check(outcome["status"] == "unknown")
        check((outcome["error"] as Map<*, *>)["code"] == "native_error")
        check((outcome["error"] as Map<*, *>)["message"].toString().contains(uri))
    }
    check(committedContactResult(uri) { mapOf("id" to "7", "rawContactId" to "42") }["id"] == "7")
    check(runCatching { committedContactResult(null) { throw IllegalStateException() } }.exceptionOrNull() is NativeUnknown)
    var config = SafetyGateConfig()
    val policy = SafetyGatePolicy { config }
    fun decision(action: String = "tap_xy", label: String = "", id: String = "", pkg: String = "", texts: List<String> = emptyList(), password: Boolean = false) =
        policy.evaluate(ActionRiskContext(action, label, id, pkg, texts, password))
    fun gated(value: GateDecision, reason: String) { check(value == GateDecision.RequirePhone(reason)) }
    check(decision(label = "Open settings") == GateDecision.Allow)
    gated(decision(label = "Pay now"), "payment_confirmation")
    gated(decision(id = "app:id/confirm_pay"), "payment_confirmation")
    gated(decision(label = "Confirm", pkg = "com.eg.android.AlipayGphone"), "payment_confirmation")
    gated(decision(label = "Confirm", texts = listOf("Payment method")), "payment_confirmation")
    gated(decision(action = "global_action", texts = listOf("Cashier")), "payment_confirmation")
    gated(decision(action = "input_text", texts = listOf("Enter OTP")), "login_verification")
    gated(decision(action = "input_text", id = "app:id/verification_code"), "login_verification")
    gated(decision(label = "Sign in", texts = listOf("Verification code")), "login_verification")
    gated(decision(action = "observe", texts = listOf("Verification code", "123456")), "login_verification")
    gated(decision(action = "read_notifications"), "login_verification")
    gated(decision(password = true), "login_verification")
    gated(decision(texts = listOf("Slide to verify")), "biometric_or_captcha")
    gated(decision(pkg = "android.biometric"), "biometric_or_captcha")
    config = SafetyGateConfig(blockRealPayment = false, allowNotificationOtpAutoLogin = true)
    check(decision(label = "Pay now") == GateDecision.Allow)
    check(decision(action = "input_text", texts = listOf("Enter OTP")) == GateDecision.Allow)
    gated(decision(texts = listOf("Verify your fingerprint")), "biometric_or_captcha")
    println("Native Kotlin contracts passed: lease expiry/revocation/cancellation, committed contact evidence, payment/OTP/CAPTCHA policy")
}
