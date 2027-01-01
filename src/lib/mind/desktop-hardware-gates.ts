/**
 * Honest HG-01..HG-10 desktop, vault, Blood, and mobile hardware-gate verification matrix.
 * Linux-verifiable software gates are marked `UNIT_VERIFIED`.
 * Real Windows, iOS Safari, and Android Chrome checks stay honestly `REQUIRES_HARDWARE_DEVICE`.
 */

export type HardwareGateStatus = "UNIT_VERIFIED" | "REQUIRES_HARDWARE_DEVICE" | "BLOCKED_OFFLINE_REGISTRY";

export type HardwareGate = {
  id: `HG-${string}`;
  surface: string;
  check: string;
  status: HardwareGateStatus;
  evidence: string;
};

export const DESKTOP_HARDWARE_GATES: readonly HardwareGate[] = [
  {
    id: "HG-01",
    surface: "handy-cli.c",
    check: "WAV magic, 64 MiB cap, 8-channel cap, bounds checks compile cleanly",
    status: "UNIT_VERIFIED",
    evidence: "gcc -Wall -Wextra -fsyntax-only passes with stub windows.h; real MSVC/MinGW Windows link still required.",
  },
  {
    id: "HG-02",
    surface: "Desktop companion JS suites",
    check: "dictation-companion, failover, relay, runtime, windows-acceptance unit tests",
    status: "UNIT_VERIFIED",
    evidence: "19/19 node --test pass on Linux.",
  },
  {
    id: "HG-03",
    surface: "Rust ProviderBrainVault memory scrub & permissions",
    check: "Volatile zeroization (ZeroizingKey/ZeroizingBytes) & Unix 0700/0600 permissions",
    status: "UNIT_VERIFIED",
    evidence: "native/desktop/ProviderBrainVault/src/scrub.rs passes rustc --edition 2021 --test offline.",
  },
  {
    id: "HG-04",
    surface: "Rust ProviderBrainVault full crate build",
    check: "cargo test with aes-gcm, keyring, OS keychain/DPAPI integration",
    status: "UNIT_VERIFIED",
    evidence: "Full cargo test (7/7 passed, 0 warnings) & cargo build passed on Linux with pkg-config/libdbus-1-dev; live Windows/macOS keyring/DPAPI integration remains under HG-06.",
  },
  {
    id: "HG-05",
    surface: "Blood 0.0.28 nyx_gateway",
    check: "SignedRequest, SSE redaction, free-first router, QuotaLedger, 3-tier safety, phone pairing",
    status: "UNIT_VERIFIED",
    evidence: "29/29 blood test pass, 0 warnings/errors, native Linux binary --self-check ok & --version-contract verified.",
  },
  {
    id: "HG-06",
    surface: "Windows native controller & installer",
    check: "pywin32 ACLs, <500ms consent overlay, watchdog recovery, NSIS installer, experimental Blood Windows build",
    status: "REQUIRES_HARDWARE_DEVICE",
    evidence: "Must run on real Windows 10/11 hardware.",
  },
  {
    id: "HG-07",
    surface: "iOS Safari mobile mic & Hold-to-Queue",
    check: "audio/mp4 MIME capture, AudioContext resume inside tap, 44x44 touch targets, 380ms hold gesture",
    status: "REQUIRES_HARDWARE_DEVICE",
    evidence: "Headless Linux emulation cannot validate iOS Safari audio hardware or haptics.",
  },
  {
    id: "HG-08",
    surface: "Android Chrome mobile mic & Hold-to-Queue",
    check: "audio/webm opus capture, permission errors, vibration haptic, 390x844 safe-area layout",
    status: "REQUIRES_HARDWARE_DEVICE",
    evidence: "Must be verified on physical Android Chrome device.",
  },
  {
    id: "HG-09",
    surface: "Android Phone Control AccessibilityService",
    check: "No-root AccessibilityService grant, password node redaction, local emergency stop, real taps",
    status: "REQUIRES_HARDWARE_DEVICE",
    evidence: "Kotlin scaffold committed under native/android/PhoneControlService/; requires Android SDK build & physical phone.",
  },
  {
    id: "HG-10",
    surface: "iOS Companion cloud build & sideload",
    check: "macOS GitHub Actions XcodeGen build, Apple Developer signing, Developer Mode sideload",
    status: "REQUIRES_HARDWARE_DEVICE",
    evidence: "Manual workflow committed at .github/workflows/phone-ios-cloud-build.yml; requires macOS runner execution & Apple signing.",
  },
];

export function summarizeHardwareGates(gates: readonly HardwareGate[] = DESKTOP_HARDWARE_GATES) {
  return {
    total: gates.length,
    unitVerified: gates.filter((g) => g.status === "UNIT_VERIFIED").length,
    requiresHardware: gates.filter((g) => g.status === "REQUIRES_HARDWARE_DEVICE").length,
    blockedOffline: gates.filter((g) => g.status === "BLOCKED_OFFLINE_REGISTRY").length,
  };
}
