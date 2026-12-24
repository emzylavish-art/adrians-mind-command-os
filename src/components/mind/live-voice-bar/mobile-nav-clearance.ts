export const MOBILE_NAV_CLEARANCE_VAR = "--spv-f1-clearance";
export const MOBILE_NAV_CLEARANCE_QUERY = "(max-width: 767.98px)";

/**
 * Computes the vertical clearance (in integer px) needed above the mobile
 * bottom navigation bar and its floating "New chat" button.
 * Returns 0 for non-finite inputs or when the nav is below the viewport.
 */
export function computeMobileNavClearancePx(
  innerHeight: number,
  navTop: number,
  plusTop?: number | null,
  paddingPx = 8,
): number {
  if (!Number.isFinite(innerHeight) || !Number.isFinite(navTop)) return 0;
  const effectivePlusTop =
    typeof plusTop === "number" && Number.isFinite(plusTop) ? plusTop : navTop;
  const pad = typeof paddingPx === "number" && Number.isFinite(paddingPx) ? paddingPx : 8;
  const obstruct = Math.min(navTop, effectivePlusTop);
  return Math.max(0, Math.ceil(innerHeight - obstruct + pad));
}

export type MobileNavMediaQueryLike = {
  matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
};

export type MobileNavRectElementLike = {
  getBoundingClientRect: () => { top: number };
  querySelector?: (selector: string) => MobileNavRectElementLike | null;
};

export type MobileNavResizeObserverLike = {
  observe: (target: unknown) => void;
  disconnect: () => void;
};

export type MobileNavClearanceEnv = {
  rootStyle: {
    setProperty: (name: string, value: string) => void;
    removeProperty: (name: string) => void;
  };
  querySelector: (selector: string) => MobileNavRectElementLike | null;
  getInnerHeight: () => number;
  matchMedia?: (query: string) => MobileNavMediaQueryLike | null;
  addResizeListener: (listener: () => void) => void;
  removeResizeListener: (listener: () => void) => void;
  createResizeObserver?: (callback: () => void) => MobileNavResizeObserverLike;
};

function defaultBrowserEnv(): MobileNavClearanceEnv | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const root = document.documentElement;
  if (!root || !root.style) return null;
  return {
    rootStyle: root.style,
    querySelector: (sel) => document.querySelector(sel) as MobileNavRectElementLike | null,
    getInnerHeight: () => window.innerHeight,
    matchMedia:
      typeof window.matchMedia === "function"
        ? (q) => window.matchMedia(q) as unknown as MobileNavMediaQueryLike
        : undefined,
    addResizeListener: (fn) => window.addEventListener("resize", fn),
    removeResizeListener: (fn) => window.removeEventListener("resize", fn),
    createResizeObserver:
      typeof ResizeObserver === "function"
        ? (cb) => new ResizeObserver(cb) as unknown as MobileNavResizeObserverLike
        : undefined,
  };
}

/**
 * Keeps `--spv-f1-clearance` synced to the mobile primary nav height.
 * Safe in SSR, test DOMs without `matchMedia` / `ResizeObserver`, and older
 * WebViews that only support `MediaQueryList.addListener`.
 */
export function attachMobileNavClearance(envOverride?: MobileNavClearanceEnv | null): () => void {
  const env = envOverride === undefined ? defaultBrowserEnv() : envOverride;
  if (!env) return () => {};

  const mq = env.matchMedia ? env.matchMedia(MOBILE_NAV_CLEARANCE_QUERY) : null;
  if (!mq) {
    env.rootStyle.removeProperty(MOBILE_NAV_CLEARANCE_VAR);
    return () => {
      env.rootStyle.removeProperty(MOBILE_NAV_CLEARANCE_VAR);
    };
  }

  const apply = () => {
    if (!mq.matches) {
      env.rootStyle.removeProperty(MOBILE_NAV_CLEARANCE_VAR);
      return;
    }
    const nav = env.querySelector('nav[aria-label="Primary"]');
    if (!nav) {
      env.rootStyle.removeProperty(MOBILE_NAV_CLEARANCE_VAR);
      return;
    }
    const plus = nav.querySelector?.('button[aria-label="New chat"]') ?? null;
    const navTop = nav.getBoundingClientRect().top;
    const plusTop = plus ? plus.getBoundingClientRect().top : navTop;
    const px = computeMobileNavClearancePx(env.getInnerHeight(), navTop, plusTop);
    env.rootStyle.setProperty(MOBILE_NAV_CLEARANCE_VAR, `${px}px`);
  };

  apply();

  let ro: MobileNavResizeObserverLike | null = null;
  if (env.createResizeObserver) {
    try {
      ro = env.createResizeObserver(apply);
      const nav = env.querySelector('nav[aria-label="Primary"]');
      if (nav) ro.observe(nav);
      const plus = nav?.querySelector?.('button[aria-label="New chat"]') ?? null;
      if (plus) ro.observe(plus);
    } catch {
      ro = null;
    }
  }

  env.addResizeListener(apply);
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", apply);
  } else if (typeof mq.addListener === "function") {
    mq.addListener(apply);
  }

  return () => {
    try {
      ro?.disconnect();
    } catch {
      // ignore disconnect errors during teardown
    }
    env.removeResizeListener(apply);
    if (typeof mq.removeEventListener === "function") {
      mq.removeEventListener("change", apply);
    } else if (typeof mq.removeListener === "function") {
      mq.removeListener(apply);
    }
    env.rootStyle.removeProperty(MOBILE_NAV_CLEARANCE_VAR);
  };
}
