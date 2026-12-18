#!/usr/bin/env python3
"""Mind Command OS shared JSON task runner."""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
APEX_SKILL = ROOT / ".agents" / "skills" / "apex-engineering" / "SKILL.md"
APEX_CONTRACT = ROOT / "APEX_ENGINEERING.md"
APEX_V3 = ROOT / "APEX_AUTONOMOUS_EXECUTION_V3.md"
APEX_AGENT_IDS = {"engineering", "production-auditor", "production-implementer", "independent-verifier"}
APEX_CAPABILITIES = {
    "coding", "refactoring", "implementation", "tests", "ci",
    "safe_branch_implementation", "evidence_backed_implementation",
    "targeted_refactoring", "read_only_verification", "exact_sha_review",
    "test_execution", "github_push", "draft_pr",
}
APEX_TASK_PATTERN = re.compile(
    r"\b(code|coding|implement|implementation|debug|refactor|github|repository|pull request|commit|website|browser|tooling|ci/cd|deployment config|infrastructure|mcp|database|integration)\b",
    re.IGNORECASE,
)
MANIFEST = ROOT / "team" / "manifest.json"
ROUTER = ROOT / "team" / "router.py"


def load_manifest():
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def envelope(status, result=None, evidence=None, limitations=None, dispatch=None):
    return {
        "status": status, "result": result, "evidence": evidence or [],
        "limitations": limitations or [], "dispatch": dispatch,
    }


def list_tools(manifest):
    return envelope(
        "ready", manifest.get("tools", []), ["team/manifest.json"],
        ["Catalog declarations do not prove external runtimes or services are connected."],
    )


