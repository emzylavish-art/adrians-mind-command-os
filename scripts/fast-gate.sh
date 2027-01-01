#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NYX_GW="/home/antigravity/adrian-nyx-app/blood-gateway"
BASE_SHA="41dffde0ad16625efea19889059bbf349ad369cc"

TESTS=""
DO_BUILD=0
DO_STAGED=0
DO_BASE=0
DO_BLOOD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tests)
      TESTS="${2:-}"
      shift 2
      ;;
    --build)
      DO_BUILD=1
      shift
      ;;
    --staged)
      DO_STAGED=1
      shift
      ;;
    --base)
      DO_BASE=1
      shift
      ;;
    --blood)
      DO_BLOOD=1
      shift
      ;;
    *)
      echo "Unknown flag: $1" >&2
      exit 2
      ;;
  esac
done

cd "$REPO_ROOT"

if [[ -n "$TESTS" ]]; then
  # shellcheck disable=SC2086
  if ! node --experimental-strip-types --test $TESTS >/tmp/fast-gate-tests.log 2>&1; then
    echo "TESTS: FAIL"
    grep -E "^(not ok|✖|# (tests|pass|fail)|Error|AssertionError)" /tmp/fast-gate-tests.log | head -20 || tail -20 /tmp/fast-gate-tests.log
    exit 1
  fi
  echo "TESTS: PASS ($(grep -E '^# (tests|pass|fail)' /tmp/fast-gate-tests.log | tr '\n' ' ' | sed 's/  */ /g'))"
fi

if ! node scripts/css-parse-check.mjs >/tmp/fast-gate-css-parse.log 2>&1; then
  echo "CSS_PARSE: FAIL"
  tail -10 /tmp/fast-gate-css-parse.log
  exit 1
fi
echo "CSS_PARSE: $(tail -1 /tmp/fast-gate-css-parse.log)"

npm run visual:css >/tmp/fast-gate-css.log 2>&1 || true
if ! grep -q "0 errors" /tmp/fast-gate-css.log; then
  echo "VISUAL_CSS: FAIL"
  tail -15 /tmp/fast-gate-css.log
  exit 1
fi
echo "VISUAL_CSS: $(grep -E 'problems \(|0 errors' /tmp/fast-gate-css.log | tail -1)"

if ! npm run typecheck >/tmp/fast-gate-tc.log 2>&1; then
  echo "TYPECHECK: FAIL"
  tail -20 /tmp/fast-gate-tc.log
  exit 1
fi
echo "TYPECHECK: PASS"

npm run check:architecture >/tmp/fast-gate-arch.log 2>&1 || true
node -e '
const fs = require("node:fs");
const raw = fs.readFileSync("/tmp/fast-gate-arch.log", "utf8");
const start = raw.indexOf("{");
if (start === -1) { console.error("ARCH: FAIL (no JSON output)"); process.exit(1); }
const data = JSON.parse(raw.slice(start));
const metrics = data.metrics || data.files || {};
const c = metrics["src/components/mind/command-app.tsx"];
const p = metrics["src/components/mind/chat-pane.tsx"];
if (!c || !p) {
  console.error("ARCH: FAIL (missing command-app.tsx or chat-pane.tsx metrics)");
  process.exit(1);
}
console.log(`ARCH: command-app(hooks=${c.stateHooks},eff=${c.effects},refs=${c.refs},deps=${c.runtimeDependencyCount}) chat-pane(deps=${p.runtimeDependencyCount})`);
if (c.stateHooks > 191 || c.effects > 61 || c.refs > 93 || c.runtimeDependencyCount > 213 || p.runtimeDependencyCount > 28) {
  console.error("ARCH: FAIL (ceiling exceeded)");
  process.exit(1);
}
'

if [[ "$DO_BUILD" -eq 1 ]]; then
  if ! npm run build >/tmp/fast-gate-build.log 2>&1; then
    echo "BUILD: FAIL"
    tail -25 /tmp/fast-gate-build.log
    exit 1
  fi
  echo "BUILD: PASS ($(grep -E 'built in' /tmp/fast-gate-build.log | tail -1 || echo 'ok'))"
  if [[ -d .vercel/output/static/assets ]]; then
    echo "TOP_JS_CHUNKS:"
    find .vercel/output/static/assets -maxdepth 1 -name '*.js' -printf '%s %f\n' | sort -rn | head -10 | awk '{printf "  %7.1f KB  %s\n", $1/1024, $2}'
  fi
fi

if [[ "$DO_BLOOD" -eq 1 ]]; then
  export PATH="$HOME/.blood/bin:$PATH"
  if [[ ! -d "$NYX_GW" ]]; then
    echo "BLOOD: SKIP (missing $NYX_GW)"
  else
    (
      cd "$NYX_GW" \
        && blood check >/tmp/fast-gate-blood.log 2>&1 \
        && blood test >>/tmp/fast-gate-blood.log 2>&1 \
        && blood lint >>/tmp/fast-gate-blood.log 2>&1 \
        && blood build >>/tmp/fast-gate-blood.log 2>&1 \
        && ./nyx_gateway --self-check >>/tmp/fast-gate-blood.log 2>&1
    ) || {
      echo "BLOOD: FAIL"
      tail -25 /tmp/fast-gate-blood.log
      exit 1
    }
    echo "BLOOD: PASS ($(grep -E 'passed|self-check|ok: built|0 warnings' /tmp/fast-gate-blood.log | tr '\n' ' ' | sed 's/  */ /g'))"
  fi
fi

if [[ "$DO_STAGED" -eq 1 ]]; then
  if ! node scripts/apex-guard.mjs --staged >/tmp/fast-gate-apex-staged.log 2>&1; then
    echo "APEX_STAGED: FAIL"
    tail -20 /tmp/fast-gate-apex-staged.log
    exit 1
  fi
  echo "APEX_STAGED: PASS ($(grep -E 'APEX.*PASS|Validated|records' /tmp/fast-gate-apex-staged.log | tail -1 || tail -1 /tmp/fast-gate-apex-staged.log))"
  if ! npm run apex:skill:check >/tmp/fast-gate-skill.log 2>&1; then
    echo "APEX_SKILL: FAIL"
    tail -15 /tmp/fast-gate-skill.log
    exit 1
  fi
  echo "APEX_SKILL: $(tail -1 /tmp/fast-gate-skill.log)"
fi

if [[ "$DO_BASE" -eq 1 ]]; then
  if ! node scripts/apex-guard.mjs --base "$BASE_SHA" >/tmp/fast-gate-apex-base.log 2>&1; then
    echo "APEX_BASE: FAIL"
    tail -20 /tmp/fast-gate-apex-base.log
    exit 1
  fi
  echo "APEX_BASE: PASS ($(tail -1 /tmp/fast-gate-apex-base.log))"
fi
