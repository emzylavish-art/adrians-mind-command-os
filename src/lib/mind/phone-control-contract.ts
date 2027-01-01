/**
 * Explicit cross-package version contract and 3-tier fail-closed Phone Control App safety controller.
 * Mirrors /home/antigravity/adrian-nyx-app/blood-gateway/safety_controller.blood and phone_pairing.blood 1:1.
 * Mind OS never injects touches directly — the separate thin Phone Control App owns local execution.
 */

export const RELEASE_VERSION_CONTRACTS = {
  mindOs: "2027.1.0",
  nyxGateway: "0.14.0",
  phoneControlApp: "0.1.0",
  protocolMajor: 1,
} as const;

export type PermissionTier = "observe-only" | "reversible-low-risk" | "consequential";
export type SafetyDecision = "allow" | "confirm-required" | "deny";

export type PhoneSafetyState = {
  emergencyStopped: boolean;
  sessionEpoch: number;
  dryRun: boolean;
  approvedApps: readonly string[];
};

export type PhoneActionRequest = {
  actionId: string;
  taskId: string;
  actionType: string;
  targetApp: string;
  fieldHint?: string;
  tier: PermissionTier;
  commandEpoch: number;
  requiresConsent?: boolean;
  blindCoordinates?: boolean;
};

export type PhoneSafetyVerdict = {
  decision: SafetyDecision;
  reason:
    | "emergency_stop_active"
    | "missing_identifiers"
    | "stale_session_epoch"
    | "blind_coordinates_forbidden"
    | "sensitive_surface_redacted"
    | "forbidden_privilege"
    | "unapproved_application"
    | "tier1_observe_allowed"
    | "dry_run_blocks_input"
    | "consequential_requires_confirmation"
    | "tier2_reversible_with_snapshot";
  snapshotRequired: boolean;
};

export const PHONE_PLATFORM_CAPABILITIES = {
  android: {
    mechanism: "AccessibilityService",
    requiresRoot: false,
    status: "scaffolded-device-unverified",
    primary: true,
  },
  ios: {
    mechanism: "Cloud Mac build (GitHub Actions macOS / Expo EAS / Codemagic)",
    requiresPhysicalMac: false,
    distribution: "Developer Mode sideload (early) / Apple Developer account (store)",
    status: "workflow-scaffolded-signing-required",
    primary: false,
  },
} as const;

const PASSWORD_MANAGER_PATTERNS = [
  "1password",
  "bitwarden",
  "keepass",
  "keychain",
  "lastpass",
  "dashlane",
  "authenticator",
  "passwords",
] as const;

const SENSITIVE_FIELD_PATTERNS = [
  "password",
  "passcode",
  "pin",
  "cvv",
  "otp",
  "totp",
  "seed",
  "recovery",
  "secret",
  "token",
  "ssn",
] as const;

const FORBIDDEN_PRIVILEGES = new Set([
  "exec",
  "shell",
  "admin",
  "sudo",
  "read_password",
  "raw_remote",
]);

const CONSEQUENTIAL_ACTIONS = new Set([
  "send",
  "delete",
  "pay",
  "payment",
  "transfer",
  "install",
  "deploy",
  "commit",
]);

export function isContractCompatible(clientMajor: number): boolean {
  return Number.isInteger(clientMajor) && clientMajor === RELEASE_VERSION_CONTRACTS.protocolMajor;
}

export function isSensitiveMobileSurface(appName: string, fieldHint = ""): boolean {
  const appLow = appName.toLowerCase();
  const hintLow = fieldHint.toLowerCase();
  if (PASSWORD_MANAGER_PATTERNS.some((p) => appLow.includes(p))) return true;
  return SENSITIVE_FIELD_PATTERNS.some((p) => hintLow.includes(p));
}

/**
 * Evaluate a proposed phone action under strict fail-closed precedence.
 * Matches blood-gateway/safety_controller.blood::evaluate_safety branch-for-branch.
 */
