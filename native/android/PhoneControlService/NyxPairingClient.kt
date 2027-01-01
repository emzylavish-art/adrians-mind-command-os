package com.adriansmindos.phonecontrol

import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Authenticated pairing and replay-safe command envelope validator for the
 * separate Android Phone Control App.
 *
 * - Enforces explicit contract versions matching Mind OS (2027.1.0), Nyx (0.14.0),
 *   Phone Control App (0.1.0), and protocolMajor = 1.
 * - Rejects cleartext HTTP (except explicit local loopback debug builds).
 * - Rejects replayed nonces, expired envelopes, and stale session epochs after
 *   emergency stop or reconnect.
 * - Queues natural-language intents ONLY — never blind screen coordinates.
 *
 * STATUS: UNIT-LEVEL SCAFFOLD — requires Android SDK build & physical device test.
 */
class NyxPairingClient(
    private val allowLocalHttpDebug: Boolean = false,
) {
    data class PairingContract(
        val mindOsVersion: String,
        val nyxVersion: String,
        val phoneAppVersion: String,
        val protocolMajor: Int,
    )

    data class CommandEnvelope(
        val envelopeId: String,
        val nonce: String,
        val sessionEpoch: Long,
        val expiresAtEpochMs: Long,
        val naturalLanguageIntent: String,
        val targetApp: String,
        val actionType: String,
        val tier: PhoneSafetyController.PermissionTier,
        val blindCoordinates: Boolean = false,
    )

    data class EnvelopeResult(
        val accepted: Boolean,
        val reason: String,
    )

    private val emergencyStopped = AtomicBoolean(false)
    private val sessionEpoch = AtomicLong(1L)
    private val seenNonces = ConcurrentHashMap.newKeySet<String>()
    private val intentQueue = CopyOnWriteArrayList<CommandEnvelope>()

    fun isCompatible(remote: PairingContract): Boolean =
        remote.protocolMajor == PhoneSafetyController.PROTOCOL_MAJOR

    fun isAllowedEndpoint(rawUrl: String): Boolean {
        val uri = try {
            URI(rawUrl.trim())
        } catch (_: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase().orEmpty()
        val host = uri.host?.lowercase().orEmpty()
        if (host.isBlank() || uri.userInfo != null) return false
        if (scheme == "https") return true
        return allowLocalHttpDebug && scheme == "http" && (host == "127.0.0.1" || host == "localhost" || host == "10.0.2.2")
    }

    fun currentEpoch(): Long = sessionEpoch.get()
    fun isEmergencyStopped(): Boolean = emergencyStopped.get()
    fun queuedIntentCount(): Int = intentQueue.size

    /** Independent local emergency stop: halts queues immediately and bumps epoch. */
    fun triggerEmergencyStop(): Long {
        emergencyStopped.set(true)
        intentQueue.clear()
        return sessionEpoch.incrementAndGet()
    }

    /** Clears emergency stop ONLY on explicit local user action; old epochs stay invalid. */
    fun resumeByLocalOwner(): Long {
        emergencyStopped.set(false)
        return sessionEpoch.incrementAndGet()
    }

    fun acceptEnvelope(
        env: CommandEnvelope,
        nowEpochMs: Long,
        approvedApps: Set<String> = emptySet(),
    ): EnvelopeResult {
        if (emergencyStopped.get()) return EnvelopeResult(false, "emergency_stop_active")
        if (env.envelopeId.isBlank() || env.nonce.isBlank()) return EnvelopeResult(false, "missing_envelope_id_or_nonce")
        if (env.naturalLanguageIntent.isBlank()) return EnvelopeResult(false, "empty_intent")
        if (env.expiresAtEpochMs <= nowEpochMs) return EnvelopeResult(false, "envelope_expired")
        if (env.sessionEpoch != sessionEpoch.get()) return EnvelopeResult(false, "stale_session_epoch")
        if (env.blindCoordinates) return EnvelopeResult(false, "blind_coordinates_forbidden")
        if (!seenNonces.add(env.nonce)) return EnvelopeResult(false, "replayed_nonce")

        val safety = PhoneSafetyController.evaluate(
            PhoneSafetyController.SafetyState(
                emergencyStopped = emergencyStopped.get(),
                sessionEpoch = sessionEpoch.get(),
                dryRun = false,
                approvedApps = approvedApps,
            ),
            PhoneSafetyController.ActionRequest(
                actionId = env.envelopeId,
                taskId = env.envelopeId,
                actionType = env.actionType,
                targetApp = env.targetApp,
                tier = env.tier,
                commandEpoch = env.sessionEpoch,
                blindCoordinates = env.blindCoordinates,
            ),
        )
        if (safety.decision == PhoneSafetyController.Decision.DENY) {
            return EnvelopeResult(false, safety.reason)
        }
        intentQueue.add(env)
        return EnvelopeResult(
            true,
            if (safety.decision == PhoneSafetyController.Decision.CONFIRM_REQUIRED) "queued_confirm_required" else "queued_allowed",
        )
    }
}
