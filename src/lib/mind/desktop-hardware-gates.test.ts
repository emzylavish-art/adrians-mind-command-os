import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DESKTOP_HARDWARE_GATES, summarizeHardwareGates } from "./desktop-hardware-gates.ts";

describe("desktop hardware gates matrix (HG-01..HG-10)", () => {
  it("tracks all 10 gates honestly with zero fake RELEASE_VERIFIED claims", () => {
    const ids = DESKTOP_HARDWARE_GATES.map((g) => g.id);
    assert.deepEqual(ids, [
      "HG-01", "HG-02", "HG-03", "HG-04", "HG-05",
      "HG-06", "HG-07", "HG-08", "HG-09", "HG-10",
    ]);
    const summary = summarizeHardwareGates();
    assert.equal(summary.total, 10);
    assert.equal(summary.unitVerified, 5);
    assert.equal(summary.blockedOffline, 0);
    assert.equal(summary.requiresHardware, 5);
    for (const gate of DESKTOP_HARDWARE_GATES) {
      assert.ok(gate.evidence.trim().length > 10, gate.id);
      if (gate.surface.includes("Windows") || gate.surface.includes("iOS") || gate.surface.includes("Android")) {
        assert.equal(gate.status, "REQUIRES_HARDWARE_DEVICE", `${gate.id} must not claim Linux pass for physical device`);
      }
    }
  });
});
