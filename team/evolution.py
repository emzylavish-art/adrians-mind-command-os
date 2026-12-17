#!/usr/bin/env python3
"""Massively parallel continuous-evolution coordinator for Adrian's Mind OS.

Implements the 10-stage engineering loop on top of the existing team/ registry:
DISCOVER -> PRIORITISE -> DELEGATE -> IMPLEMENT -> INTEGRATE -> TEST -> VERIFY -> MEASURE -> LEARN -> REPEAT

Contract (matches team/manifest.json):
- Reads a single JSON object from stdin with {"task": ..., "action": ..., ...}.
- Emits a single JSON object to stdout with status, result, evidence, limitations.
- Never marks a work package completed without non-empty verification_evidence,
  independent_verified=True, and a recorded rollback_ref.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

HERE = Path(__file__).resolve().parent
TEAMS_PATH = HERE / "evolution_teams.json"
REPO_ROOT = HERE.parent
ALLOWED_CHECK_BINARIES = frozenset({"node", "npm", "npx", "python3", "git"})

REQUIRED_STAGES = (
    "DISCOVER",
    "PRIORITISE",
    "DELEGATE",
    "IMPLEMENT",
    "INTEGRATE",
    "TEST",
    "VERIFY",
    "MEASURE",
    "LEARN",
    "REPEAT",
)

MODEL_TIER_COST_PER_1K = {
    "economical": 0.0005,
    "balanced": 0.003,
    "frontier": 0.015,
}


def load_teams(path: Path = TEAMS_PATH) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema_version") != "1.0.0":
        raise ValueError("Unsupported evolution_teams.json schema_version")
    teams = data.get("teams")
    if not isinstance(teams, list) or not teams:
        raise ValueError("evolution_teams.json must declare a non-empty teams list")
    return data


def _normalize_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/").lstrip("./")
    if not cleaned:
        raise ValueError("owned_paths entries must be non-empty")
    return cleaned.rstrip("/")


def paths_conflict(left: str, right: str) -> bool:
    """Return True if two owned path prefixes or globs can overlap."""
    a = _normalize_path(left)
    b = _normalize_path(right)
    if a == b:
        return True
    a_base = a.split("*", 1)[0].rstrip("/")
    b_base = b.split("*", 1)[0].rstrip("/")
    if not a_base or not b_base:
        return True
    pa = PurePosixPath(a_base)
    pb = PurePosixPath(b_base)
    return pa == pb or pa in pb.parents or pb in pa.parents


def _select_model_tier(
    task: dict[str, Any],
    team: dict[str, Any],
    ledger: list[dict[str, Any]] | None = None,
) -> str:
    complexity = str(task.get("complexity", "medium")).lower()
    if complexity == "high" or task.get("security_sensitive") is True:
        preferred = "frontier"
    elif complexity == "low":
        preferred = "economical"
    else:
        preferred = str(team.get("default_model_tier", "balanced"))
    if preferred not in MODEL_TIER_COST_PER_1K:
        preferred = "balanced"
    if not ledger:
        return preferred
    # If empirical success rate for this (team, tier) dropped below 0.5 across >= 3 runs,
    # escalate one tier rather than wasting tokens repeating failures.
    team_id = team["id"]
    samples = [r for r in ledger if r.get("team_id") == team_id and r.get("model_tier") == preferred]
    if len(samples) >= 3:
        success_rate = sum(1 for r in samples if r.get("verified_pass") is True) / len(samples)
        if success_rate < 0.5:
            if preferred == "economical":
                return "balanced"
            if preferred == "balanced":
                return "frontier"
    return preferred


def plan_parallel_waves(
    backlog: list[dict[str, Any]],
    *,
    teams_data: dict[str, Any] | None = None,
    max_wave_agents: int = 16,
    token_budget: int | None = None,
    ledger: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Partition work packages into disjoint concurrent waves respecting DAG deps, file ownership, and budgets."""
    if not isinstance(backlog, list):
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": ["backlog must be a list of work packages."],
        }
    data = teams_data or load_teams()
    team_map = {t["id"]: t for t in data["teams"]}
    if max_wave_agents < 1:
        raise ValueError("max_wave_agents must be >= 1")

    by_id: dict[str, dict[str, Any]] = {}
    for raw in backlog:
        pkg_id = raw.get("id")
        if not isinstance(pkg_id, str) or not pkg_id.strip():
            return {
                "status": "blocked",
                "result": None,
                "evidence": ["team/evolution.py"],
                "limitations": ["Every work package must have a non-empty string id."],
            }
        if pkg_id in by_id:
            return {
                "status": "blocked",
                "result": None,
                "evidence": ["team/evolution.py"],
                "limitations": [f"Duplicate work package id: {pkg_id}"],
            }
        team_id = raw.get("team_id")
        if team_id not in team_map:
            return {
                "status": "blocked",
                "result": None,
                "evidence": ["team/evolution_teams.json"],
                "limitations": [f"Unknown team_id '{team_id}' for package '{pkg_id}'."],
            }
        owned = raw.get("owned_paths")
        if not isinstance(owned, list) or not owned or not all(isinstance(p, str) and p.strip() for p in owned):
            return {
                "status": "blocked",
                "result": None,
                "evidence": ["team/evolution.py"],
                "limitations": [f"Package '{pkg_id}' must declare non-empty owned_paths."],
            }
        by_id[pkg_id] = raw

    remaining = set(by_id.keys())
    completed: set[str] = set()
    deferred: list[dict[str, Any]] = []
    waves: list[dict[str, Any]] = []
    spent_budget_tokens = 0

    for pkg_id, pkg in by_id.items():
        for dep in pkg.get("dependencies", []):
            if dep not in by_id:
                return {
                    "status": "blocked",
                    "result": None,
                    "evidence": ["team/evolution.py"],
                    "limitations": [f"Package '{pkg_id}' depends on unknown id '{dep}'."],
                }

    # Priority descending, then smaller token cost first to maximize parallel throughput.
    def sort_key(pid: str) -> tuple[int, int, str]:
        item = by_id[pid]
        return (-int(item.get("priority", 0)), int(item.get("budget_tokens", 10_000)), pid)

    while remaining:
        ready = sorted(
            [pid for pid in remaining if all(dep in completed for dep in by_id[pid].get("dependencies", []))],
            key=sort_key,
        )
        if not ready:
            if deferred:
                deferred_ids = {d["id"] for d in deferred}
                changed = True
                while changed:
                    changed = False
                    for pid in sorted(remaining):
                        if any(dep in deferred_ids for dep in by_id[pid].get("dependencies", [])):
                            deferred.append({
                                "id": pid,
                                "reason": "dependency_deferred_by_budget",
                                "budget_tokens": int(by_id[pid].get("budget_tokens", 10_000)),
                            })
                            deferred_ids.add(pid)
                            remaining.discard(pid)
                            changed = True
                if not remaining:
                    break
            return {
                "status": "blocked",
                "result": None,
                "evidence": ["team/evolution.py"],
                "limitations": [f"Dependency cycle detected among packages: {sorted(remaining)}"],
            }

        wave_items: list[dict[str, Any]] = []
        wave_paths: list[str] = []
        team_counts: dict[str, int] = {}

        for pid in ready:
            if len(wave_items) >= max_wave_agents:
                break
            pkg = by_id[pid]
            team = team_map[pkg["team_id"]]
            if team_counts.get(team["id"], 0) >= int(team.get("max_concurrency", 1)):
                continue
            owned = [_normalize_path(p) for p in pkg["owned_paths"]]
            if any(paths_conflict(p, existing) for p in owned for existing in wave_paths):
                continue
            est_tokens = max(0, int(pkg.get("budget_tokens", 10_000)))
            if token_budget is not None and spent_budget_tokens + est_tokens > token_budget:
                deferred.append({"id": pid, "reason": "token_budget_exhausted", "budget_tokens": est_tokens})
                remaining.discard(pid)
                continue
            tier = _select_model_tier(pkg, team, ledger)
            est_cost = round((est_tokens / 1000.0) * MODEL_TIER_COST_PER_1K[tier], 6)
            wave_items.append({
                "id": pid,
                "team_id": team["id"],
                "model_tier": tier,
                "owned_paths": owned,
                "budget_tokens": est_tokens,
                "estimated_cost_usd": est_cost,
                "objective": pkg.get("objective", ""),
                "acceptance_criteria": pkg.get("acceptance_criteria", []),
                "rollback_ref": pkg.get("rollback_ref"),
            })
            wave_paths.extend(owned)
            team_counts[team["id"]] = team_counts.get(team["id"], 0) + 1
            spent_budget_tokens += est_tokens

        if not wave_items:
            if remaining and not any(d["id"] in remaining for d in deferred):
                # Budget deferral drained ready items; re-evaluate loop condition.
                continue
            break

        for item in wave_items:
            remaining.discard(item["id"])
            completed.add(item["id"])
        waves.append({
            "wave": len(waves) + 1,
            "parallel_agents": len(wave_items),
            "assignments": wave_items,
        })

    return {
        "status": "ready",
        "result": {
            "total_teams": len(data["teams"]),
            "loop_stages": list(REQUIRED_STAGES),
            "waves": waves,
            "scheduled_count": len(completed),
            "deferred": deferred,
            "total_budget_tokens": spent_budget_tokens,
        },
        "evidence": ["team/evolution.py", "team/evolution_teams.json"],
        "limitations": [
            "Planning emits conflict-free parallel waves; it does not execute model calls or merge branches.",
        ],
    }


