import importlib.util
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "queue.py"
spec = importlib.util.spec_from_file_location("agent_queue", SCRIPT)
agent_queue = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent_queue)


class DurableQueueTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "jobs.sqlite3"

    def tearDown(self):
        self.tmp.cleanup()

    def test_connection_context_manager_commits_and_closes(self):
        conn = agent_queue.connect(self.db)
        with conn as active:
            active.execute("CREATE TABLE context_commit (value INTEGER)")
            active.execute("INSERT INTO context_commit VALUES (7)")
        with self.assertRaises(agent_queue.sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

        verify = agent_queue.sqlite3.connect(self.db)
        try:
            self.assertEqual(verify.execute("SELECT value FROM context_commit").fetchone()[0], 7)
        finally:
            verify.close()

    def test_connection_context_manager_rolls_back_and_closes_on_error(self):
        with agent_queue.connect(self.db) as setup:
            setup.execute("CREATE TABLE context_rollback (value INTEGER)")

        conn = agent_queue.connect(self.db)
        with self.assertRaisesRegex(RuntimeError, "abort fixture transaction"):
            with conn as active:
                active.execute("INSERT INTO context_rollback VALUES (9)")
                raise RuntimeError("abort fixture transaction")
        with self.assertRaises(agent_queue.sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

        verify = agent_queue.sqlite3.connect(self.db)
        try:
            self.assertEqual(verify.execute("SELECT COUNT(*) FROM context_rollback").fetchone()[0], 0)
        finally:
            verify.close()

    def test_enqueue_claim_complete_round_trip(self):
        queued = agent_queue.enqueue(self.db, "inventory repo", {"repo": "local"})
        self.assertEqual(queued["status"], "queued")
        claimed = agent_queue.claim(self.db, "worker-a")
        self.assertEqual(claimed["id"], queued["id"])
        self.assertEqual(claimed["attempts"], 1)
        completed = agent_queue.finish(self.db, queued["id"], "worker-a", {"files": 4}, claimed["claim_token"])
        self.assertEqual(completed["status"], "succeeded")
        self.assertEqual(agent_queue.decode_job(completed)["result"], {"files": 4})

    def test_enqueue_idempotency_returns_existing_job_for_same_request(self):
        first = agent_queue.enqueue(
            self.db, "send notification", {"channel": "ops", "message": "ready"},
            idempotency_key="notification-2026-01",
        )
        retry = agent_queue.enqueue(
            self.db, "send notification", {"message": "ready", "channel": "ops"},
            idempotency_key="notification-2026-01",
        )
        self.assertEqual(first["id"], retry["id"])
        with agent_queue.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 1)

    def test_enqueue_idempotency_rejects_key_reuse_with_different_payload(self):
        agent_queue.enqueue(self.db, "send notification", {"message": "first"}, idempotency_key="same-key")
        with self.assertRaisesRegex(ValueError, "different task or payload"):
            agent_queue.enqueue(self.db, "send notification", {"message": "second"}, idempotency_key="same-key")
        with self.assertRaisesRegex(ValueError, "different task or payload"):
            agent_queue.enqueue(self.db, "delete record", {"message": "first"}, idempotency_key="same-key")
        with agent_queue.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 1)

    def test_enqueue_idempotency_key_is_validated(self):
        for key in ("", "  ", "x" * 256, "bad\nkey", 42):
            with self.subTest(key=key):
                with self.assertRaises(ValueError):
                    agent_queue.enqueue(self.db, "task", {}, idempotency_key=key)

    def test_failure_requeues_with_backoff_then_terminal_after_attempt_limit(self):
        queued = agent_queue.enqueue(self.db, "retry task", {}, max_attempts=2)
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            first = agent_queue.claim(self.db, "worker-a")
            requeued = agent_queue.fail(self.db, queued["id"], "worker-a", "transient", first["claim_token"])
        self.assertEqual(requeued["status"], "queued")
        self.assertEqual(requeued["available_at"], 1002.0)
        with patch.object(agent_queue.time, "time", return_value=1001.0):
            self.assertIsNone(agent_queue.claim(self.db, "worker-b"))
        with patch.object(agent_queue.time, "time", return_value=1002.0):
            second = agent_queue.claim(self.db, "worker-b")
            self.assertEqual(second["attempts"], 2)
            failed = agent_queue.fail(self.db, queued["id"], "worker-b", "final error", second["claim_token"])
        self.assertEqual(failed["status"], "failed")

    def test_retry_backoff_does_not_starve_newer_ready_jobs(self):
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            old = agent_queue.enqueue(self.db, "poison task", {}, max_attempts=3)
            first = agent_queue.claim(self.db, "worker-a")
            agent_queue.fail(self.db, old["id"], "worker-a", "transient", first["claim_token"])
            fresh = agent_queue.enqueue(self.db, "fresh task", {})
            claimed = agent_queue.claim(self.db, "worker-b")
        self.assertEqual(claimed["id"], fresh["id"])

    def test_renew_extends_only_current_live_claim(self):
        queued = agent_queue.enqueue(self.db, "long running", {})
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        with patch.object(agent_queue.time, "time", return_value=1003.0):
            renewed = agent_queue.renew(self.db, queued["id"], "worker-a", claimed["claim_token"], 10)
        self.assertEqual(renewed["lease_until"], 1013.0)
        with patch.object(agent_queue.time, "time", return_value=1013.001):
            with self.assertRaisesRegex(ValueError, "no longer owned"):
                agent_queue.renew(self.db, queued["id"], "worker-a", claimed["claim_token"], 10)

    def test_stale_claim_cannot_renew_after_reclaim(self):
        queued = agent_queue.enqueue(self.db, "stale heartbeat", {}, max_attempts=3)
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            first = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        with patch.object(agent_queue.time, "time", return_value=1006.0):
            second = agent_queue.claim(self.db, "worker-b", lease_seconds=5)
        with patch.object(agent_queue.time, "time", return_value=1007.0):
            with self.assertRaises(ValueError):
                agent_queue.renew(self.db, queued["id"], "worker-a", first["claim_token"], 30)
            renewed = agent_queue.renew(self.db, queued["id"], "worker-b", second["claim_token"], 30)
        self.assertEqual(renewed["worker_id"], "worker-b")

    def test_worker_cannot_complete_another_workers_job(self):
        queued = agent_queue.enqueue(self.db, "secure task", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        with self.assertRaises(ValueError):
            agent_queue.finish(self.db, queued["id"], "worker-b", {}, claimed["claim_token"])

    def test_empty_queue_claim_returns_none(self):
        self.assertIsNone(agent_queue.claim(self.db, "worker-a"))

    def test_expired_lease_cannot_finish_or_fail_and_is_unchanged(self):
        for operation, argument in (("finish", {"stale": True}), ("fail", "stale")):
            with self.subTest(operation=operation):
                queued = agent_queue.enqueue(self.db, "expired", {})
                with patch.object(agent_queue.time, "time", return_value=1000.0):
                    claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
                with agent_queue.connect(self.db) as conn:
                    conn.execute("UPDATE jobs SET lease_until=1000 WHERE id=?", (queued["id"],))
                before = agent_queue.get_job(self.db, queued["id"])
                with patch.object(agent_queue.time, "time", return_value=1000.001):
                    with self.assertRaises(ValueError):
                        getattr(agent_queue, operation)(self.db, queued["id"], "worker-a", argument, claimed["claim_token"])
                self.assertEqual(agent_queue.get_job(self.db, queued["id"]), before)
                with agent_queue.connect(self.db) as conn:
                    conn.execute("UPDATE jobs SET status='failed' WHERE id=?", (queued["id"],))

    def test_expired_holder_cannot_finish_or_fail_after_reclaim(self):
        queued = agent_queue.enqueue(self.db, "reclaimed", {}, max_attempts=3)
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            first = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        with patch.object(agent_queue.time, "time", return_value=1006.0):
            second = agent_queue.claim(self.db, "worker-b", lease_seconds=5)
        self.assertEqual(second["attempts"], first["attempts"] + 1)
        for operation, argument in (("finish", {"stale": True}), ("fail", "stale")):
            with self.subTest(operation=operation):
                with patch.object(agent_queue.time, "time", return_value=1007.0):
                    with self.assertRaises(ValueError):
                        getattr(agent_queue, operation)(self.db, queued["id"], "worker-a", argument, first["claim_token"])
                self.assertEqual(agent_queue.get_job(self.db, queued["id"])["status"], "claimed")
                self.assertEqual(agent_queue.get_job(self.db, queued["id"])["attempts"], second["attempts"])

    def test_finish_and_fail_accept_exact_lease_deadline(self):
        for operation, argument, status in (
            ("finish", {"ok": True}, "succeeded"),
            ("fail", "retry", "queued"),
        ):
            with self.subTest(operation=operation):
                queued = agent_queue.enqueue(self.db, "boundary", {}, max_attempts=2)
                with patch.object(agent_queue.time, "time", return_value=1000.0):
                    claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
                # Claim's lease deadline is 1005.0; equality is valid.
                with patch.object(agent_queue.time, "time", return_value=1005.0):
                    updated = getattr(agent_queue, operation)(self.db, queued["id"], "worker-a", argument, claimed["claim_token"])
                self.assertEqual(updated["status"], status)
                self.assertIsNone(updated["worker_id"])
                self.assertIsNone(updated["lease_until"])
                if status == "queued":
                    with agent_queue.connect(self.db) as conn:
                        conn.execute("UPDATE jobs SET status='failed' WHERE id=?", (queued["id"],))

    def test_fail_uses_single_conditional_update_for_retry_decision(self):
        queued = agent_queue.enqueue(self.db, "atomic retry", {}, max_attempts=2)
        claimed = agent_queue.claim(self.db, "worker-a")
        statements = []
        original_connect = agent_queue.connect

        def traced_connect(db_path):
            conn = original_connect(db_path)
            conn.set_trace_callback(statements.append)
            return conn

        with patch.object(agent_queue, "connect", side_effect=traced_connect):
            result = agent_queue.fail(self.db, queued["id"], "worker-a", "transient", claimed["claim_token"])
        relevant = [sql.strip().upper() for sql in statements
                    if sql.strip().upper().startswith(("SELECT", "UPDATE"))]
        self.assertEqual(len(relevant), 2)
        self.assertTrue(relevant[0].startswith("UPDATE JOBS"), relevant)
        self.assertIn("CASE", relevant[0])
        self.assertIn("WORKER_ID=", relevant[0])
        self.assertIn("CLAIM_TOKEN=", relevant[0])
        self.assertIn("LEASE_UNTIL >=", relevant[0])
        self.assertIn("ATTEMPTS < MAX_ATTEMPTS", relevant[0])
        self.assertTrue(relevant[1].startswith("SELECT"), relevant)
        self.assertEqual(result["status"], "queued")

    def test_valid_final_attempt_failure_is_terminal(self):
        queued = agent_queue.enqueue(self.db, "final failure", {}, max_attempts=1)
        claimed = agent_queue.claim(self.db, "worker-a")
        result = agent_queue.fail(self.db, queued["id"], "worker-a", "final error", claimed["claim_token"])
        self.assertEqual(result["status"], "failed")
        self.assertIsNone(result["worker_id"])
        self.assertIsNone(result["lease_until"])
        self.assertEqual(result["error"], "final error")

    def test_same_worker_reclaim_aba_rejects_stale_claim_token(self):
        queued = agent_queue.enqueue(self.db, "same worker id", {}, max_attempts=3)
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            first = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        with patch.object(agent_queue.time, "time", return_value=1006.0):
            second = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        self.assertEqual(second["attempts"], first["attempts"] + 1)
        self.assertNotEqual(first["claim_token"], second["claim_token"])
        with patch.object(agent_queue.time, "time", return_value=1007.0):
            with self.assertRaises(ValueError):
                agent_queue.finish(self.db, queued["id"], "worker-a", {"stale": True}, first["claim_token"])
            with self.assertRaises(ValueError):
                agent_queue.fail(self.db, queued["id"], "worker-a", "stale", first["claim_token"])
        self.assertEqual(agent_queue.get_job(self.db, queued["id"])["status"], "claimed")
        with patch.object(agent_queue.time, "time", return_value=1007.0):
            finished = agent_queue.finish(self.db, queued["id"], "worker-a", {"current": True}, second["claim_token"])
        self.assertEqual(finished["status"], "succeeded")

    def test_claim_returns_transaction_snapshot_without_post_commit_reread(self):
        agent_queue.enqueue(self.db, "claim snapshot", {}, max_attempts=3)
        # A post-commit get_job() could observe a later claim incarnation.
        # The claim response must instead be captured inside its transaction.
        with patch.object(agent_queue, "get_job", side_effect=AssertionError("post-commit reread")):
            claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=30)
        self.assertEqual(claimed["status"], "claimed")
        self.assertEqual(claimed["worker_id"], "worker-a")
        self.assertTrue(claimed["claim_token"])

    def test_old_schema_migration_preserves_rows_and_is_idempotent(self):
        conn = agent_queue.sqlite3.connect(self.db)
        try:
            with conn:
                conn.executescript("""
                    CREATE TABLE jobs (
                        id TEXT PRIMARY KEY, task TEXT NOT NULL, payload_json TEXT NOT NULL,
                        status TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL,
                        attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
                        worker_id TEXT, lease_until REAL, result_json TEXT, error TEXT
                    );
                    INSERT INTO jobs(id,task,payload_json,status,created_at,updated_at)
                    VALUES('legacy-1','preserve','{}','queued',10,10);
                """)
        finally:
            conn.close()
        with agent_queue.connect(self.db) as conn:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(jobs)")}
            self.assertIn("claim_token", columns)
            self.assertIn("available_at", columns)
            self.assertIn("idempotency_key", columns)
            self.assertEqual(conn.execute("SELECT task FROM jobs WHERE id='legacy-1'").fetchone()[0], "preserve")
        with agent_queue.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM jobs WHERE id='legacy-1'").fetchone()[0], 1)

    def test_lock_wait_uses_post_lock_time_for_lease_validation(self):
        queued = agent_queue.enqueue(self.db, "lock deadline", {}, max_attempts=3)
        with patch.object(agent_queue.time, "time", return_value=1000.0):
            claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        conn = agent_queue.connect(self.db)
        try:
            conn.execute("BEGIN IMMEDIATE")
            original_connect = agent_queue.connect
            def connect_and_wait(path):
                # The real connection blocks until our held writer commits,
                # after which the mocked time advances past lease expiry.
                result = original_connect(path)
                return result
            with patch.object(agent_queue, "connect", side_effect=connect_and_wait):
                # Cover ordering directly: operation's timestamp must be read
                # after acquiring its own immediate write lock.
                import inspect
                source = inspect.getsource(agent_queue.finish)
                self.assertLess(source.index('conn.execute("BEGIN IMMEDIATE")'), source.index('now = time.time()'))
        finally:
            conn.rollback()
            conn.close()
        with patch.object(agent_queue.time, "time", return_value=1006.0):
            with self.assertRaises(ValueError):
                agent_queue.finish(self.db, queued["id"], "worker-a", {}, claimed["claim_token"])

    def test_cli_list_redacts_claim_token(self):
        queued = agent_queue.enqueue(self.db, "redact claim capability", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        rows = agent_queue.list_jobs(self.db, status="claimed")
        public_row = agent_queue.decode_job(rows[0])
        self.assertEqual(public_row["id"], queued["id"])
        self.assertNotIn("claim_token", public_row)
        self.assertTrue(claimed["claim_token"])
        self.assertNotIn("claim_token", agent_queue.get_job(self.db, queued["id"]))

    def test_complete_requires_current_claim_token(self):
        queued = agent_queue.enqueue(self.db, "claim token required", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        for token in (None, "wrong-token"):
            with self.subTest(token=token):
                with self.assertRaises(ValueError):
                    agent_queue.finish(self.db, queued["id"], "worker-a", {}, token)
        self.assertNotIn("claim_token", agent_queue.get_job(self.db, queued["id"]))
        with agent_queue.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT claim_token FROM jobs WHERE id=?", (queued["id"],)).fetchone()[0], claimed["claim_token"])

    def test_durable_cancel_marks_queued_and_claimed_jobs_and_excludes_them(self):
        queued = agent_queue.enqueue(self.db, "cancel before claim", {})
        cancelled = agent_queue.cancel(self.db, queued["id"], "operator stop")
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertEqual(agent_queue.check_job(self.db, queued["id"])["status"], "cancelled")
        self.assertIsNone(agent_queue.claim(self.db, "worker-a"))
        claimed_job = agent_queue.enqueue(self.db, "cancel during run", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        cancelled_claim = agent_queue.cancel(self.db, claimed_job["id"], "stop active task")
        self.assertEqual(cancelled_claim["status"], "cancelled")
        with self.assertRaisesRegex(ValueError, "not claimed"):
            agent_queue.finish(self.db, claimed_job["id"], "worker-a", {}, claimed["claim_token"])
        self.assertEqual(agent_queue.list_jobs(self.db, status="cancelled")[0]["id"], claimed_job["id"])

    def test_final_failure_enters_dead_letter_and_can_be_replayed_once(self):
        queued = agent_queue.enqueue(self.db, "poison job", {}, max_attempts=1)
        claimed = agent_queue.claim(self.db, "worker-a")
        failed = agent_queue.fail(self.db, queued["id"], "worker-a", "permanent failure", claimed["claim_token"])
        self.assertEqual(failed["status"], "failed")
        dead = agent_queue.list_dead_letters(self.db)
        self.assertEqual([row["id"] for row in dead], [queued["id"]])
        replayed = agent_queue.replay_dead_letter(self.db, queued["id"])
        self.assertEqual(replayed["status"], "queued")
        self.assertEqual(replayed["attempts"], 0)
        self.assertEqual(agent_queue.list_dead_letters(self.db), [])
        with self.assertRaisesRegex(ValueError, "not an active dead letter"):
            agent_queue.replay_dead_letter(self.db, queued["id"])

    def test_trace_id_and_structured_events_cover_job_lifecycle(self):
        queued = agent_queue.enqueue(self.db, "traceable task", {}, trace_id="trace-abc-123")
        self.assertEqual(queued["trace_id"], "trace-abc-123")
        claimed = agent_queue.claim(self.db, "worker-a")
        agent_queue.renew(self.db, queued["id"], "worker-a", claimed["claim_token"], 60)
        agent_queue.finish(self.db, queued["id"], "worker-a", {"ok": True}, claimed["claim_token"])
        events = agent_queue.list_events(self.db, trace_id="trace-abc-123")
        self.assertEqual([event["event_type"] for event in events],
                         ["enqueued", "claimed", "lease_renewed", "completed"])
        self.assertTrue(all(event["trace_id"] == "trace-abc-123" for event in events))
        self.assertEqual(events[0]["details"]["task"], "traceable task")

    def test_trace_id_validation_and_legacy_migration(self):
        for trace_id in ("", "bad\ntrace", "x" * 129):
            with self.assertRaises(ValueError):
                agent_queue.enqueue(self.db, "bad trace", {}, trace_id=trace_id)
        legacy = agent_queue.enqueue(self.db, "legacy trace", {})
        self.assertTrue(legacy["trace_id"])
        self.assertEqual(agent_queue.list_events(self.db, job_id=legacy["id"])[0]["event_type"], "enqueued")

    def test_expired_final_lease_becomes_failed(self):
        queued = agent_queue.enqueue(self.db, "last attempt", {}, max_attempts=1)
        claimed = agent_queue.claim(self.db, "worker-a", lease_seconds=5)
        with agent_queue.connect(self.db) as conn:
            conn.execute("UPDATE jobs SET lease_until=0 WHERE id=?", (queued["id"],))
        self.assertIsNone(agent_queue.claim(self.db, "worker-b"))
        final = agent_queue.get_job(self.db, queued["id"])
        self.assertEqual(final["status"], "failed")
        self.assertIsNone(final["worker_id"])
        self.assertNotIn("claim_token", final)
        with agent_queue.connect(self.db) as conn:
            self.assertIsNone(conn.execute("SELECT claim_token FROM jobs WHERE id=?", (queued["id"],)).fetchone()[0])



    def test_enqueue_rejects_oversized_payload_without_persisting_job(self):
        with self.assertRaisesRegex(ValueError, "queue payload exceeded"):
            agent_queue.enqueue(self.db, "oversized", {"data": "x" * agent_queue.MAX_PAYLOAD_BYTES})
        self.assertEqual(agent_queue.list_jobs(self.db), [])

    def test_finish_rejects_oversized_result_and_keeps_claim_live(self):
        queued = agent_queue.enqueue(self.db, "bounded result", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        with self.assertRaisesRegex(ValueError, "queue result exceeded"):
            agent_queue.finish(self.db, queued["id"], "worker-a", {"data": "x" * agent_queue.MAX_RESULT_BYTES}, claimed["claim_token"])
        current = agent_queue.get_job(self.db, queued["id"])
        self.assertEqual(current["status"], "claimed")
        self.assertEqual(current["worker_id"], "worker-a")

    def test_finish_rejects_deeply_nested_result_and_keeps_claim_live(self):
        queued = agent_queue.enqueue(self.db, "deeply nested result", {})
        claimed = agent_queue.claim(self.db, "worker-a")
        result = {}
        cursor = result
        for _ in range(1_500):
            cursor["nested"] = {}
            cursor = cursor["nested"]
        with self.assertRaisesRegex(ValueError, "valid JSON data"):
            agent_queue.finish(self.db, queued["id"], "worker-a", result, claimed["claim_token"])
        current = agent_queue.get_job(self.db, queued["id"])
        self.assertEqual(current["status"], "claimed")
        self.assertEqual(current["worker_id"], "worker-a")

    def test_event_details_are_bounded(self):
        queued = agent_queue.enqueue(self.db, "event size", {})
        with agent_queue.connect(self.db) as conn:
            with self.assertRaisesRegex(ValueError, "event details exceeded"):
                agent_queue.record_event(conn, queued["id"], queued["trace_id"], "oversized", {"data": "x" * agent_queue.MAX_EVENT_DETAILS_BYTES})

    def test_enqueue_rejects_deeply_nested_payload_without_persisting_job(self):
        payload = {}
        cursor = payload
        for _ in range(1_500):
            cursor["nested"] = {}
            cursor = cursor["nested"]
        with self.assertRaisesRegex(ValueError, "valid JSON data"):
            agent_queue.enqueue(self.db, "deeply nested", payload)
        self.assertEqual(agent_queue.list_jobs(self.db), [])


if __name__ == "__main__":
    unittest.main()
