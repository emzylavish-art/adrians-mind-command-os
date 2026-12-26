import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createListenGuard, resolveListenAction } from "./listen-guard.ts";

describe("listen guard (spam / single-flight)", () => {
  it("rejects a second begin until end (no duplicate sessions)", () => {
    const g = createListenGuard();
    assert.equal(g.begin(), true);
    assert.equal(g.begin(), false);
    assert.equal(g.busy, true);
    g.end();
    assert.equal(g.begin(), true);
  });

  it("ignores stale generation end calls so superseded sessions cannot release an active lock", () => {
    const g = createListenGuard();
    assert.equal(g.begin(), true);
    const gen1 = g.generation;
    g.end(gen1);
    assert.equal(g.busy, false);
    assert.equal(g.begin(), true);
    const gen2 = g.generation;
    assert.notEqual(gen2, gen1);
    g.end(gen1);
    assert.equal(g.busy, true);
    g.end(gen2);
    assert.equal(g.busy, false);
  });

  it("start mode ignores when already active (no mid-connect toggle-stop)", () => {
    assert.equal(resolveListenAction("start", true), "ignore");
    assert.equal(resolveListenAction("start", false), "start");
    assert.equal(resolveListenAction("toggle", true), "stop");
    assert.equal(resolveListenAction("toggle", false), "start");
    assert.equal(resolveListenAction("stop", true), "stop");
    assert.equal(resolveListenAction("stop", false), "stop");
    assert.equal(resolveListenAction("unknown" as never, false), "ignore");
  });

  it("ignores non-number/NaN expectedGeneration and handles non-string modes safely", () => {
    const g = createListenGuard();
    g.end();
    assert.equal(g.busy, false);
    assert.equal(g.begin(), true);
    const gen = g.generation;
    g.end(Number.NaN);
    g.end(null as unknown as number);
    g.end(String(gen) as unknown as number);
    assert.equal(g.busy, true);
    g.end(gen);
    assert.equal(g.busy, false);

    assert.equal(resolveListenAction(null as never, true), "ignore");
    assert.equal(resolveListenAction(undefined as never, false), "ignore");
    assert.equal(resolveListenAction(123 as never, true), "ignore");
  });

  it("freezes the guard object, rejects non-integer expectedGeneration, and requires strict boolean active in resolveListenAction (cycle 668)", () => {
    const g = createListenGuard();
    assert.equal(Object.isFrozen(g), true);
    assert.equal(g.begin(), true);
    const gen = g.generation;
    g.end(gen + 0.5);
    g.end(Number.POSITIVE_INFINITY);
    assert.equal(g.busy, true);
    g.end(gen);
    assert.equal(g.busy, false);

    // Non-boolean truthy values must not be treated as active === true
    assert.equal(resolveListenAction("toggle", "false" as unknown as boolean), "start");
    assert.equal(resolveListenAction("start", {} as unknown as boolean), "start");
    assert.equal(resolveListenAction("toggle", true), "stop");
    assert.equal(resolveListenAction("start", true), "ignore");
  });
  it("rejects zero/negative/unsafe-integer expectedGeneration and supports destructured begin/end (cycle 698)", () => {
    const g = createListenGuard();
    const { begin, end } = g;
    assert.equal(begin(), true);
    const gen = g.generation;
    end(0);
    end(-1);
    end(Number.MAX_SAFE_INTEGER + 1);
    assert.equal(g.busy, true);
    end(gen);
    assert.equal(g.busy, false);
  });
});