def evaluate_completion(outcome: dict[str, Any]) -> dict[str, Any]:
    """Enforce zero-fake-pass completion: require evidence, independent verification, and rollback ref."""
    missing: list[str] = []
    if not isinstance(outcome.get("package_id"), str) or not outcome["package_id"].strip():
        missing.append("package_id")
    evidence = outcome.get("verification_evidence")
    if not isinstance(evidence, list) or not evidence or not all(isinstance(e, str) and e.strip() for e in evidence):
        missing.append("verification_evidence")
    if outcome.get("independent_verified") is not True:
        missing.append("independent_verified")
    if not isinstance(outcome.get("rollback_ref"), str) or not outcome["rollback_ref"].strip():
        missing.append("rollback_ref")
    if outcome.get("tests_passed") is not True:
        missing.append("tests_passed")
    if outcome.get("regressions", 0) != 0:
        missing.append("zero_regressions")

    accepted = len(missing) == 0
    tokens = max(0, int(outcome.get("tokens_consumed", 0)))
    cost = float(outcome.get("cost_usd", 0.0))
    return {
        "status": "ready" if accepted else "blocked",
        "result": {
            "package_id": outcome.get("package_id"),
            "accepted": accepted,
            "missing_gates": missing,
            "verified_pass": accepted,
            "tokens_consumed": tokens,
            "cost_usd": round(cost, 6),
        },
        "evidence": list(evidence) if isinstance(evidence, list) else [],
        "limitations": [] if accepted else [f"Cannot mark complete; unmet gates: {', '.join(missing)}"],
    }


