package com.adriansmindos.phonecontrol

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Thin Android AccessibilityService execution surface (no root).
 * - Sensitive fields (`isPassword`) and password managers are redacted before anything leaves device.
 * - Local emergency stop is independent of network/Mind OS and bumps sessionEpoch to reject stale commands.
 * - Models routed strictly through Nyx; Mind OS never injects touches directly.
 *
 * STATUS: SCAFFOLD ONLY — requires Android SDK build and real-device verification.
 */
class PhoneControlAccessibilityService : AccessibilityService() {
    private val emergencyStopped = AtomicBoolean(false)
    private val sessionEpoch = AtomicLong(1L)

    data class RedactedNode(
        val className: String,
        val viewId: String,
        val safeText: String,
        val clickable: Boolean,
        val redacted: Boolean,
    )

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Observe-only passive hook; action dispatch requires an authenticated Nyx session envelope.
        if (emergencyStopped.get() || event == null) return
    }

    override fun onInterrupt() {
        triggerLocalEmergencyStop()
    }

    /** Independent local emergency stop: halts capture, cancels queues, invalidates stale commands. */
    fun triggerLocalEmergencyStop(): Long {
        emergencyStopped.set(true)
        return sessionEpoch.incrementAndGet()
    }

    fun captureRedactedSnapshot(root: AccessibilityNodeInfo?, maxNodes: Int = 128): List<RedactedNode> {
        if (emergencyStopped.get() || root == null) return emptyList()
        val pkg = root.packageName?.toString().orEmpty()
        if (PhoneSafetyController.isSensitiveSurface(pkg)) {
            return listOf(RedactedNode("REDACTED_APP", "", "[redacted:sensitive_app]", false, true))
        }
        val out = mutableListOf<RedactedNode>()
        fun walk(node: AccessibilityNodeInfo?) {
            if (node == null || out.size >= maxNodes || emergencyStopped.get()) return
            val hint = listOfNotNull(node.viewIdResourceName, node.contentDescription?.toString()).joinToString(" ")
            val isSensitive = node.isPassword || PhoneSafetyController.isSensitiveSurface(pkg, hint)
            out.add(
                RedactedNode(
                    className = node.className?.toString().orEmpty(),
                    viewId = node.viewIdResourceName.orEmpty(),
                    safeText = if (isSensitive) "[redacted]" else node.text?.toString().orEmpty(),
                    clickable = node.isClickable,
                    redacted = isSensitive,
                ),
            )
            for (i in 0 until node.childCount) {
                walk(node.getChild(i))
            }
        }
        walk(root)
        return out
    }

    fun checkAction(req: PhoneSafetyController.ActionRequest, approvedApps: Set<String>, dryRun: Boolean = true): PhoneSafetyController.Verdict {
        val state = PhoneSafetyController.SafetyState(
            emergencyStopped = emergencyStopped.get(),
            sessionEpoch = sessionEpoch.get(),
            dryRun = dryRun,
            approvedApps = approvedApps,
        )
        return PhoneSafetyController.evaluate(state, req)
    }
}
