package com.adriansmindos.phonecontrol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneSafetyControllerTest {
    private val baseState = PhoneSafetyController.SafetyState(
        emergencyStopped = false,
        sessionEpoch = 1L,
        dryRun = false,
        approvedApps = setOf("Notes", "Messages"),
    )

    @Test
    fun deniesWhenEmergencyStopActive() {
        val v = PhoneSafetyController.evaluate(
            baseState.copy(emergencyStopped = true),
            PhoneSafetyController.ActionRequest("a1", "t1", "observe", "Notes", "", PhoneSafetyController.PermissionTier.OBSERVE_ONLY, 1L),
        )
        assertEquals(PhoneSafetyController.Decision.DENY, v.decision)
        assertEquals("emergency_stop_active", v.reason)
    }

    @Test
    fun deniesPasswordManagersAndSensitiveFields() {
        val v1 = PhoneSafetyController.evaluate(
            baseState.copy(approvedApps = emptySet()),
            PhoneSafetyController.ActionRequest("a2", "t1", "tap", "1Password", "", PhoneSafetyController.PermissionTier.REVERSIBLE_LOW_RISK, 1L),
        )
        assertEquals("sensitive_surface_redacted", v1.reason)

        val v2 = PhoneSafetyController.evaluate(
            baseState,
            PhoneSafetyController.ActionRequest("a3", "t1", "type", "Notes", "user_password_input", PhoneSafetyController.PermissionTier.REVERSIBLE_LOW_RISK, 1L),
        )
        assertEquals("sensitive_surface_redacted", v2.reason)
    }

    @Test
    fun requiresConfirmationForConsequentialActions() {
        val v = PhoneSafetyController.evaluate(
            baseState,
            PhoneSafetyController.ActionRequest("a4", "t1", "send", "Messages", "", PhoneSafetyController.PermissionTier.REVERSIBLE_LOW_RISK, 1L),
        )
        assertEquals(PhoneSafetyController.Decision.CONFIRM_REQUIRED, v.decision)
        assertTrue(v.snapshotRequired)
    }

    @Test
    fun pairingRejectsReplayAndStaleEpochAfterStop() {
        val client = NyxPairingClient()
        assertTrue(client.isAllowedEndpoint("https://adrians-mind.vercel.app"))
        assertFalse(client.isAllowedEndpoint("http://adrians-mind.vercel.app"))
        val env = NyxPairingClient.CommandEnvelope(
            envelopeId = "e1",
            nonce = "n-1",
            sessionEpoch = 1L,
            expiresAtEpochMs = 5_000L,
            naturalLanguageIntent = "Open Notes",
            targetApp = "Notes",
            actionType = "observe",
            tier = PhoneSafetyController.PermissionTier.OBSERVE_ONLY,
        )
        assertTrue(client.acceptEnvelope(env, 1_000L, setOf("Notes")).accepted)
        assertEquals("replayed_nonce", client.acceptEnvelope(env, 1_000L, setOf("Notes")).reason)
        val newEpoch = client.triggerEmergencyStop()
        assertEquals(0, client.queuedIntentCount())
        assertTrue(newEpoch > 1L)
        client.resumeByLocalOwner()
        assertEquals(
            "stale_session_epoch",
            client.acceptEnvelope(env.copy(nonce = "n-2"), 1_000L, setOf("Notes")).reason,
        )
    }
}
