#!/usr/bin/env python3
"""Allowlisted local worker that consumes durable queue jobs.

Queue payload format:
  {"tool_id":"rea.scan","input":{"path":"."}}
or
  {"runner_request":{"operation":"invoke","tool_id":"security.scan","input":{...}}}

Only implemented local tools are dispatched. This worker never executes arbitrary
shell commands, code strings, or unknown tool IDs.
"""
import argparse
import json
import subprocess
import sys
import threading
import time
from pathlib import Path

from json_bounds import validate_json_depth

ROOT = Path(__file__).resolve().parents[1]
QUEUE = ROOT / "team" / "queue.py"
RUNNER = ROOT / "team" / "runner.py"
MAX_RUNNER_INPUT_BYTES = 1_000_000
MAX_RUNNER_OUTPUT_BYTES = 2_000_000
ALLOWED_TOOLS = {
    "rea.scan", "security.scan", "knowledge.search", "team.health",
    "team.manus", "team.orchestrator", "team.automations", "team.fleet",
}


def queue_call(db, action, args, timeout_seconds=60):
    command = [sys.executable, str(QUEUE), "--db", str(db), action, *args]
    try:
        completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=timeout_seconds, check=False)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Queue operation timed out after {timeout_seconds}s") from exc
    try:
        result = json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(completed.stderr.strip() or "Queue returned invalid JSON") from exc
    if completed.returncode or result.get("status") != "ready":
        raise RuntimeError(result.get("error") or completed.stderr.strip() or "Queue operation failed")
    return result.get("result")


def normalize_request(payload):
    if not isinstance(payload, dict):
        raise ValueError("Job payload must be a JSON object.")
    request = payload.get("runner_request", payload)
    if not isinstance(request, dict):
        raise ValueError("runner_request must be a JSON object.")
    tool_id = request.get("tool_id")
    if request.get("operation", "invoke") != "invoke":
        raise ValueError("Worker jobs must request operation=invoke.")
    if tool_id not in ALLOWED_TOOLS:
        raise ValueError(f"Tool is not allowlisted for worker execution: {tool_id}")
    input_data = request.get("input", {})
    if not isinstance(input_data, dict):
        raise ValueError("Tool input must be a JSON object.")
    return {"operation": "invoke", "tool_id": tool_id, "input": input_data}


def _drain_bounded(stream, limit, chunks, size_state, overflow):
    """Drain a child pipe without allowing unbounded output to accumulate in memory."""
    while True:
        chunk = stream.read(8192)
        if not chunk:
            return
        remaining = max(0, limit - size_state[0])
        if len(chunk) > remaining:
            if remaining:
                chunks.append(chunk[:remaining])
                size_state[0] += remaining
            overflow.set()
        elif remaining:
            chunks.append(chunk)
            size_state[0] += len(chunk)


