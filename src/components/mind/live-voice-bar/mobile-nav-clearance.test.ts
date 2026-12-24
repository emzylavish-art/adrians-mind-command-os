import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MOBILE_NAV_CLEARANCE_VAR,
  attachMobileNavClearance,
  computeMobileNavClearancePx,
  type MobileNavClearanceEnv,
  type MobileNavMediaQueryLike,
} from "./mobile-nav-clearance.ts";

describe("mobile-nav-clearance guards", () => {
  it("computes clearance px accurately and guards non-finite or off-screen values", () => {
    assert.equal(computeMobileNavClearancePx(800, 740, 720), 88);
    assert.equal(computeMobileNavClearancePx(800, 740, null), 68);
    assert.equal(computeMobileNavClearancePx(800, 820, 830), 0);
    assert.equal(computeMobileNavClearancePx(Number.NaN, 740, 720), 0);
    assert.equal(computeMobileNavClearancePx(800, Number.POSITIVE_INFINITY, 720), 0);
    assert.equal(computeMobileNavClearancePx(800, 740, Number.NaN), 68);
  });

  it("handles null/SSR env and missing matchMedia cleanly", () => {
    const cleanupNull = attachMobileNavClearance(null);
    cleanupNull();

    const removed: string[] = [];
    const envNoMq: MobileNavClearanceEnv = {
      rootStyle: {
        setProperty: () => {
          throw new Error("should not setProperty without matchMedia");
        },
        removeProperty: (k) => removed.push(k),
      },
      querySelector: () => null,
      getInnerHeight: () => 800,
      matchMedia: undefined,
      addResizeListener: () => {},
      removeResizeListener: () => {},
    };
    const cleanup = attachMobileNavClearance(envNoMq);
    assert.deepEqual(removed, [MOBILE_NAV_CLEARANCE_VAR]);
    cleanup();
    assert.deepEqual(removed, [MOBILE_NAV_CLEARANCE_VAR, MOBILE_NAV_CLEARANCE_VAR]);
  });

  it("supports legacy MediaQueryList.addListener/removeListener, missing ResizeObserver, and clears property when nav is absent or desktop", () => {
    const props = new Map<string, string>();
    let mqListener: (() => void) | null = null;
    let resizeListener: (() => void) | null = null;
    let hasNav = true;

    const mq: MobileNavMediaQueryLike = {
      matches: true,
      addListener: (fn) => {
        mqListener = fn;
      },
      removeListener: (fn) => {
        if (mqListener === fn) mqListener = null;
      },
    };

    const env: MobileNavClearanceEnv = {
      rootStyle: {
        setProperty: (k, v) => props.set(k, v),
        removeProperty: (k) => {
          props.delete(k);
        },
      },
      querySelector: (sel) => {
        if (!hasNav || sel !== 'nav[aria-label="Primary"]') return null;
        return {
          getBoundingClientRect: () => ({ top: 740 }),
          querySelector: () => ({ getBoundingClientRect: () => ({ top: 724 }) }),
        };
      },
      getInnerHeight: () => 800,
      matchMedia: () => mq,
      addResizeListener: (fn) => {
        resizeListener = fn;
      },
      removeResizeListener: (fn) => {
        if (resizeListener === fn) resizeListener = null;
      },
      createResizeObserver: undefined,
    };

    const cleanup = attachMobileNavClearance(env);
    assert.equal(props.get(MOBILE_NAV_CLEARANCE_VAR), "84px");

    // Nav disappears -> stale clearance must be removed
    hasNav = false;
    resizeListener?.();
    assert.equal(props.has(MOBILE_NAV_CLEARANCE_VAR), false);

    // Nav returns
    hasNav = true;
    resizeListener?.();
    assert.equal(props.get(MOBILE_NAV_CLEARANCE_VAR), "84px");

    // Desktop breakpoint -> clearance removed
    mq.matches = false;
    mqListener?.();
    assert.equal(props.has(MOBILE_NAV_CLEARANCE_VAR), false);

    // Cleanup removes listeners and clears property
    mq.matches = true;
    mqListener?.();
    assert.equal(props.get(MOBILE_NAV_CLEARANCE_VAR), "84px");
    cleanup();
    assert.equal(props.has(MOBILE_NAV_CLEARANCE_VAR), false);
    assert.equal(mqListener, null);
    assert.equal(resizeListener, null);
  });

  it("observes nav & new-chat button with ResizeObserver and disconnects on cleanup", () => {
    const observed: unknown[] = [];
    let disconnected = false;
    const props = new Map<string, string>();
    const plusEl = { getBoundingClientRect: () => ({ top: 710 }) };
    const navEl = {
      getBoundingClientRect: () => ({ top: 740 }),
      querySelector: () => plusEl,
    };

    const cleanup = attachMobileNavClearance({
      rootStyle: {
        setProperty: (k, v) => props.set(k, v),
        removeProperty: (k) => {
          props.delete(k);
        },
      },
      querySelector: () => navEl,
      getInnerHeight: () => 800,
      matchMedia: () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addResizeListener: () => {},
      removeResizeListener: () => {},
      createResizeObserver: () => ({
        observe: (t) => observed.push(t),
        disconnect: () => {
          disconnected = true;
        },
      }),
    });

    assert.equal(props.get(MOBILE_NAV_CLEARANCE_VAR), "98px");
    assert.deepEqual(observed, [navEl, plusEl]);
    cleanup();
    assert.equal(disconnected, true);
    assert.equal(props.has(MOBILE_NAV_CLEARANCE_VAR), false);
  });
});
