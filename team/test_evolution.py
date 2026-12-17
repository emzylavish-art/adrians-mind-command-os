import tempfile
from pathlib import Path
import json
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import evolution  # noqa: E402


class EvolutionCoordinatorTests(unittest.TestCase):
    def test_registry_declares_all_16_teams_with_real_agent_specs(self):
        data = evolution.load_teams()
        self.assertEqual(len(data["teams"]), 16)
        root = HERE.parent
        for team in data["teams"]:
            self.assertTrue(team["agent_specs"])
            for spec in team["agent_specs"]:
                self.assertTrue((root / spec).is_file(), f"Missing agent spec: {spec}")

    def test_disjoint_packages_run_in_same_wave_and_conflicts_serialize(self):
        backlog = [
            {"id": "a", "team_id": "frontend-ux", "owned_paths": ["src/routes/research.tsx"], "priority": 10},
            {"id": "b", "team_id": "backend-infrastructure", "owned_paths": ["src/routes/api/mind/receipts.ts"], "priority": 10},
            {"id": "c", "team_id": "frontend-ux", "owned_paths": ["src/routes/research.tsx"], "priority": 8},
            {"id": "d", "team_id": "database-data-intelligence", "owned_paths": ["src/lib/db.ts"], "dependencies": ["a"], "priority": 9},
        ]
        planned = evolution.plan_parallel_waves(backlog)
        self.assertEqual(planned["status"], "ready")
        waves = planned["result"]["waves"]
        wave1_ids = {item["id"] for item in waves[0]["assignments"]}
        self.assertEqual(wave1_ids, {"a", "b"})
        self.assertNotIn("c", wave1_ids)
        self.assertNotIn("d", wave1_ids)
        self.assertEqual(planned["result"]["scheduled_count"], 4)

    def test_dependency_cycle_and_unknown_team_fail_closed(self):
        cycle = evolution.plan_parallel_waves([
            {"id": "x", "team_id": "security-engineering", "owned_paths": ["src/lib/auth/a.ts"], "dependencies": ["y"]},
            {"id": "y", "team_id": "security-engineering", "owned_paths": ["src/lib/auth/b.ts"], "dependencies": ["x"]},
        ])
        self.assertEqual(cycle["status"], "blocked")
        unknown = evolution.plan_parallel_waves([
            {"id": "z", "team_id": "nonexistent-team", "owned_paths": ["src/a.ts"]},
        ])
        self.assertEqual(unknown["status"], "blocked")

    def test_token_budget_defers_excess_packages_and_escalates_failing_tiers(self):
        ledger = [
            {"team_id": "performance-optimisation", "model_tier": "economical", "verified_pass": False},
            {"team_id": "performance-optimisation", "model_tier": "economical", "verified_pass": False},
            {"team_id": "performance-optimisation", "model_tier": "economical", "verified_pass": False},
        ]
        planned = evolution.plan_parallel_waves(
            [
                {"id": "p1", "team_id": "performance-optimisation", "owned_paths": ["scripts/profile-a.mjs"], "complexity": "low", "budget_tokens": 5000, "priority": 10},
                {"id": "p2", "team_id": "backend-infrastructure", "owned_paths": ["src/routes/api/a.ts"], "budget_tokens": 8000, "priority": 1},
            ],
            token_budget=6000,
            ledger=ledger,
        )
        self.assertEqual(planned["status"], "ready")
        self.assertEqual(planned["result"]["waves"][0]["assignments"][0]["model_tier"], "balanced")
        self.assertEqual(planned["result"]["deferred"][0]["id"], "p2")

    def test_budget_deferred_parent_defers_dependent_child_instead_of_cycle(self):
        planned = evolution.plan_parallel_waves(
            [
                {"id": "parent", "team_id": "backend-infrastructure", "owned_paths": ["src/routes/api/parent.ts"], "budget_tokens": 9000, "priority": 10},
                {"id": "child", "team_id": "backend-infrastructure", "owned_paths": ["src/routes/api/child.ts"], "dependencies": ["parent"], "budget_tokens": 1000, "priority": 9},
            ],
            token_budget=5000,
        )
        self.assertEqual(planned["status"], "ready")
        reasons = {item["id"]: item["reason"] for item in planned["result"]["deferred"]}
        self.assertEqual(reasons["parent"], "token_budget_exhausted")
        self.assertEqual(reasons["child"], "dependency_deferred_by_budget")

    def test_evaluate_completion_blocks_unverified_or_regressing_outcomes(self):
        blocked = evolution.evaluate_completion({
            "package_id": "p1",
            "verification_evidence": [],
            "independent_verified": False,
            "tests_passed": True,
            "regressions": 1,
            "rollback_ref": "",
        })
        self.assertEqual(blocked["status"], "blocked")
        self.assertFalse(blocked["result"]["accepted"])
        self.assertIn("verification_evidence", blocked["result"]["missing_gates"])
        self.assertIn("independent_verified", blocked["result"]["missing_gates"])
        self.assertIn("rollback_ref", blocked["result"]["missing_gates"])
        self.assertIn("zero_regressions", blocked["result"]["missing_gates"])

        ok = evolution.evaluate_completion({
            "package_id": "p1",
            "verification_evidence": ["node --test 23/23 pass"],
            "independent_verified": True,
            "tests_passed": True,
            "regressions": 0,
            "rollback_ref": "ac1d4691",
            "tokens_consumed": 4200,
            "cost_usd": 0.012,
        })
        self.assertEqual(ok["status"], "ready")
        self.assertTrue(ok["result"]["accepted"])

    def test_learning_metrics_rank_strategies_and_flag_regressions(self):
        metrics = evolution.compute_learning_metrics([
            {"team_id": "security-engineering", "model_tier": "frontier", "verified_pass": True, "regressions": 0, "tokens_consumed": 4000, "cost_usd": 0.06, "latency_ms": 1200},
            {"team_id": "frontend-ux", "model_tier": "economical", "verified_pass": True, "regressions": 1, "tokens_consumed": 1000, "cost_usd": 0.005, "latency_ms": 500},
        ])
        self.assertEqual(metrics["status"], "ready")
        strategies = metrics["result"]["strategies"]
        self.assertEqual(strategies[0]["team_id"], "security-engineering")
        self.assertTrue(strategies[0]["recommended"])
        self.assertFalse(strategies[1]["recommended"])

    def test_cli_json_stdin_stdout_contract(self):
        proc = subprocess.run(
            [sys.executable, str(HERE / "evolution.py")],
            input=json.dumps({
                "task": "plan wave",
                "action": "plan",
                "backlog": [{"id": "pkg-1", "team_id": "reliability-engineering", "owned_paths": ["src/lib/mind/turn-recovery.ts"]}],
            }),
            text=True,
            capture_output=True,
            check=True,
        )
        out = json.loads(proc.stdout)
        self.assertEqual(out["status"], "ready")
        self.assertEqual(out["result"]["scheduled_count"], 1)

    def test_execute_verification_check_refuses_non_allowlisted_binary_and_records_real_pass_and_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger_file = Path(tmp) / "ledger.jsonl"
            blocked = evolution.execute_verification_check(
                "pkg-bad",
                "backend-infrastructure",
                "balanced",
                ["/bin/sh", "-c", "echo hi"],
                rollback_ref="70ac5394",
                ledger_path=ledger_file,
            )
            self.assertEqual(blocked["status"], "blocked")
            self.assertFalse(ledger_file.exists())

            passed = evolution.execute_verification_check(
                "pkg-ok",
                "backend-infrastructure",
                "balanced",
                ["python3", "-c", "print('ok')"],
                rollback_ref="70ac5394",
                ledger_path=ledger_file,
            )
            self.assertEqual(passed["status"], "ready")
            self.assertTrue(passed["result"]["verified_pass"])
            self.assertEqual(passed["result"]["exit_code"], 0)
            self.assertGreaterEqual(passed["result"]["latency_ms"], 0)
            self.assertEqual(len(passed["result"]["output_sha256"]), 64)

            failed = evolution.execute_verification_check(
                "pkg-fail",
                "backend-infrastructure",
                "balanced",
                ["python3", "-c", "import sys; sys.exit(2)"],
                rollback_ref="70ac5394",
                ledger_path=ledger_file,
            )
            self.assertEqual(failed["status"], "blocked")
            self.assertFalse(failed["result"]["verified_pass"])
            self.assertEqual(failed["result"]["regressions"], 1)

            entries = evolution.load_ledger(ledger_file)
            self.assertEqual(len(entries), 2)
            metrics = evolution.compute_learning_metrics(entries)
            self.assertEqual(metrics["result"]["total_runs"], 2)
            self.assertEqual(metrics["result"]["total_verified_wins"], 1)

    def test_cli_run_check_and_metrics_ledger_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger_file = Path(tmp) / "cli-ledger.jsonl"
            run_proc = subprocess.run(
                [sys.executable, str(HERE / "evolution.py")],
                input=json.dumps({
                    "action": "run_check",
                    "package_id": "pkg-cli",
                    "team_id": "independent-testing-verification",
                    "model_tier": "economical",
                    "command": ["python3", "-c", "print('measured')"],
                    "rollback_ref": "70ac5394",
                    "ledger_path": str(ledger_file),
                }),
                text=True,
                capture_output=True,
                check=True,
            )
            run_out = json.loads(run_proc.stdout)
            self.assertEqual(run_out["status"], "ready")

            metrics_proc = subprocess.run(
                [sys.executable, str(HERE / "evolution.py")],
                input=json.dumps({
                    "action": "metrics",
                    "ledger_path": str(ledger_file),
                }),
                text=True,
                capture_output=True,
                check=True,
            )
            metrics_out = json.loads(metrics_proc.stdout)
            self.assertEqual(metrics_out["result"]["total_runs"], 1)
            self.assertEqual(metrics_out["result"]["total_verified_wins"], 1)


if __name__ == "__main__":
    unittest.main()