def _stop_child(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def execute(request, heartbeat=None, heartbeat_interval=30, timeout_seconds=900):
    """Run the isolated runner with lease heartbeats, deadline and bounded output."""
    if not isinstance(timeout_seconds, int) or isinstance(timeout_seconds, bool) or not 1 <= timeout_seconds <= 86400:
        raise ValueError("timeout_seconds must be between 1 and 86400")
    if not isinstance(heartbeat_interval, (int, float)) or isinstance(heartbeat_interval, bool) or heartbeat_interval <= 0:
        raise ValueError("heartbeat_interval must be positive")
    try:
        validate_json_depth(request, "Runner request")
        input_bytes = json.dumps(request, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise ValueError("Runner request must contain valid JSON data.") from None
    if len(input_bytes) > MAX_RUNNER_INPUT_BYTES:
        raise ValueError(f"Runner input exceeded the {MAX_RUNNER_INPUT_BYTES}-byte limit.")
    deadline = time.monotonic() + timeout_seconds
    stdout_chunks, stderr_chunks = [], []
    stdout_size, stderr_size = [0], [0]
    overflow = threading.Event()
    process = subprocess.Popen(
        [sys.executable, str(RUNNER)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=ROOT,
    )
    readers = [
        threading.Thread(target=_drain_bounded, args=(process.stdout, MAX_RUNNER_OUTPUT_BYTES, stdout_chunks, stdout_size, overflow), daemon=True),
        threading.Thread(target=_drain_bounded, args=(process.stderr, MAX_RUNNER_OUTPUT_BYTES, stderr_chunks, stderr_size, overflow), daemon=True),
    ]
    for reader in readers:
        reader.start()
    input_errors = []

    def write_input():
        try:
            process.stdin.write(input_bytes)
            process.stdin.flush()
        except (BrokenPipeError, OSError, ValueError) as exc:
            input_errors.append(exc)
        finally:
            try:
                process.stdin.close()
            except (BrokenPipeError, OSError, ValueError):
                pass

    # Never block the supervisor on a child that stops reading stdin. The
    # supervisor must remain responsive to lease loss and the hard deadline.
    input_writer = threading.Thread(target=write_input, daemon=True)
    try:
        input_writer.start()
        next_heartbeat = time.monotonic() + max(0.05, float(heartbeat_interval))
        while True:
            if overflow.is_set():
                _stop_child(process)
                raise RuntimeError(f"Runner output exceeded the {MAX_RUNNER_OUTPUT_BYTES}-byte limit; child process terminated.")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                _stop_child(process)
                raise TimeoutError(f"Task exceeded its {timeout_seconds}-second execution deadline.")
            try:
                process.wait(timeout=min(0.1, remaining))
                break
            except subprocess.TimeoutExpired:
                now = time.monotonic()
                if overflow.is_set():
                    _stop_child(process)
                    raise RuntimeError(f"Runner output exceeded the {MAX_RUNNER_OUTPUT_BYTES}-byte limit; child process terminated.")
                if heartbeat is not None and now >= next_heartbeat:
                    try:
                        heartbeat()
                    except Exception as exc:
                        _stop_child(process)
                        raise RuntimeError("Queue lease lost while runner was executing; child process terminated.") from exc
                    next_heartbeat = now + max(0.05, float(heartbeat_interval))
        input_writer.join(timeout=2)
        if input_writer.is_alive():
            _stop_child(process)
            raise RuntimeError("Runner did not consume its bounded input before exiting.")
        if input_errors:
            raise RuntimeError("Runner exited before its input could be delivered.") from input_errors[0]
        for reader in readers:
            reader.join(timeout=2)
        if any(reader.is_alive() for reader in readers):
            _stop_child(process)
            raise RuntimeError("Runner output streams did not close after child exit.")
        if overflow.is_set():
            raise RuntimeError(f"Runner output exceeded the {MAX_RUNNER_OUTPUT_BYTES}-byte limit.")
        stdout = b"".join(stdout_chunks).decode("utf-8", errors="replace")
        stderr = b"".join(stderr_chunks).decode("utf-8", errors="replace")
        try:
            result = json.loads(stdout)
            validate_json_depth(result, "Runner response")
        except (ValueError, RecursionError) as exc:
            raise RuntimeError(stderr.strip() or "Runner returned invalid or excessively nested JSON") from exc
        if process.returncode or not isinstance(result, dict) or result.get("status") not in {"ready", "partial"}:
            raise RuntimeError(json.dumps(result))
        return result
    finally:
        if process.poll() is None:
            _stop_child(process)
        for stream in (process.stdin, process.stdout, process.stderr):
            try:
                stream.close()
            except (OSError, ValueError):
                pass
        input_writer.join(timeout=2)
        for reader in readers:
            reader.join(timeout=2)


def process_one(db, worker_id, lease_seconds, task_timeout_seconds=900):
    job = queue_call(db, "claim", ["--worker", worker_id, "--lease-seconds", str(lease_seconds)])
    if job is None:
        return {"status": "idle"}
    try:
        payload = job.get("payload", {})
        if isinstance(payload, str):
            payload = json.loads(payload)
        request = normalize_request(payload)
        heartbeat_interval = max(1, lease_seconds // 3)
        def heartbeat():
            current = queue_call(db, "check", ["--id", job["id"]])
            if current is None or current.get("status") == "cancelled":
                raise RuntimeError("Job cancellation requested; child process must stop.")
            return queue_call(db, "renew", [
                "--id", job["id"], "--worker", worker_id,
                "--claim-token", job["claim_token"],
                "--lease-seconds", str(lease_seconds),
            ])
        current = queue_call(db, "check", ["--id", job["id"]])
        if current is None or current.get("status") == "cancelled":
            return {"status": "cancelled", "job_id": job["id"]}
        result = execute(request, heartbeat=heartbeat, heartbeat_interval=heartbeat_interval,
                         timeout_seconds=task_timeout_seconds)
        done = queue_call(db, "complete", [
            "--id", job["id"], "--worker", worker_id,
            "--claim-token", job["claim_token"], "--result", json.dumps(result)
        ])
        return {"status": "succeeded", "job_id": job["id"], "result": done.get("result")}
    except Exception as exc:
        try:
            current = queue_call(db, "check", ["--id", job["id"]])
            if current is not None and current.get("status") == "cancelled":
                return {"status": "cancelled", "job_id": job["id"], "reason": current.get("cancel_reason")}
        except Exception:
            pass
        try:
            failed = queue_call(db, "fail", [
                "--id", job["id"], "--worker", worker_id,
                "--claim-token", job["claim_token"], "--error", str(exc)[:1800]
            ])
        except Exception:
            # Ownership may have expired or been reclaimed; never mutate a newer claim.
            return {"status": "lease_lost", "job_id": job["id"], "error": "Worker lease lost; outcome requires reconciliation."}
        return {"status": failed.get("status", "failed"), "job_id": job["id"], "error": str(exc)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=str(ROOT / "team" / "queue.sqlite3"))
    parser.add_argument("--worker-id", required=True)
    parser.add_argument("--lease-seconds", type=int, default=120)
    parser.add_argument("--task-timeout-seconds", type=int, default=900)
    parser.add_argument("--once", action="store_true", help="Process at most one job and exit.")
    parser.add_argument("--poll-seconds", type=float, default=2.0, help="Idle polling interval in loop mode.")
    parser.add_argument("--max-jobs", type=int, default=0, help="Optional job limit; 0 means no limit.")
    args = parser.parse_args()
    if not args.worker_id.strip():
        parser.error("--worker-id cannot be empty")
    if args.lease_seconds < 5 or args.lease_seconds > 3600:
        parser.error("--lease-seconds must be 5..3600")
    if args.task_timeout_seconds < 1 or args.task_timeout_seconds > 86400:
        parser.error("--task-timeout-seconds must be 1..86400")
    if args.poll_seconds < 0.2:
        parser.error("--poll-seconds must be at least 0.2")
    processed = 0
    try:
        while True:
            outcome = process_one(args.db, args.worker_id, args.lease_seconds, args.task_timeout_seconds)
            print(json.dumps(outcome, indent=2), flush=True)
            if outcome["status"] == "idle":
                if args.once:
                    break
                time.sleep(args.poll_seconds)
                continue
            processed += 1
            if args.once or (args.max_jobs and processed >= args.max_jobs):
                break
    except Exception as exc:
        print(json.dumps({"status": "blocked", "error": str(exc)}, indent=2))
        raise SystemExit(2)


if __name__ == "__main__":
    main()
