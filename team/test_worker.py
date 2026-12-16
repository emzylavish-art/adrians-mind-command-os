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
        calls = []
        def heartbeat():
            calls.append("renew")
        with patch.object(worker.subprocess, "Popen") as popen:
            child = popen.return_value
            child.poll.return_value = 0
            child.communicate.side_effect = [
                worker.subprocess.TimeoutExpired("runner", 1),
                ('{"status":"ready","result":{}}', ""),
            ]
            child.returncode = 0
            child.communicate.return_value = ('{"status":"ready","result":{}}', "")
            result = worker.execute({"operation": "invoke"}, heartbeat=heartbeat, heartbeat_interval=1)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(calls, ["renew"])

    def test_execute_stops_child_when_lease_renewal_fails(self):
        with patch.object(worker.subprocess, "Popen") as popen:
            child = popen.return_value
            child.poll.return_value = 0
            child.communicate.side_effect = [
                worker.subprocess.TimeoutExpired("runner", 1),
                ("", ""),
            ]
            def lost_lease():
                raise RuntimeError("lease lost")
            with self.assertRaisesRegex(RuntimeError, "lease lost"):
                worker.execute({"operation": "invoke"}, heartbeat=lost_lease, heartbeat_interval=1)
            child.terminate.assert_called_once()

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

    def test_execute_enforces_hard_task_timeout_and_terminates_child(self):
        with patch.object(worker.time, "monotonic", side_effect=[0.0, 10.0]):
            with patch.object(worker.subprocess, "Popen") as popen:
                child = popen.return_value
                child.poll.return_value = 0
                child.communicate.side_effect = [
                    worker.subprocess.TimeoutExpired("runner", 2),
                    ("", ""),
                ]
                with self.assertRaisesRegex(TimeoutError, "execution deadline"):
                    worker.execute({"operation": "invoke"}, heartbeat_interval=2, timeout_seconds=5)
                child.terminate.assert_called_once()
                self.assertEqual(child.communicate.call_count, 2)

    def test_idle_queue_returns_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            outcome = worker.process_one(Path(tmp) / "empty.sqlite3", "test-worker", 120)
            self.assertEqual(outcome["status"], "idle")


if __name__ == "__main__":
    unittest.main()