def compute_learning_metrics(ledger: list[dict[str, Any]], *, alpha: float = 0.4) -> dict[str, Any]:
    """Compute per-(team, model_tier) EMA success rates, cost per verified win, and strategy ranking."""
    if not (0.0 < alpha <= 1.0):
        raise ValueError("alpha must be in (0, 1]")
    buckets: dict[tuple[str, str], dict[str, Any]] = {}
    total_tokens = 0
    total_cost = 0.0
    total_wins = 0

    for entry in ledger:
        team_id = str(entry.get("team_id", "unknown"))
        tier = str(entry.get("model_tier", "balanced"))
        won = entry.get("verified_pass") is True
        tokens = max(0, int(entry.get("tokens_consumed", 0)))
        cost = float(entry.get("cost_usd", 0.0))
        regressions = max(0, int(entry.get("regressions", 0)))
        latency_ms = max(0, int(entry.get("latency_ms", 0)))

        total_tokens += tokens
        total_cost += cost
        if won:
            total_wins += 1

        key = (team_id, tier)
        b = buckets.setdefault(key, {
            "team_id": team_id,
            "model_tier": tier,
            "runs": 0,
            "wins": 0,
            "regressions": 0,
            "tokens": 0,
            "cost_usd": 0.0,
            "latency_ms_sum": 0,
            "ema_success": None,
        })
        b["runs"] += 1
        if won:
            b["wins"] += 1
        b["regressions"] += regressions
        b["tokens"] += tokens
        b["cost_usd"] += cost
        b["latency_ms_sum"] += latency_ms
        obs = 1.0 if won and regressions == 0 else 0.0
        b["ema_success"] = obs if b["ema_success"] is None else (alpha * obs + (1.0 - alpha) * b["ema_success"])

    rows = []
    for b in buckets.values():
        cost_per_win = round(b["cost_usd"] / b["wins"], 6) if b["wins"] > 0 else None
        avg_latency = round(b["latency_ms_sum"] / b["runs"], 2) if b["runs"] > 0 else 0.0
        ema = round(float(b["ema_success"] or 0.0), 4)
        rows.append({
            "team_id": b["team_id"],
            "model_tier": b["model_tier"],
            "runs": b["runs"],
            "wins": b["wins"],
            "regressions": b["regressions"],
            "tokens": b["tokens"],
            "cost_usd": round(b["cost_usd"], 6),
            "cost_per_verified_win_usd": cost_per_win,
            "avg_latency_ms": avg_latency,
            "ema_success": ema,
            "recommended": ema >= 0.6 and b["regressions"] == 0,
        })
    rows.sort(key=lambda r: (-r["ema_success"], r["regressions"], r["cost_per_verified_win_usd"] or float("inf")))

    return {
        "status": "ready",
        "result": {
            "total_runs": len(ledger),
            "total_verified_wins": total_wins,
            "total_tokens": total_tokens,
            "total_cost_usd": round(total_cost, 6),
            "cost_per_verified_win_usd": round(total_cost / total_wins, 6) if total_wins > 0 else None,
            "strategies": rows,
        },
        "evidence": ["team/evolution.py"],
        "limitations": ["Scores reflect only the supplied verified outcome ledger."],
    }


