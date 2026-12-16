import json
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "team" / "runner.py"


def call(payload):
    proc = subprocess.run(
        [sys.executable, str(RUNNER)],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        cwd=ROOT,
        check=False,
    )
    return proc.returncode, json.loads(proc.stdout)


class RunnerTests(unittest.TestCase):

    def test_model_generate_routes_openai_through_shared_runner(self):
        sys.path.insert(0, str(ROOT / "team"))
        import runner

        completed = subprocess.CompletedProcess(
            args=[], returncode=0, stdout=json.dumps({"text": "ok"}), stderr=""
        )
        with patch.object(runner.subprocess, "run", return_value=completed) as run:
            result = runner.invoke(
                "model.generate", {"provider": "openai", "prompt": "hello"},
                runner.load_manifest(),
            )

        self.assertEqual(result["status"], "ready", result)
        command = run.call_args.args[0]
        self.assertIn("--provider", command)
        provider_index = command.index("--provider")
        self.assertEqual(command[provider_index + 1], "openai")

    def test_list_tools_returns_catalog(self):
        code, result = call({"operation": "list-tools"})
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertTrue(any(item["id"] == "rea.scan" for item in result["result"]))

    def test_rea_scan_executes(self):
        code, result = call({"operation": "invoke", "tool_id": "rea.scan", "input": {"path": "team"}})
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertIsInstance(result["result"], dict)
        self.assertIn("tools/rea/rea.py", result["evidence"])

    def test_security_scan_executes(self):
        code, result = call({
            "operation": "invoke",
            "tool_id": "security.scan",
            "input": {"path": "team"},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertIsInstance(result["result"], dict)
        self.assertIn("tools/security_review/security_review.py", result["evidence"])
        self.assertTrue(result["limitations"])

    def test_team_health_executes(self):
        code, result = call({"operation": "invoke", "tool_id": "team.health", "input": {}})
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["result"]["status"], "ok")
        self.assertIn("team/health.py", result["evidence"])

    def test_durable_queue_is_callable(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "queue.sqlite3")
            code, queued = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"action": "enqueue", "task": "test job", "payload": {"k": "v"}, "db": db},
            })
            self.assertEqual(code, 0)
            self.assertEqual(queued["status"], "ready", queued)
            self.assertEqual(queued["result"]["status"], "queued")
            code, claimed = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"action": "claim", "worker": "worker-1", "db": db},
            })
            self.assertEqual(code, 0)
            self.assertEqual(claimed["result"]["status"], "claimed")
            self.assertEqual(claimed["result"]["payload"], {"k": "v"})

    def test_queue_idempotency_is_exposed_through_runner(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            payload = {"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "enqueue", "db": db, "task": "stable job",
                "payload": {"value": 1}, "idempotency_key": "runner-stable-key",
            }}
            code, first = call(payload)
            self.assertEqual(code, 0)
            code, replay = call(payload)
            self.assertEqual(code, 0)
            self.assertEqual(first["result"]["id"], replay["result"]["id"])
            code, conflict = call({**payload, "input": {**payload["input"], "payload": {"value": 2}}})
            self.assertEqual(code, 0)
            self.assertEqual(conflict["status"], "blocked")

    def test_queue_renew_is_exposed_through_runner(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            _, queued = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "enqueue", "db": db, "task": "renewable", "payload": {},
            }})
            _, claimed = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "claim", "db": db, "worker": "renew-test", "lease_seconds": 30,
            }})
            _, renewed = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "renew", "db": db, "id": queued["result"]["id"],
                "worker": "renew-test", "claim_token": claimed["result"]["claim_token"],
                "lease_seconds": 60,
            }})
            self.assertEqual(renewed["status"], "ready", renewed)
            self.assertGreaterEqual(renewed["result"]["lease_until"], claimed["result"]["lease_until"])

    def test_queue_cancel_and_dead_letter_controls_are_exposed_through_runner(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            _, queued = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "enqueue", "db": db, "task": "cancel me", "payload": {},
            }})
            _, cancelled = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "cancel", "db": db, "id": queued["result"]["id"], "reason": "operator stop",
            }})
            self.assertEqual(cancelled["status"], "ready", cancelled)
            self.assertEqual(cancelled["result"]["status"], "cancelled")
            _, checked = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "check", "db": db, "id": queued["result"]["id"],
            }})
            self.assertEqual(checked["result"]["status"], "cancelled")
            _, filtered = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "list", "db": db, "status": "cancelled",
            }})
            self.assertEqual(filtered["result"][0]["id"], queued["result"]["id"])

    def test_queue_trace_id_and_event_history_are_exposed_through_runner(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            _, queued = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "enqueue", "db": db, "task": "traced via runner", "payload": {}, "trace_id": "runner-trace-1",
            }})
            self.assertEqual(queued["result"]["trace_id"], "runner-trace-1")
            _, events = call({"operation": "invoke", "tool_id": "team.queue", "input": {
                "action": "events", "db": db, "trace_id": "runner-trace-1",
            }})
            self.assertEqual(events["status"], "ready", events)
            self.assertEqual(events["result"][0]["event_type"], "enqueued")

    def test_knowledge_search_executes(self):
        code, result = call({
            "operation": "invoke",
            "tool_id": "knowledge.search",
            "input": {"path": "team", "query": "manifest agent tool", "top_k": 3},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertIsInstance(result["result"]["results"], list)
        self.assertIn("tools/knowledge/knowledge_search.py", result["evidence"])

    def test_durable_queue_runner_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            code, queued = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"operation": "enqueue", "db": db, "task": "test queue", "payload": {"x": 1}},
            })
            self.assertEqual(code, 0)
            self.assertEqual(queued["status"], "ready")
            job_id = queued["result"]["id"]
            code, claimed = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"operation": "claim", "db": db, "worker_id": "runner-test"},
            })
            self.assertEqual(code, 0)
            self.assertEqual(claimed["result"]["id"], job_id)
            code, completed = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"operation": "complete", "db": db, "job_id": job_id,
                          "worker_id": "runner-test", "claim_token": claimed["result"]["claim_token"],
                          "result": {"ok": True}},
            })
            self.assertEqual(code, 0)
            self.assertEqual(completed["result"]["status"], "succeeded")

    def test_allowlisted_worker_processes_health_job(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "jobs.sqlite3")
            code, queued = call({
                "operation": "invoke", "tool_id": "team.queue",
                "input": {"operation": "enqueue", "db": db, "task": "health check",
                          "payload": {"tool_id": "team.health", "input": {}}},
            })
            self.assertEqual(code, 0)
            self.assertEqual(queued["status"], "ready", queued)
            code, outcome = call({
                "operation": "invoke", "tool_id": "team.worker",
                "input": {"db": db, "worker_id": "worker-test"},
            })
            self.assertEqual(code, 0)
            self.assertEqual(outcome["status"], "ready", outcome)
            self.assertEqual(outcome["result"]["status"], "succeeded")

    def test_agent_prompt_resolution_by_id(self):
        code, result = call({
            "operation": "invoke", "tool_id": "team.agent.resolve",
            "input": {"agent_id": "orchestrator"},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertIn("Orchestrator", result["result"]["prompt"])
        self.assertIn("team/agents/orchestrator.md", result["evidence"])

    def test_engineering_agent_prompt_includes_full_apex_contract(self):
        code, result = call({
            "operation": "invoke", "tool_id": "team.agent.resolve",
            "input": {"agent_id": "engineering"},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready", result)
        self.assertIn("APEX — Advanced Engineering Intelligence", result["result"]["prompt"])
        self.assertIn("## 12. Definition of done", result["result"]["prompt"])
        self.assertIn("APEX V3 — Autonomous Execution & Anti-Loop Intelligence", result["result"]["prompt"])
        self.assertIn("Mandatory APEX V3 Autonomous Execution and Anti-Loop Protocol (AUTO-INJECTED)", result["result"]["prompt"])
        self.assertIn("APEX_ENGINEERING.md", result["evidence"])
        self.assertIn("APEX_AUTONOMOUS_EXECUTION_V3.md", result["evidence"])


    def test_apex_skill_auto_injected_for_production_coding_agents(self):
        for agent_id in ("production-auditor", "production-implementer"):
            code, result = call({
                "operation": "invoke", "tool_id": "team.agent.resolve",
                "input": {"agent_id": agent_id},
            })
            self.assertEqual(code, 0)
            self.assertEqual(result["status"], "ready", result)
            prompt = result["result"]["prompt"]
            self.assertIn("MANDATORY APEX ENGINEERING SKILL (AUTO-INJECTED)", prompt)
            self.assertIn("GitHub and website-tool behavior", prompt)
            self.assertIn("## 12. Definition of done", prompt)
            self.assertIn("APEX V3 — Autonomous Execution & Anti-Loop Intelligence", prompt)
            self.assertIn("APEX_AUTONOMOUS_EXECUTION_V3.md", result["evidence"])
            self.assertIn(".agents/skills/apex-engineering/SKILL.md", result["evidence"])

    def test_apex_skill_auto_injected_for_github_tool_tasks(self):
        code, result = call({
            "operation": "invoke", "tool_id": "team.agent.resolve",
            "input": {"task": "Use GitHub to inspect and implement a repository fix", "capabilities": ["source_inventory"]},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready", result)
        self.assertIn("MANDATORY APEX ENGINEERING SKILL (AUTO-INJECTED)", result["result"]["prompt"])
        self.assertIn("APEX V3 — Autonomous Execution & Anti-Loop Intelligence", result["result"]["prompt"])
        self.assertIn("APEX_AUTONOMOUS_EXECUTION_V3.md", result["evidence"])
        self.assertIn(".agents/skills/apex-engineering/SKILL.md", result["evidence"])

    def test_production_and_research_roles_are_registered_with_safe_contracts(self):
        manifest = json.loads((ROOT / "team" / "manifest.json").read_text())
        agents = {agent["id"]: agent for agent in manifest["agents"]}
        for agent_id, path in (
            ("production-auditor", "team/agents/production-auditor.md"),
            ("production-implementer", "team/agents/production-implementer.md"),
            ("independent-verifier", "team/agents/independent-verifier.md"),
        ):
            self.assertIn(agent_id, agents)
            self.assertEqual(agents[agent_id]["entrypoint"], path)
            self.assertEqual(agents[agent_id]["status"], "adapter_required")
            self.assertTrue((ROOT / path).is_file())
        auditor = (ROOT / "team/agents/production-auditor.md").read_text().lower()
        implementer = (ROOT / "team/agents/production-implementer.md").read_text().lower()
        verifier = (ROOT / "team/agents/independent-verifier.md").read_text().lower()
        research = (ROOT / "team/agents/research.md").read_text().lower()
        self.assertIn("audit-and-fix by default", auditor)
        self.assertIn("never merge, deploy", auditor)
        self.assertIn("optional specialist", implementer)
        self.assertIn("strictly read-only", verifier)
        self.assertIn("40–50 minute", research)
        self.assertIn("notion", research)

    def test_agent_prompt_resolution_by_capability(self):
        code, result = call({
            "operation": "invoke", "tool_id": "team.agent.resolve",
            "input": {"task": "inventory source", "capabilities": ["source_inventory"]},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["result"]["agent_id"], "rea")

    def test_unmapped_agent_prompt_is_not_fabricated(self):
        code, result = call({
            "operation": "invoke", "tool_id": "team.agent.resolve",
            "input": {"agent_id": "gods-eyes"},
        })
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "blocked")

    def test_unavailable_tool_is_not_claimed_ready(self):
        code, result = call({"operation": "invoke", "tool_id": "gods-eyes", "input": {}})
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "blocked")
        self.assertIn("source_unmapped", result["limitations"][0])

    def test_routes_capability(self):
        code, result = call({"operation": "route", "task": "inspect source", "capabilities": ["source_inventory"]})
        self.assertEqual(code, 0)
        self.assertEqual(result["dispatch"]["agent_id"], "rea")


if __name__ == "__main__":
    unittest.main()
