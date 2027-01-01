package com.adriansmindos.phonecontrol

/**
 * Local fail-closed 3-tier safety controller for the Android Phone Control App.
 * Mirrors blood-gateway/safety_controller.blood and phone-control-contract.ts 1:1.
 * No model output can bypass this controller. Requires Android SDK/device verification.
 */
object PhoneSafetyController {
    const val MIND_OS_CONTRACT_VERSION = "2027.1.0"
    const val NYX_CONTRACT_VERSION = "0.14.0"
    const val PHONE_APP_CONTRACT_VERSION = "0.1.0"
    const val PROTOCOL_MAJOR = 1

    enum class PermissionTier {
        OBSERVE_ONLY,
        REVERSIBLE_LOW_RISK,
        CONSEQUENTIAL,
    }

    enum class Decision {
        ALLOW,
        CONFIRM_REQUIRED,
        DENY,
    }

    data class SafetyState(
        val emergencyStopped: Boolean,
        val sessionEpoch: Long,
        val dryRun: Boolean,
        val approvedApps: Set<String> = emptySet(),
    )

    data class ActionRequest(
        val actionId: String,
        val taskId: String,
        val actionType: String,
        val targetApp: String,
        val fieldHint: String = "",
        val tier: PermissionTier,
        val commandEpoch: Long,
        val requiresConsent: Boolean = false,
        val blindCoordinates: Boolean = false,
    )

    data class Verdict(
        val decision: Decision,
        val reason: String,
        val snapshotRequired: Boolean,
    )

    private val passwordManagers = listOf(
        "1password", "bitwarden", "keepass", "keychain",
        "lastpass", "dashlane", "authenticator", "passwords",
    )

    private val sensitiveFieldHints = listOf(
        "password", "passcode", "pin", "cvv", "otp",
        "totp", "seed", "recovery", "secret", "token", "ssn",
    )

    private val forbiddenPrivileges = setOf(
        "exec", "shell", "admin", "sudo", "read_password", "raw_remote",
    )

    private val consequentialActions = setOf(
        "send", "delete", "pay", "payment", "transfer", "install", "deploy", "commit",
    )

    fun isSensitiveSurface(appName: String, fieldHint: String = ""): Boolean {
        val appLow = appName.lowercase()
        val hintLow = fieldHint.lowercase()
        if (passwordManagers.any { appLow.contains(it) }) return true
        return sensitiveFieldHints.any { hintLow.contains(it) }
    }

    fun evaluate(state: SafetyState, req: ActionRequest): Verdict {
        if (state.emergencyStopped) {
            return Verdict(Decision.DENY, "emergency_stop_active", false)
        }
        if (req.actionId.isBlank() || req.taskId.isBlank()) {
            return Verdict(Decision.DENY, "missing_identifiers", false)
        }
        if (req.commandEpoch != state.sessionEpoch) {
            return Verdict(Decision.DENY, "stale_session_epoch", false)
        }
        if (req.blindCoordinates) {
            return Verdict(Decision.DENY, "blind_coordinates_forbidden", false)
        }
        if (isSensitiveSurface(req.targetApp, req.fieldHint)) {
            return Verdict(Decision.DENY, "sensitive_surface_redacted", false)
        }
        val actionLow = req.actionType.lowercase()
        if (actionLow in forbiddenPrivileges) {
            return Verdict(Decision.DENY, "forbidden_privilege", false)
        }
        val appLow = req.targetApp.lowercase()
        if (state.approvedApps.isNotEmpty() && state.approvedApps.none { it.lowercase() == appLow }) {
            return Verdict(Decision.DENY, "unapproved_application", false)
        }
        if (req.tier == PermissionTier.OBSERVE_ONLY) {
            return Verdict(Decision.ALLOW, "tier1_observe_allowed", false)
        }
        if (state.dryRun) {
            return Verdict(Decision.DENY, "dry_run_blocks_input", true)
        }
        if (req.tier == PermissionTier.CONSEQUENTIAL || req.requiresConsent || actionLow in consequentialActions) {
            return Verdict(Decision.CONFIRM_REQUIRED, "consequential_requires_confirmation", true)
        }
        return Verdict(Decision.ALLOW, "tier2_reversible_with_snapshot", true)
    }
}