def load_ledger(ledger_path: Path) -> list[dict[str, Any]]:
    """Read newline-delimited JSON outcome records from disk (missing file returns empty list)."""
    if not ledger_path.exists():
        return []
    entries: list[dict[str, Any]] = []
    for line in ledger_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if raw:
            entries.append(json.loads(raw))
    return entries


def _append_ledger(ledger_path: Path, entry: dict[str, Any]) -> None:
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    existing = ledger_path.read_text(encoding="utf-8") if ledger_path.exists() else ""
    line = json.dumps(entry, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=str(ledger_path.parent), prefix=".ledger-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(existing)
            handle.write(line)
        os.replace(tmp_name, ledger_path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def execute_verification_check(
    package_id: str,
    team_id: str,
    model_tier: str,
    command: list[str],
    *,
    cwd: Path = REPO_ROOT,
    timeout_s: float = 60.0,
    rollback_ref: str = "",
    ledger_path: Path | None = None,
    teams_data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run an allowlisted repo verification command (never shell=True) and record real telemetry."""
    if not isinstance(package_id, str) or not package_id.strip():
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": ["package_id must be a non-empty string."],
        }
    data = teams_data or load_teams()
    if team_id not in {t["id"] for t in data["teams"]}:
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution_teams.json"],
            "limitations": [f"Unknown team_id: {team_id}"],
        }
    if model_tier not in MODEL_TIER_COST_PER_1K:
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": [f"Unknown model_tier: {model_tier}"],
        }
    if not isinstance(command, list) or not command or not all(isinstance(arg, str) and arg for arg in command):
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": ["command must be a non-empty argv list of strings."],
        }
    binary = Path(command[0]).name
    if command[0] != binary or binary not in ALLOWED_CHECK_BINARIES:
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": [f"Binary '{command[0]}' is not in the evolution check allowlist."],
        }
    if not isinstance(rollback_ref, str) or not rollback_ref.strip():
        return {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": ["rollback_ref is required before recording a verification check."],
        }
    resolved_cwd = cwd.resolve()
    bounded_timeout = max(0.5, min(300.0, float(timeout_s)))

    start = time.monotonic()
    timed_out = False
    try:
        proc = subprocess.run(
            command,
            cwd=str(resolved_cwd),
            shell=False,
            capture_output=True,
            text=True,
            timeout=bounded_timeout,
            check=False,
        )
        exit_code = proc.returncode
        combined_output = (proc.stdout or "") + "\n" + (proc.stderr or "")
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        exit_code = -1
        out_part = exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        err_part = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        combined_output = out_part + "\n" + err_part
    latency_ms = int(round((time.monotonic() - start) * 1000))
    output_sha256 = hashlib.sha256(combined_output.encode("utf-8")).hexdigest()
    passed = (not timed_out) and exit_code == 0

    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "package_id": package_id.strip(),
        "team_id": team_id,
        "model_tier": model_tier,
        "command": command,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "latency_ms": latency_ms,
        "output_sha256": output_sha256,
        "tests_passed": passed,
        "independent_verified": passed,
        "verified_pass": passed,
        "regressions": 0 if passed else 1,
        "rollback_ref": rollback_ref.strip(),
        "tokens_consumed": 0,
        "cost_usd": 0.0,
    }
    if ledger_path is not None:
        _append_ledger(ledger_path, entry)

    return {
        "status": "ready" if passed else "blocked",
        "result": entry,
        "evidence": [f"sha256:{output_sha256[:16]}", f"exit:{exit_code}"],
        "limitations": [] if passed else [
            "Verification command timed out." if timed_out else f"Verification command exited with code {exit_code}."
        ],
    }


def main() -> int:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError as exc:
        print(json.dumps({
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": [f"Invalid JSON input: {exc}"],
        }))
        return 1

    action = payload.get("action", "plan")
    if action == "plan":
        ledger = payload.get("ledger")
        if ledger is None and payload.get("ledger_path"):
            ledger = load_ledger(Path(str(payload["ledger_path"])))
        out = plan_parallel_waves(
            payload.get("backlog", []),
            max_wave_agents=int(payload.get("max_wave_agents", 16)),
            token_budget=payload.get("token_budget"),
            ledger=ledger,
        )
    elif action == "verify":
        out = evaluate_completion(payload.get("outcome", {}))
    elif action == "metrics":
        ledger = payload.get("ledger")
        if ledger is None and payload.get("ledger_path"):
            ledger = load_ledger(Path(str(payload["ledger_path"])))
        out = compute_learning_metrics(ledger or [])
    elif action == "run_check":
        lp = Path(str(payload["ledger_path"])) if payload.get("ledger_path") else None
        out = execute_verification_check(
            str(payload.get("package_id", "")),
            str(payload.get("team_id", "")),
            str(payload.get("model_tier", "balanced")),
            payload.get("command", []),
            timeout_s=float(payload.get("timeout_s", 60.0)),
            rollback_ref=str(payload.get("rollback_ref", "")),
            ledger_path=lp,
        )
    else:
        out = {
            "status": "blocked",
            "result": None,
            "evidence": ["team/evolution.py"],
            "limitations": [f"Unsupported action: {action}"],
        }
    print(json.dumps(out))
    return 0 if out["status"] == "ready" else 1


if __name__ == "__main__":
    raise SystemExit(main())