export function evaluatePhoneAction(state: PhoneSafetyState, req: PhoneActionRequest): PhoneSafetyVerdict {
  if (state.emergencyStopped) {
    return { decision: "deny", reason: "emergency_stop_active", snapshotRequired: false };
  }
  if (!req.actionId.trim() || !req.taskId.trim()) {
    return { decision: "deny", reason: "missing_identifiers", snapshotRequired: false };
  }
  if (req.commandEpoch !== state.sessionEpoch) {
    return { decision: "deny", reason: "stale_session_epoch", snapshotRequired: false };
  }
  if (req.blindCoordinates === true) {
    return { decision: "deny", reason: "blind_coordinates_forbidden", snapshotRequired: false };
  }
  if (isSensitiveMobileSurface(req.targetApp, req.fieldHint)) {
    return { decision: "deny", reason: "sensitive_surface_redacted", snapshotRequired: false };
  }
  const actionLow = req.actionType.toLowerCase();
  if (FORBIDDEN_PRIVILEGES.has(actionLow)) {
    return { decision: "deny", reason: "forbidden_privilege", snapshotRequired: false };
  }
  const appLow = req.targetApp.toLowerCase();
  if (state.approvedApps.length > 0 && !state.approvedApps.some((a) => a.toLowerCase() === appLow)) {
    return { decision: "deny", reason: "unapproved_application", snapshotRequired: false };
  }
  if (req.tier === "observe-only") {
    return { decision: "allow", reason: "tier1_observe_allowed", snapshotRequired: false };
  }
  if (state.dryRun) {
    return { decision: "deny", reason: "dry_run_blocks_input", snapshotRequired: true };
  }
  if (req.tier === "consequential" || req.requiresConsent === true || CONSEQUENTIAL_ACTIONS.has(actionLow)) {
    return { decision: "confirm-required", reason: "consequential_requires_confirmation", snapshotRequired: true };
  }
  return { decision: "allow", reason: "tier2_reversible_with_snapshot", snapshotRequired: true };
}

export type PhonePairingSession = {
  sessionId: string;
  deviceId: string;
  platform: "android" | "ios";
  epoch: number;
  expiresAtSec: number;
  emergencyStopped: boolean;
  protocolMajor: number;
  usedNonces: Set<string>;
};

export function createPhoneSessionGuard(input: {
  sessionId: string;
  deviceId: string;
  platform: "android" | "ios";
  expiresAtSec: number;
  protocolMajor?: number;
}) {
  const session: PhonePairingSession = {
    sessionId: input.sessionId,
    deviceId: input.deviceId,
    platform: input.platform,
    epoch: 1,
    expiresAtSec: input.expiresAtSec,
    emergencyStopped: false,
    protocolMajor: input.protocolMajor ?? RELEASE_VERSION_CONTRACTS.protocolMajor,
    usedNonces: new Set<string>(),
  };

  return {
    get state(): Readonly<Omit<PhonePairingSession, "usedNonces">> & { usedNonceCount: number } {
      return {
        sessionId: session.sessionId,
        deviceId: session.deviceId,
        platform: session.platform,
        epoch: session.epoch,
        expiresAtSec: session.expiresAtSec,
        emergencyStopped: session.emergencyStopped,
        protocolMajor: session.protocolMajor,
        usedNonceCount: session.usedNonces.size,
      };
    },
    validateEnvelope(nonce: string, epoch: number, nowSec: number): boolean {
      if (session.emergencyStopped) return false;
      if (!isContractCompatible(session.protocolMajor)) return false;
      if (nowSec >= session.expiresAtSec) return false;
      if (epoch !== session.epoch) return false;
      if (!nonce.trim()) return false;
      if (session.usedNonces.has(nonce)) return false;
      session.usedNonces.add(nonce);
      return true;
    },
    triggerEmergencyStop(): number {
      session.emergencyStopped = true;
      session.epoch += 1;
      return session.epoch;
    },
    resume(newExpiresAtSec: number): void {
      session.emergencyStopped = false;
      session.expiresAtSec = newExpiresAtSec;
    },
  };
}
