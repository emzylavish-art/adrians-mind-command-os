import importlib.util
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("worker", HERE / "worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class WorkerTests(unittest.TestCase):
    def _runner(self, directory, source):
        path = Path(directory) / "runner_fixture.py"
        path.write_text(source, encoding="utf-8")
        return path

    def test_normalize_rejects_unallowlisted_tool(self):
        with self.assertRaises(ValueError):
            worker.normalize_request({"tool_id": "arbitrary.shell", "input": {}})

    def test_worker_executes_allowlisted_health_job(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "jobs.sqlite3"
            queued = worker.queue_call(db, "enqueue", [
                "--task", "run local health check",
                "--payload", '{"tool_id":"team.health","input":{}}',
            ])
            outcome = worker.process_one(db, "test-worker", 120)
            self.assertEqual(outcome["status"], "succeeded")
            self.assertEqual(outcome["job_id"], queued["id"])
            self.assertEqual(outcome["result"]["status"], "ready")

    def test_execute_renews_lease_while_child_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import json,time,sys\ntime.sleep(1.2)\nsys.stdin.read()\nprint(json.dumps({'status':'ready','result':{}}))\n")
            calls = []
            with patch.object(worker, "RUNNER", runner_path):
                result = worker.execute({"operation": "invoke"}, heartbeat=lambda: calls.append("renew"),
                                         heartbeat_interval=0.05, timeout_seconds=3)
            self.assertEqual(result["status"], "ready")
            self.assertGreaterEqual(len(calls), 1)

    def test_execute_stops_child_when_lease_renewal_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import time,sys\nsys.stdin.read()\ntime.sleep(5)\n")
            def lost_lease():
                raise RuntimeError("lease lost")
            with patch.object(worker, "RUNNER", runner_path):
                with self.assertRaisesRegex(RuntimeError, "lease lost"):
                    worker.execute({"operation": "invoke"}, heartbeat=lost_lease,
                                   heartbeat_interval=0.1, timeout_seconds=10)

    def test_execute_enforces_hard_task_timeout_and_terminates_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import time,sys\nsys.stdin.read()\ntime.sleep(3)\n")
            with patch.object(worker, "RUNNER", runner_path):
                with self.assertRaisesRegex(TimeoutError, "execution deadline"):
                    worker.execute({"operation": "invoke"}, heartbeat_interval=1, timeout_seconds=1)

    def test_execute_deadline_applies_while_child_does_not_read_stdin(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import time\ntime.sleep(5)\n")
            payload = {"operation": "invoke", "input": {"data": "x" * 900_000}}
            started = worker.time.monotonic()
            with patch.object(worker, "RUNNER", runner_path):
                with self.assertRaisesRegex(TimeoutError, "execution deadline"):
                    worker.execute(payload, heartbeat_interval=1, timeout_seconds=1)
            self.assertLess(worker.time.monotonic() - started, 4)

    def test_execute_rejects_deeply_nested_runner_response(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import sys\\nsys.stdin.read()\\nsys.stdout.write('{\\\"nested\\\":' * 1_500 + '0' + '}' * 1_500)\\n")
            with patch.object(worker, "RUNNER", runner_path):
                with self.assertRaisesRegex(RuntimeError, "excessively nested"):
                    worker.execute({"operation": "invoke"}, timeout_seconds=3)

    def test_execute_rejects_unbounded_stdout_and_terminates_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner_path = self._runner(tmp, "import sys\nsys.stdin.read()\nsys.stdout.write('x' * 200000)\nsys.stdout.flush()\n")
            with patch.object(worker, "RUNNER", runner_path), patch.object(worker, "MAX_RUNNER_OUTPUT_BYTES", 1024):
                with self.assertRaisesRegex(RuntimeError, "output exceeded"):
                    worker.execute({"operation": "invoke"}, timeout_seconds=3)

    def test_execute_rejects_oversized_input_before_spawning_child(self):
        with patch.object(worker.subprocess, "Popen") as popen, patch.object(worker, "MAX_RUNNER_INPUT_BYTES", 32):
            with self.assertRaisesRegex(ValueError, "input exceeded"):
                worker.execute({"payload": "x" * 64})
            popen.assert_not_called()

    def test_execute_rejects_deeply_nested_input_before_spawning_child(self):
        request = {}
        cursor = request
        for _ in range(1_500):
            cursor["nested"] = {}
            cursor = cursor["nested"]
        with patch.object(worker.subprocess, "Popen") as popen:
            with self.assertRaisesRegex(ValueError, "valid JSON data"):
                worker.execute(request)
            popen.assert_not_called()

    def test_worker_stops_and_records_cancelled_job_when_cancelled_during_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "jobs.sqlite3"
            queued = worker.queue_call(db, "enqueue", [
                "--task", "cancel active worker", "--payload", '{"tool_id":"team.health","input":{}}',
            ])
            def cancel_during_execute(request, heartbeat=None, heartbeat_interval=30, timeout_seconds=900):
                worker.queue_call(db, "cancel", ["--id", queued["id"], "--reason", "operator stop"])
                if heartbeat:
                    heartbeat()
                raise AssertionError("heartbeat should stop cancelled execution")
            with patch.object(worker, "execute", side_effect=cancel_during_execute):
                outcome = worker.process_one(db, "cancel-worker", 120)
            self.assertEqual(outcome["status"], "cancelled")
            self.assertEqual(worker.queue_call(db, "check", ["--id", queued["id"]])["status"], "cancelled")

    def test_idle_queue_returns_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            outcome = worker.process_one(Path(tmp) / "empty.sqlite3", "test-worker", 120)
            self.assertEqual(outcome["status"], "idle")


if __name__ == "__main__":
    unittest.main()
