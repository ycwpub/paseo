package sh.paseo.persona

// Adapted from Persona PhoneControlExecutor/SafetyGatePolicy (MIT); parent owns phone-local choices.
data class SafetyGateConfig(val blockRealPayment: Boolean = true, val allowNotificationOtpAutoLogin: Boolean = false)
data class ActionRiskContext(
    val actionName: String,
    val targetLabel: String = "",
    val targetResourceId: String = "",
    val currentPackage: String = "",
    val visibleTexts: List<String> = emptyList(),
    val hasPasswordField: Boolean = false,
)
sealed interface GateDecision {
    data object Allow : GateDecision
    data class RequirePhone(val waitingFor: String) : GateDecision
}
class SafetyGatePolicy(private val configProvider: () -> SafetyGateConfig) {
    fun evaluate(ctx: ActionRiskContext): GateDecision {
        val config = configProvider()
        val target = "${ctx.targetLabel} ${ctx.targetResourceId}".lowercase()
        val screen = (ctx.visibleTexts + target).joinToString(" ").lowercase()
        fun contains(markers: List<String>, blob: String = screen) = markers.any { it in blob }
        if (ctx.currentPackage.contains("biometric", true) || contains(biometric) || contains(captcha))
            return GateDecision.RequirePhone("biometric_or_captcha")
        if (ctx.hasPasswordField && ctx.actionName in interactive)
            return GateDecision.RequirePhone("login_verification")
        if (!config.allowNotificationOtpAutoLogin && (ctx.actionName in otpReads ||
                contains(otpScreen) && (ctx.actionName in interactive || ctx.actionName == "observe")))
            return GateDecision.RequirePhone("login_verification")
        if (config.blockRealPayment && ctx.actionName in interactive &&
            (contains(paymentTargets, target) ||
                (ctx.currentPackage in paymentPackages || contains(cashier)) &&
                (contains(confirm, target) || ctx.actionName == "global_action")))
            return GateDecision.RequirePhone("payment_confirmation")
        return GateDecision.Allow
    }
    companion object {
        private val interactive = setOf("tap_xy", "input_text", "global_action")
        private val otpReads = setOf("read_verification_code", "fill_verification_code", "otp_consume", "read_notifications")
        private val biometric = listOf("指纹验证", "面容识别", "刷脸验证", "人脸核验", "验证指纹", "touch the fingerprint sensor", "verify your fingerprint", "face authentication")
        private val captcha = listOf("向右滑动完成拼图", "拖动下方滑块", "滑动拼图", "滑动验证", "安全验证滑块", "请按顺序点击", "点击图中", "slide to verify", "drag the slider", "puzzle captcha")
        private val otpScreen = listOf("获取验证码", "输入验证码", "短信验证码", "验证码登录", "verification code", "verification_code", "verificationcode", "sms_code", "one_time_code", "enter otp", "one-time password", "one time password", "otp")
        private val paymentTargets = listOf("立即支付", "确认付款", "确认支付", "去支付", "免密支付", "极速支付", "支付密码", "确认转账", "立即转账", "确认充值", "确认提现", "刷脸支付", "指纹支付", "pay now", "confirm payment", "complete payment", "authorize payment", "transfer now", "pay_now", "confirm_pay", "confirm_transfer")
        private val cashier = listOf("收银台", "付款方式", "支付密码", "请输入支付密码", "微信支付", "支付宝支付", "余额支付", "花呗", "银行卡支付", "免密支付", "confirm and pay", "payment method", "cashier")
        private val confirm = listOf("支付", "付款", "转账", "确认", "pay", "confirm")
        private val paymentPackages = setOf("com.eg.android.AlipayGphone", "com.unionpay", "com.icbc", "com.chinamworld.main", "com.cmbchina.ccd.pluto.cmbActivity", "com.android.bankabc")
    }
}
