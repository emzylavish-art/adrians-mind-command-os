#!/usr/bin/env node
/**
 * Verifies synchronized explicit version contracts across:
 *   1. Adrian's Mind OS (`src/lib/mind/phone-control-contract.ts`)
 *   2. Android Phone Control App (`native/android/PhoneControlService/PhoneSafetyController.kt`)
 *   3. Standalone Nyx Blood gateway (`/home/antigravity/adrian-nyx-app/blood-gateway/phone_pairing.blood`, optional with --local-only)
 * Also checks update/pairing route wiring in `src/routes/api/mind/`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const localOnly = process.argv.includes("--local-only");

const EXPECTED = {
  mindOs: "2027.1.0",
  nyxGateway: "0.14.0",
  phoneControlApp: "0.1.0",
  protocolMajor: 1,
};

const failures = [];
const checked = [];

function check(label, condition, detail) {
  if (!condition) failures.push(`${label}: ${detail}`);
  else checked.push(label);
}

// 1. TypeScript contract
const tsPath = join(root, "src/lib/mind/phone-control-contract.ts");
const ts = readFileSync(tsPath, "utf8");
check("ts.mindOs", ts.includes(`mindOs: "${EXPECTED.mindOs}"`), `expected ${EXPECTED.mindOs}`);
check("ts.nyxGateway", ts.includes(`nyxGateway: "${EXPECTED.nyxGateway}"`), `expected ${EXPECTED.nyxGateway}`);
check("ts.phoneControlApp", ts.includes(`phoneControlApp: "${EXPECTED.phoneControlApp}"`), `expected ${EXPECTED.phoneControlApp}`);
check("ts.protocolMajor", ts.includes(`protocolMajor: ${EXPECTED.protocolMajor}`), `expected ${EXPECTED.protocolMajor}`);

// 2. Android Kotlin contract
const ktPath = join(root, "native/android/PhoneControlService/PhoneSafetyController.kt");
const kt = readFileSync(ktPath, "utf8");
check("kt.mindOs", kt.includes(`MIND_OS_CONTRACT_VERSION = "${EXPECTED.mindOs}"`), `expected ${EXPECTED.mindOs}`);
check("kt.nyxGateway", kt.includes(`NYX_CONTRACT_VERSION = "${EXPECTED.nyxGateway}"`), `expected ${EXPECTED.nyxGateway}`);
check("kt.phoneControlApp", kt.includes(`PHONE_APP_CONTRACT_VERSION = "${EXPECTED.phoneControlApp}"`), `expected ${EXPECTED.phoneControlApp}`);
check("kt.protocolMajor", kt.includes(`PROTOCOL_MAJOR = ${EXPECTED.protocolMajor}`), `expected ${EXPECTED.protocolMajor}`);

// 3. iOS Swift contract + XCTest & CI scheme alignment
const swiftPath = join(root, "native/ios/AdriansMindOSApp/AdrianMindOSApp/PhoneControlSafety.swift");
const swift = readFileSync(swiftPath, "utf8");
check("swift.mindOs", swift.includes(`mindOsContractVersion = "${EXPECTED.mindOs}"`), `expected ${EXPECTED.mindOs}`);
check("swift.nyxGateway", swift.includes(`nyxContractVersion = "${EXPECTED.nyxGateway}"`), `expected ${EXPECTED.nyxGateway}`);
check("swift.phoneControlApp", swift.includes(`phoneAppContractVersion = "${EXPECTED.phoneControlApp}"`), `expected ${EXPECTED.phoneControlApp}`);
check("swift.protocolMajor", swift.includes(`protocolMajor = ${EXPECTED.protocolMajor}`), `expected ${EXPECTED.protocolMajor}`);
check(
  "ios.xctest",
  existsSync(join(root, "native/ios/AdriansMindOSApp/AdrianMindOSAppTests/PhoneControlSafetyTests.swift")) &&
    readFileSync(join(root, "native/ios/AdriansMindOSApp/project.yml"), "utf8").includes("AdrianMindOSTests"),
  "missing iOS PhoneControlSafetyTests.swift or project.yml AdrianMindOSTests target",
);
check(
  "ios.ci-scheme",
  readFileSync(join(root, ".github/workflows/phone-ios-cloud-build.yml"), "utf8").includes("-scheme AdrianMindOS\n") ||
    readFileSync(join(root, ".github/workflows/phone-ios-cloud-build.yml"), "utf8").includes("-scheme AdrianMindOS \\"),
  "iOS cloud build workflow scheme must match project.yml target AdrianMindOS",
);
check(
  "android.gradle",
  existsSync(join(root, "native/android/PhoneControlService/build.gradle.kts")) &&
    existsSync(join(root, "native/android/PhoneControlService/settings.gradle.kts")),
  "missing Android PhoneControlService Gradle scaffold",
);

// 4. API route wiring
const manifestRoute = readFileSync(join(root, "src/routes/api/mind/pairing/manifest.ts"), "utf8");
check("api.manifest.contracts", manifestRoute.includes("RELEASE_VERSION_CONTRACTS"), "missing contracts export in pairing/manifest.ts");
const updateRoutePath = join(root, "src/routes/api/mind/desktop-update.ts");
check("api.desktop-update", existsSync(updateRoutePath), "missing desktop-update.ts");
check(
  "api.desktop-update.contracts",
  existsSync(updateRoutePath) && readFileSync(updateRoutePath, "utf8").includes("RELEASE_VERSION_CONTRACTS"),
  "missing RELEASE_VERSION_CONTRACTS in desktop-update.ts",
);

// 5. Sibling Blood gateway contract (skipped cleanly only when --local-only or sibling absent in CI)
const bloodPath = "/home/antigravity/adrian-nyx-app/blood-gateway/phone_pairing.blood";
if (!localOnly && existsSync(bloodPath)) {
  const blood = readFileSync(bloodPath, "utf8");
  check("blood.mindOs", blood.includes(`MIND_OS_CONTRACT_VERSION: str = "${EXPECTED.mindOs}"`), `expected ${EXPECTED.mindOs}`);
  check("blood.nyxGateway", blood.includes(`NYX_CONTRACT_VERSION: str = "${EXPECTED.nyxGateway}"`), `expected ${EXPECTED.nyxGateway}`);
  check("blood.phoneControlApp", blood.includes(`PHONE_APP_CONTRACT_VERSION: str = "${EXPECTED.phoneControlApp}"`), `expected ${EXPECTED.phoneControlApp}`);
  check("blood.protocolMajor", blood.includes(`CONTRACT_PROTOCOL_MAJOR: u64 = ${EXPECTED.protocolMajor}`), `expected ${EXPECTED.protocolMajor}`);
} else {
  checked.push("blood.skipped-local-only-or-absent");
}

if (failures.length > 0) {
  console.error("VERSION_CONTRACTS: FAIL");
  for (const f of failures) console.error("  -", f);
  process.exit(1);
}

console.log(`VERSION_CONTRACTS: PASS (${checked.length} checks; mindOs=${EXPECTED.mindOs} nyx=${EXPECTED.nyxGateway} phone=${EXPECTED.phoneControlApp} protocol=${EXPECTED.protocolMajor})`);
