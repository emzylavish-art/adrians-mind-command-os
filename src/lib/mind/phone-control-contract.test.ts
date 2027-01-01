import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RELEASE_VERSION_CONTRACTS,
  createPhoneSessionGuard,
  evaluatePhoneAction,
  isContractCompatible,
  isSensitiveMobileSurface,
  type PhoneActionRequest,
  type PhoneSafetyState,
} from "./phone-control-contract.ts";

const baseState = (): PhoneSafetyState => ({
  emergencyStopped: false,
  sessionEpoch: 7,
  dryRun: false,
  approvedApps: ["Notes", "Calendar"],
});

const baseReq = (overrides: Partial<PhoneActionRequest> = {}): PhoneActionRequest => ({
  actionId: "act-1",
  taskId: "task-1",
  actionType: "tap",
  targetApp: "Notes",
  fieldHint: "title",
  tier: "reversible-low-risk",
  commandEpoch: 7,
  requiresConsent: false,
  blindCoordinates: false,
  ...overrides,
});

describe("phone control contract & 3-tier safety controller", () => {
  it("exposes explicit synchronized release version contracts", () => {
    assert.deepEqual(RELEASE_VERSION_CONTRACTS, {
      mindOs: "2027.1.0",
      nyxGateway: "0.14.0",
      phoneControlApp: "0.1.0",
      protocolMajor: 1,
    });
    assert.equal(isContractCompatible(1), true);
    assert.equal(isContractCompatible(0), false);
    assert.equal(isContractCompatible(2), false);
  });

  it("enforces fail-closed precedence matching safety_controller.blood", () => {
    assert.deepEqual(evaluatePhoneAction({ ...baseState(), emergencyStopped: true }, baseReq()), {
      decision: "deny",
      reason: "emergency_stop_active",
      snapshotRequired: false,
    });
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ actionId: "" })).reason, "missing_identifiers");
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ commandEpoch: 6 })).reason, "stale_session_epoch");
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ blindCoordinates: true })).reason, "blind_coordinates_forbidden");
    assert.equal(isSensitiveMobileSurface("1Password", "search"), true);
    assert.equal(isSensitiveMobileSurface("Notes", "OTP field"), true);
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ targetApp: "Bitwarden", tier: "observe-only" })).reason, "sensitive_surface_redacted");
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ actionType: "shell", tier: "observe-only" })).reason, "forbidden_privilege");
    assert.equal(evaluatePhoneAction(baseState(), baseReq({ targetApp: "BankApp", tier: "observe-only" })).reason, "unapproved_application");
    assert.deepEqual(evaluatePhoneAction(baseState(), baseReq({ actionType: "observe", targetApp: "Calendar", tier: "observe-only" })), {
      decision: "allow",
      reason: "tier1_observe_allowed",
      snapshotRequired: false,
    });
    assert.deepEqual(evaluatePhoneAction({ ...baseState(), dryRun: true }, baseReq()), {
      decision: "deny",
      reason: "dry_run_blocks_input",
      snapshotRequired: true,
    });
    assert.deepEqual(evaluatePhoneAction(baseState(), baseReq({ actionType: "send" })), {
      decision: "confirm-required",
      reason: "consequential_requires_confirmation",
      snapshotRequired: true,
    });
    assert.deepEqual(evaluatePhoneAction(baseState(), baseReq()), {
      decision: "allow",
      reason: "tier2_reversible_with_snapshot",
      snapshotRequired: true,
    });
  });

  it("rejects replay, expiry, incompatible major, and stale epoch after emergency stop", () => {
    const guard = createPhoneSessionGuard({
      sessionId: "s-1",
      deviceId: "dev-1",
      platform: "android",
      expiresAtSec: 2000,
    });
    assert.equal(guard.validateEnvelope("n-1", 1, 1000), true);
    assert.equal(guard.validateEnvelope("n-1", 1, 1001), false);
    assert.equal(guard.validateEnvelope("", 1, 1002), false);
    assert.equal(guard.validateEnvelope("n-2", 1, 2000), false);
    const nextEpoch = guard.triggerEmergencyStop();
    assert.equal(nextEpoch, 2);
    assert.equal(guard.validateEnvelope("n-3", 2, 1003), false);
    guard.resume(3000);
    assert.equal(guard.validateEnvelope("n-old", 1, 1004), false);
    assert.equal(guard.validateEnvelope("n-new", 2, 1005), true);

    const mismatch = createPhoneSessionGuard({
      sessionId: "s-2",
      deviceId: "dev-2",
      platform: "ios",
      expiresAtSec: 2000,
      protocolMajor: 9,
    });
    assert.equal(mismatch.validateEnvelope("n-x", 1, 1000), false);
  });
});