def invoke(tool_id, payload, manifest):
    declared = {item.get("id"): item for item in manifest.get("tools", [])}
    tool = declared.get(tool_id)
    if tool is None:
        return envelope("blocked", limitations=[f"Tool is not declared: {tool_id}"])
    if tool.get("status") != "ready":
        return envelope(
            "blocked", evidence=[f"team/manifest.json#tools/{tool_id}"],
            limitations=[f"Tool status is {tool.get('status')}; invocation is disabled."],
        )

    if tool_id == "notion.controller":
        action = payload.get("action")
        if action not in {"search", "retrieve-page", "retrieve-children", "append-text"}:
            return envelope("blocked", limitations=["Notion action must be search, retrieve-page, retrieve-children, or append-text."])
        raw_timeout = payload.get("timeout_seconds", 30)
        if not isinstance(raw_timeout, int) or isinstance(raw_timeout, bool) or not 1 <= raw_timeout <= 120:
            return envelope("blocked", limitations=["Notion timeout_seconds must be an integer between 1 and 120."])
        command = [sys.executable, str(ROOT / "tools" / "notion" / "controller.py"), action,
                   "--timeout", str(raw_timeout)]
        if action == "search":
            query = payload.get("query")
            if not isinstance(query, str) or not query.strip():
                return envelope("blocked", limitations=["Notion search requires a non-empty query."])
            command.extend(["--query", query])
        else:
            page_id = payload.get("id")
            if not isinstance(page_id, str) or not page_id.strip():
                return envelope("blocked", limitations=["Notion action requires an id."])
            command.extend(["--id", page_id])
            if action in {"retrieve-children"}:
                raw_page_size = payload.get("page_size", 100)
                if not isinstance(raw_page_size, int) or isinstance(raw_page_size, bool) or not 1 <= raw_page_size <= 100:
                    return envelope("blocked", limitations=["Notion page_size must be an integer between 1 and 100."])
                command.extend(["--page-size", str(raw_page_size)])
            if action == "append-text":
                text = payload.get("text")
                if not isinstance(text, str) or not text.strip():
                    return envelope("blocked", limitations=["append-text requires non-empty text."])
                command.extend(["--text", text])
        try:
            completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                                       timeout=raw_timeout + 5, check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Notion invocation failed: {type(exc).__name__}."])
        output = completed.stdout or completed.stderr
        try:
            result = json.loads(output)
        except json.JSONDecodeError:
            return envelope("blocked", limitations=["Notion controller returned invalid JSON."])
        if completed.returncode != 0 or "error" in result:
            return envelope("blocked", result=result, evidence=["tools/notion/controller.py"],
                            limitations=["Notion request was not successful. Check token permissions and integration sharing."])
        return envelope("ready", result, ["tools/notion/controller.py"],
                        ["Notion access requires NOTION_API_KEY or NOTION_TOKEN and page/database sharing. append-text is a write operation and only runs when explicitly requested."])

    if tool_id == "visual.audit":
        action = payload.get("action", "audit")
        if action not in {"audit", "css-debt"}:
            return envelope("blocked", limitations=["visual.audit action must be audit or css-debt."])
        command = ["node", str(ROOT / "scripts" / "visual" / ("audit.mjs" if action == "audit" else "css-debt.mjs"))]
        env = os.environ.copy()
        if action == "audit":
            base_url = payload.get("base_url", "http://127.0.0.1:8080/")
            if not isinstance(base_url, str):
                return envelope("blocked", limitations=["visual.audit base_url must be a string."])
            parsed = urlparse(base_url)
            if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost"}:
                return envelope("blocked", limitations=["visual.audit only accepts an explicit localhost HTTP URL."])
            env["BASE_URL"] = base_url
        try:
            completed = subprocess.run(
                command, cwd=ROOT, capture_output=True, text=True, env=env,
                timeout=int(payload.get("timeout_seconds", 180)), check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Visual audit invocation failed: {type(exc).__name__}."])
        try:
            report = json.loads(completed.stdout.strip())
        except json.JSONDecodeError:
            return envelope(
                "blocked", result=completed.stdout.strip() or None,
                evidence=["scripts/visual"],
                limitations=[completed.stderr.strip() or "Visual audit returned invalid JSON."],
            )
        if completed.returncode:
            return envelope(
                "blocked", result=report, evidence=["scripts/visual"],
                limitations=[completed.stderr.strip() or "Visual audit found failures."],
            )
        return envelope("ready", report, ["scripts/visual"], ["Audit is local-only and its artifacts are ignored by Git."])

    if tool_id == "model.generate":
        provider = payload.get("provider", "auto")
        prompt = payload.get("prompt")
        messages = payload.get("messages")
        if messages is None:
            if not isinstance(prompt, str) or not prompt.strip():
                return envelope("blocked", limitations=["model.generate requires prompt or messages."])
            messages = [{"role": "user", "content": prompt}]
        if not isinstance(messages, list) or not messages:
            return envelope("blocked", limitations=["messages must be a non-empty list."])
        if provider not in {"astra", "sol", "luna", "openai", "grok", "openrouter", "ollama", "auto"}:
            return envelope("blocked", limitations=["provider must be astra, sol, luna, openai, auto, grok, openrouter, or ollama."])
        command = [sys.executable, str(ROOT / "team" / "provider_router.py"), "--prompt", json.dumps(messages)]
        if provider == "auto":
            command.append("--route")
        else:
            command.extend(["--provider", provider])
        if payload.get("model"):
            command.extend(["--model", str(payload["model"])])
        if payload.get("stream") is True:
            command.append("--stream")
        command.extend(["--timeout", str(payload.get("timeout_seconds", 60))])
        try:
            completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                                       timeout=int(payload.get("timeout_seconds", 60)) + 5, check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Provider invocation failed: {type(exc).__name__}."])
        if completed.returncode != 0:
            try:
                error = json.loads(completed.stderr or completed.stdout).get("error")
            except (json.JSONDecodeError, AttributeError):
                error = None
            return envelope("blocked", evidence=["team/provider_router.py"],
                            limitations=[error or "Provider call did not complete."])
        try:
            result = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope("blocked", limitations=["Provider router returned invalid JSON."])
        return envelope("ready", result, ["team/provider_router.py"],
                        ["This invocation made an external or local model request; provider billing and availability depend on the selected route."])

    if tool_id == "team.agent.resolve":
        agent_id = payload.get("agent_id")
        if not agent_id:
            task = payload.get("task")
            capabilities = payload.get("capabilities", [])
            if not isinstance(task, str) or not task.strip() or not isinstance(capabilities, list) or not capabilities:
                return envelope("blocked", limitations=["Provide agent_id or a task with explicit capabilities."])
            routed = subprocess.run(
                [sys.executable, str(ROUTER)],
                input=json.dumps({"task": task, "capabilities": capabilities, "context": payload.get("context", {})}),
                capture_output=True, text=True, cwd=ROOT, check=False,
            )
            try:
                dispatch = json.loads(routed.stdout).get("dispatch")
            except json.JSONDecodeError:
                dispatch = None
            if not dispatch:
                return envelope("blocked", result=routed.stdout,
                                limitations=[routed.stderr.strip() or "No specialist dispatch was produced."])
            agent_id = dispatch.get("agent_id")
        agent = next((item for item in manifest.get("agents", []) if item.get("id") == agent_id), None)
        if agent is None:
            return envelope("blocked", limitations=[f"Unknown agent ID: {agent_id}"])
        prompt_path = ROOT / "team" / "agents" / f"{agent_id}.md"
        if not prompt_path.is_file():
            return envelope(
                "blocked", evidence=[f"team/manifest.json#agents/{agent_id}"],
                limitations=[f"No verified prompt file exists for {agent_id}; source/identity may be unresolved."],
            )
        prompt_text = prompt_path.read_text(encoding="utf-8")
        evidence = [str(prompt_path.relative_to(ROOT))]
        task_text = payload.get("task", "")
        capabilities = set(payload.get("capabilities", [])) if isinstance(payload.get("capabilities", []), list) else set()
        engineering_context = (
            agent_id in APEX_AGENT_IDS
            or bool(capabilities.intersection(APEX_CAPABILITIES))
            or (isinstance(task_text, str) and bool(APEX_TASK_PATTERN.search(task_text)))
        )
        if engineering_context:
            if not APEX_SKILL.is_file() or not APEX_CONTRACT.is_file() or not APEX_V3.is_file():
                return envelope(
                    "blocked", evidence=evidence,
                    limitations=["Mandatory APEX skill, APEX_ENGINEERING.md, or APEX_AUTONOMOUS_EXECUTION_V3.md is missing; engineering prompt resolution is blocked."],
                )
            prompt_text += "\n\n---\n\n# MANDATORY APEX ENGINEERING SKILL (AUTO-INJECTED)\n\n"
            prompt_text += APEX_SKILL.read_text(encoding="utf-8")
            prompt_text += "\n\n---\n\n# Canonical APEX Engineering Identity and Execution Contract\n\n"
            prompt_text += APEX_CONTRACT.read_text(encoding="utf-8")
            prompt_text += "\n\n---\n\n# Mandatory APEX V3 Autonomous Execution and Anti-Loop Protocol (AUTO-INJECTED)\n\n"
            prompt_text += APEX_V3.read_text(encoding="utf-8")
            evidence.extend([
                str(APEX_SKILL.relative_to(ROOT)),
                str(APEX_CONTRACT.relative_to(ROOT)),
                str(APEX_V3.relative_to(ROOT)),
            ])
        return envelope(
            "ready",
            {"agent_id": agent_id, "role": agent.get("role"), "declared_status": agent.get("status"),
             "prompt": prompt_text, "requires": agent.get("requires", [])},
            evidence,
            ["Prompt resolution does not execute an LLM agent or connect required external runtimes."]
        )

    if tool_id == "team.queue":
        operation = payload.get("action", payload.get("operation"))
        if operation not in {"enqueue", "claim", "renew", "complete", "fail", "list", "cancel", "check", "dead_letters", "replay", "events"}:
            return envelope("blocked", limitations=["Queue operation must be enqueue, claim, renew, complete, fail, list, cancel, check, dead_letters, replay, or events."])
        db_path = str(payload.get("db", ROOT / "team" / "queue.sqlite3"))
        command = [sys.executable, str(ROOT / "team" / "queue.py"), "--db", db_path, operation]
        if operation == "enqueue":
            task = payload.get("task")
            data = payload.get("payload", {})
            if not isinstance(task, str) or not task.strip() or not isinstance(data, dict):
                return envelope("blocked", limitations=["enqueue requires a non-empty task and object payload."])
            command.extend(["--task", task, "--payload", json.dumps(data)])
            if "max_attempts" in payload:
                command.extend(["--max-attempts", str(payload["max_attempts"])])
            if "trace_id" in payload:
                trace_id = payload["trace_id"]
                if not isinstance(trace_id, str) or not trace_id.strip() or len(trace_id) > 128 or any(ord(char) < 32 for char in trace_id):
                    return envelope("blocked", limitations=["trace_id must be 1..128 printable characters."])
                command.extend(["--trace-id", trace_id])
            if "idempotency_key" in payload:
                key = payload["idempotency_key"]
                if not isinstance(key, str) or not key.strip() or len(key) > 255 or any(ord(char) < 32 for char in key):
                    return envelope("blocked", limitations=["idempotency_key must be 1..255 printable characters."])
                command.extend(["--idempotency-key", key])
        elif operation == "claim":
            worker = payload.get("worker", payload.get("worker_id"))
            if not isinstance(worker, str) or not worker.strip():
                return envelope("blocked", limitations=["claim requires worker_id."])
            command.extend(["--worker", worker])
            if "lease_seconds" in payload:
                command.extend(["--lease-seconds", str(payload["lease_seconds"])])
        elif operation in {"renew", "complete", "fail"}:
            job_id, worker = payload.get("id", payload.get("job_id")), payload.get("worker", payload.get("worker_id"))
            if not all(isinstance(value, str) and value.strip() for value in (job_id, worker)):
                return envelope("blocked", limitations=[f"{operation} requires job_id and worker_id."])
            claim_token = payload.get("claim_token")
            if not isinstance(claim_token, str) or not claim_token:
                return envelope("blocked", limitations=[f"{operation} requires claim_token."])
            command.extend(["--id", job_id, "--worker", worker, "--claim-token", claim_token])
            if operation == "renew":
                if "lease_seconds" in payload:
                    command.extend(["--lease-seconds", str(payload["lease_seconds"])])
            elif operation == "complete":
                result_data = payload.get("result", {})
                if not isinstance(result_data, dict):
                    return envelope("blocked", limitations=["complete result must be a JSON object."])
                command.extend(["--result", json.dumps(result_data)])
            else:
                error = payload.get("error")
                if not isinstance(error, str) or not error.strip():
                    return envelope("blocked", limitations=["fail requires a non-empty error string."])
                command.extend(["--error", error])
        elif operation in {"cancel", "check", "replay"}:
            job_id = payload.get("id", payload.get("job_id"))
            if not isinstance(job_id, str) or not job_id.strip():
                return envelope("blocked", limitations=[f"{operation} requires job_id."])
            command.extend(["--id", job_id])
            if operation == "cancel":
                reason = payload.get("reason", "Cancelled by operator")
                if not isinstance(reason, str) or not reason.strip():
                    return envelope("blocked", limitations=["cancel reason must be a non-empty string."])
                command.extend(["--reason", reason])
        elif operation == "dead_letters":
            command = [sys.executable, str(ROOT / "team" / "queue.py"), "--db", db_path, "dead-letters", "--limit", str(payload.get("limit", 100))]
        elif operation == "events":
            job_id, trace_id = payload.get("job_id", payload.get("id")), payload.get("trace_id")
            if not job_id and not trace_id:
                return envelope("blocked", limitations=["events requires job_id or trace_id."])
            command = [sys.executable, str(ROOT / "team" / "queue.py"), "--db", db_path, "events", "--limit", str(payload.get("limit", 100))]
            if job_id:
                command.extend(["--job-id", str(job_id)])
            if trace_id:
                command.extend(["--trace-id", str(trace_id)])
        else:
            if payload.get("status"):
                command.extend(["--status", str(payload["status"])])
            command.extend(["--limit", str(payload.get("limit", 100))])
        try:
            completed = subprocess.run(
                command, cwd=ROOT, capture_output=True, text=True,
                timeout=int(payload.get("timeout_seconds", 30)), check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Queue invocation failed: {exc}"])
        try:
            response = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope("blocked", result=completed.stdout,
                            evidence=["team/queue.py"],
                            limitations=[completed.stderr.strip() or "Queue returned non-JSON output."])
        if completed.returncode or response.get("status") != "ready":
            return envelope("blocked", result=response.get("result"),
                            evidence=["team/queue.py"],
                            limitations=[response.get("error") or completed.stderr.strip() or "Queue operation failed."])
        return envelope("ready", response.get("result"), ["team/queue.py"],
                        ["Queue is persistent, but queued jobs are not executed by this interface."])

    if tool_id == "team.worker":
        worker_id = payload.get("worker_id")
        if not isinstance(worker_id, str) or not worker_id.strip():
            return envelope("blocked", limitations=["team.worker requires a non-empty worker_id."])
        command = [sys.executable, str(ROOT / "team" / "worker.py"),
                   "--worker-id", worker_id, "--once"]
        if payload.get("db"):
            command.extend(["--db", str(payload["db"])])
        if "lease_seconds" in payload:
            command.extend(["--lease-seconds", str(payload["lease_seconds"])])
        task_timeout = payload.get("task_timeout_seconds", 900)
        if not isinstance(task_timeout, int) or isinstance(task_timeout, bool) or not 1 <= task_timeout <= 86400:
            return envelope("blocked", limitations=["task_timeout_seconds must be an integer from 1 to 86400."])
        command.extend(["--task-timeout-seconds", str(task_timeout)])
        try:
            completed = subprocess.run(
                command, cwd=ROOT, capture_output=True, text=True,
                timeout=int(payload.get("timeout_seconds", task_timeout + 15)), check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Worker invocation failed: {exc}"])
        try:
            report = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope("blocked", result=completed.stdout,
                            evidence=["team/worker.py"],
                            limitations=[completed.stderr.strip() or "Worker returned invalid JSON."])
        if completed.returncode or report.get("status") == "blocked":
            return envelope("blocked", result=report,
                            evidence=["team/worker.py"],
                            limitations=[report.get("error") or completed.stderr.strip() or "Worker failed."])
        return envelope("ready", report, ["team/worker.py"],
                        ["One queued job was handled at most; worker executes only its explicit allowlist."])

    if tool_id == "knowledge.search":
        query = payload.get("query")
        if not isinstance(query, str) or not query.strip():
            return envelope("blocked", limitations=["knowledge.search requires a non-empty query."])
        command = [
            sys.executable, str(ROOT / "tools" / "knowledge" / "knowledge_search.py"),
            payload.get("path", "."), "--query", query,
            "--top-k", str(payload.get("top_k", 5)), "--json",
        ]
        try:
            completed = subprocess.run(
                command, cwd=ROOT, capture_output=True, text=True,
                timeout=int(payload.get("timeout_seconds", 60)), check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Knowledge search invocation failed: {exc}"])
        if completed.returncode:
            return envelope("blocked", result=completed.stdout.strip() or None,
                            evidence=["tools/knowledge/knowledge_search.py"],
                            limitations=[completed.stderr.strip() or "Knowledge search failed."])
        try:
            report = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope("blocked", result=completed.stdout,
                            evidence=["tools/knowledge/knowledge_search.py"],
                            limitations=["Knowledge search returned non-JSON output."])
        return envelope("ready", report, ["tools/knowledge/knowledge_search.py"],
                        report.get("limitations", []))


    if tool_id == "mcp.remote":
        action = payload.get("action")
        server_name = payload.get("server")
        if action not in {"list", "call"} or not isinstance(server_name, str) or not server_name.strip():
            return envelope("blocked", limitations=["mcp.remote requires action=list|call and a configured server name."])
        remote_script = ROOT / "team" / "remote_mcp.py"
        command = [sys.executable, str(remote_script), action, "--server", server_name,
                   "--timeout", str(payload.get("timeout_seconds", 30))]
        if action == "call":
            tool_name, arguments = payload.get("tool"), payload.get("arguments", {})
            if not isinstance(tool_name, str) or not tool_name.strip() or not isinstance(arguments, dict):
                return envelope("blocked", limitations=["mcp.remote call requires a tool name and object arguments."])
            command.extend(["--tool", tool_name, "--arguments", json.dumps(arguments)])
        try:
            completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                                       timeout=int(payload.get("timeout_seconds", 30)) + 5, check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Remote MCP invocation failed: {type(exc).__name__}."])
        try:
            report = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope("blocked", result=completed.stdout,
                            evidence=["team/remote_mcp.py"],
                            limitations=[completed.stderr.strip() or "Remote MCP returned invalid JSON."])
        if completed.returncode or report.get("status") != "ready":
            return envelope("blocked", result=report.get("result"),
                            evidence=["team/remote_mcp.py"],
                            limitations=[report.get("error") or completed.stderr.strip() or "Remote MCP call failed."])
        return envelope("ready", report.get("result"), ["team/remote_mcp.py", "team/remote_mcp.json"],
                        ["Remote endpoints must be explicitly enabled with HTTPS and tool allowlists. Credentials are read from environment variables."])

    if tool_id in {"team.orchestrator", "team.manus", "team.automations", "team.fleet"}:
        script = {
            "team.orchestrator": ROOT / "team" / "orchestrator.py",
            "team.manus": ROOT / "team" / "manus_adapter.py",
            "team.automations": ROOT / "team" / "automations.py",
            "team.fleet": ROOT / "team" / "fleet.py",
        }[tool_id]
        try:
            completed = subprocess.run(
                [sys.executable, str(script)],
                input=json.dumps(payload), capture_output=True, text=True,
                cwd=ROOT, timeout=int(payload.get("timeout_seconds", 60)), check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return envelope("blocked", limitations=[f"Invocation failed: {type(exc).__name__}."])
        try:
            report = json.loads(completed.stdout)
        except json.JSONDecodeError:
            return envelope(
                "blocked", evidence=[str(script.relative_to(ROOT))],
                limitations=[completed.stderr.strip() or "Tool returned invalid JSON."],
            )
        status = report.get("status", "blocked")
        if status not in {"ready", "partial", "blocked"}:
            status = "blocked"
        return envelope(
            status, report.get("result"), report.get("evidence") or [str(script.relative_to(ROOT))],
            report.get("limitations") or [],
        )

    adapters = {
        "rea.scan": (ROOT / "tools" / "rea" / "rea.py", "source"),
        "security.scan": (ROOT / "tools" / "security_review" / "security_review.py", "source"),
        "team.health": (ROOT / "team" / "health.py", "health"),
    }
    adapter = adapters.get(tool_id)
    if adapter is None or not adapter[0].is_file():
        return envelope(
            "not_implemented", evidence=[f"team/manifest.json#tools/{tool_id}"],
            limitations=["No verified executable adapter exists for this declaration."],
        )
    script, mode = adapter
    command = [sys.executable, str(script)]
    if mode == "source":
        command.extend([payload.get("path", "."), "--json"])
        if payload.get("out"):
            command.extend(["--out", str(payload["out"])])
    else:
        command.append("--json")
    try:
        completed = subprocess.run(
            command, cwd=ROOT, capture_output=True, text=True,
            timeout=int(payload.get("timeout_seconds", 120)), check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return envelope("blocked", limitations=[f"Invocation failed: {exc}"])
    if completed.returncode:
        return envelope(
            "blocked", result=completed.stdout.strip() or None,
            evidence=[str(script.relative_to(ROOT))],
            limitations=[completed.stderr.strip() or f"Tool exited {completed.returncode}"],
        )
    try:
        report = json.loads(completed.stdout)
    except json.JSONDecodeError:
        return envelope(
            "blocked", result=completed.stdout,
            evidence=[str(script.relative_to(ROOT))],
            limitations=["Tool output was not valid JSON."],
        )
    limitations = report.get("limitations", []) if isinstance(report, dict) else []
    return envelope("ready", report, [str(script.relative_to(ROOT))], limitations)


def run(payload, manifest):
    operation = payload.get("operation", "route")
    if operation == "list-tools":
        return list_tools(manifest)
    if operation == "invoke":
        tool_id = payload.get("tool_id")
        if not isinstance(tool_id, str) or not tool_id.strip():
            return envelope("blocked", limitations=["tool_id is required for invoke."])
        input_data = payload.get("input", {})
        if not isinstance(input_data, dict):
            return envelope("blocked", limitations=["input must be a JSON object."])
        return invoke(tool_id, input_data, manifest)
    if operation != "route":
        return envelope("blocked", limitations=[f"Unsupported operation: {operation}"])
    completed = subprocess.run(
        [sys.executable, str(ROUTER)],
        input=json.dumps(payload), capture_output=True, text=True,
        cwd=ROOT, check=False,
    )
    if completed.returncode:
        return envelope("blocked", result=completed.stdout.strip() or None,
                        limitations=[completed.stderr.strip() or "Router failed."])
    try:
        return json.loads(completed.stdout)
    except json.JSONDecodeError:
        return envelope("blocked", result=completed.stdout,
                        limitations=["Router returned non-JSON output."])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", help="JSON task; otherwise read JSON from stdin.")
    args = parser.parse_args()
    try:
        payload = json.loads(args.task) if args.task else json.loads(sys.stdin.read())
        if not isinstance(payload, dict):
            raise ValueError("Input must be a JSON object.")
        print(json.dumps(run(payload, load_manifest()), indent=2))
    except Exception as exc:
        print(json.dumps(envelope("blocked", limitations=[str(exc)]), indent=2))
        raise SystemExit(2)


if __name__ == "__main__":
    main()
