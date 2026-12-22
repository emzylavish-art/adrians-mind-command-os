#!/usr/bin/env python3
"""SQLite-backed durable task queue for local Mind Command OS workers.

The queue stores task data and lease state. It never executes queued payloads.
Worker implementations must validate the task and invoke permitted tools separately.
"""
import argparse
import json
import sqlite3
import sys
import time
import uuid
from pathlib import Path

from json_bounds import validate_json_depth

DEFAULT_DB = Path(__file__).resolve().parent / "queue.sqlite3"
MAX_PAYLOAD_BYTES = 1_000_000
MAX_RESULT_BYTES = 2_000_000
MAX_EVENT_DETAILS_BYTES = 64_000


class QueueConnection(sqlite3.Connection):
    """Commit/roll back with a context manager, then release the SQLite handle."""

    def __exit__(self, exc_type, exc_value, traceback):
        try:
            return super().__exit__(exc_type, exc_value, traceback)
        finally:
            self.close()


def connect(db_path):
    connection = sqlite3.connect(str(db_path), timeout=30, factory=QueueConnection)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA busy_timeout=30000")
    connection.executescript("""
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY,
            task TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('queued','claimed','succeeded','failed')),
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            available_at REAL NOT NULL DEFAULT 0,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 3,
            worker_id TEXT,
            claim_token TEXT,
            lease_until REAL,
            result_json TEXT,
            error TEXT,
            idempotency_key TEXT,
            trace_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_jobs_claim
        ON jobs(status, created_at, lease_until);
        CREATE TABLE IF NOT EXISTS dead_letters (
            job_id TEXT PRIMARY KEY, dead_lettered_at REAL NOT NULL, reason TEXT NOT NULL,
            replay_count INTEGER NOT NULL DEFAULT 0, replayed_at REAL
        );
        CREATE TABLE IF NOT EXISTS job_events (
            event_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, trace_id TEXT NOT NULL,
            event_type TEXT NOT NULL, details_json TEXT NOT NULL, created_at REAL NOT NULL
        );
    """)
    # Serialize additive schema migration after sqlite3.executescript has run.
    try:
        connection.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in connection.execute("PRAGMA table_info(jobs)")}
        if "claim_token" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN claim_token TEXT")
        if "available_at" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN available_at REAL NOT NULL DEFAULT 0")
            connection.execute("UPDATE jobs SET available_at=updated_at")
        if "idempotency_key" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN idempotency_key TEXT")
        if "cancelled_at" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN cancelled_at REAL")
        if "cancel_reason" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN cancel_reason TEXT")
        if "trace_id" not in columns:
            connection.execute("ALTER TABLE jobs ADD COLUMN trace_id TEXT")
        connection.execute("UPDATE jobs SET trace_id=id WHERE trace_id IS NULL")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_jobs_trace_id ON jobs(trace_id)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id,created_at)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_job_events_trace ON job_events(trace_id,created_at)")
        connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency ON jobs(idempotency_key) WHERE idempotency_key IS NOT NULL")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, available_at, created_at)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_jobs_lease_expiry ON jobs(status, lease_until)")
        connection.commit()
    except Exception:
        connection.rollback()
        connection.close()
        raise
    return connection


def _bounded_json(value, limit, label):
    try:
        validate_json_depth(value, label)
        encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise ValueError(f"{label} must contain valid JSON data") from None
    if len(encoded.encode("utf-8")) > limit:
        raise ValueError(f"{label} exceeded the {limit}-byte limit")
    return encoded


def record_event(conn, job_id, trace_id, event_type, details=None, created_at=None):
    details_json = _bounded_json(details or {}, MAX_EVENT_DETAILS_BYTES, "event details")
    conn.execute(
        "INSERT INTO job_events(event_id,job_id,trace_id,event_type,details_json,created_at) VALUES(?,?,?,?,?,?)",
        (uuid.uuid4().hex, job_id, trace_id, event_type, details_json, created_at or time.time()),
    )


def enqueue(db_path, task, payload, max_attempts=3, idempotency_key=None, trace_id=None):
    if not isinstance(task, str) or not task.strip():
        raise ValueError("task must be a non-empty string")
    if not isinstance(payload, dict):
        raise ValueError("payload must be a JSON object")
    if not isinstance(max_attempts, int) or isinstance(max_attempts, bool) or max_attempts < 1 or max_attempts > 20:
        raise ValueError("max_attempts must be between 1 and 20")
    if idempotency_key is not None and (
        not isinstance(idempotency_key, str) or not idempotency_key.strip()
        or len(idempotency_key) > 255 or any(ord(char) < 32 for char in idempotency_key)
    ):
        raise ValueError("idempotency_key must be 1..255 printable characters")
    if trace_id is not None and (
        not isinstance(trace_id, str) or not trace_id.strip()
        or len(trace_id) > 128 or any(ord(char) < 32 for char in trace_id)
    ):
        raise ValueError("trace_id must be 1..128 printable characters")
    trace_id = trace_id or uuid.uuid4().hex
    task = task.strip()
    payload_json = _bounded_json(payload, MAX_PAYLOAD_BYTES, "queue payload")
    now = time.time()
    job_id = str(uuid.uuid4())
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        if idempotency_key is not None:
            existing = conn.execute(
                """SELECT id,task,payload_json,status,created_at,updated_at,available_at,attempts,
                          max_attempts,worker_id,lease_until,result_json,error,idempotency_key,trace_id
                   FROM jobs WHERE idempotency_key=?""",
                (idempotency_key,),
            ).fetchone()
            if existing:
                if existing["task"] != task or json.loads(existing["payload_json"]) != payload:
                    raise ValueError("idempotency_key was already used with a different task or payload")
                return dict(existing)
        conn.execute(
            """INSERT INTO jobs(id,task,payload_json,status,created_at,updated_at,available_at,max_attempts,idempotency_key,trace_id)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            # Zero means immediately eligible; retry failures set a future due time.
            (job_id, task, payload_json, "queued", now, now, 0, max_attempts, idempotency_key, trace_id),
        )
        record_event(conn, job_id, trace_id, "enqueued", {"task": task, "max_attempts": max_attempts}, now)
    return get_job(db_path, job_id)


def get_job(db_path, job_id):
    """Return job metadata without exposing a live claim capability."""
    with connect(db_path) as conn:
        row = conn.execute(
            """SELECT id,task,payload_json,status,created_at,updated_at,available_at,attempts,
                      max_attempts,worker_id,lease_until,result_json,error,idempotency_key,trace_id,
                      cancelled_at,cancel_reason
               FROM jobs WHERE id=?""",
            (job_id,),
        ).fetchone()
    return dict(row) if row else None


def claim(db_path, worker_id, lease_seconds=120):
    if not isinstance(worker_id, str) or not worker_id.strip():
        raise ValueError("worker_id must be a non-empty string")
    if not isinstance(lease_seconds, int) or not 5 <= lease_seconds <= 3600:
        raise ValueError("lease_seconds must be between 5 and 3600")
    conn = connect(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        # Sample time after acquiring SQLite's write lock, so lock waits cannot
        # create an already-expired lease or validate a post-expiry finish.
        now = time.time()
        # A final-attempt lease that expires is terminal; don't strand it as claimed.
        conn.execute(
            """UPDATE jobs SET status='failed',worker_id=NULL,claim_token=NULL,lease_until=NULL,
               error=COALESCE(error,'Lease expired after final attempt'),updated_at=?
               WHERE status='claimed' AND lease_until < ? AND attempts >= max_attempts AND cancelled_at IS NULL""",
            (now, now),
        )
        conn.execute("""INSERT OR IGNORE INTO dead_letters(job_id,dead_lettered_at,reason)
                       SELECT id,updated_at,COALESCE(error,'Lease expired after final attempt')
                       FROM jobs WHERE status='failed' AND attempts >= max_attempts AND cancelled_at IS NULL""")
        row = conn.execute(
            """SELECT * FROM jobs
               WHERE attempts < max_attempts AND cancelled_at IS NULL AND
                 ((status='queued' AND available_at <= ?) OR (status='claimed' AND lease_until < ?))
               ORDER BY available_at ASC, created_at ASC LIMIT 1""",
            (now, now),
        ).fetchone()
        if row is None:
            conn.commit()
            return None
        lease_until = now + lease_seconds
        claim_token = uuid.uuid4().hex
        conn.execute(
            """UPDATE jobs SET status='claimed',worker_id=?,claim_token=?,lease_until=?,
               attempts=attempts+1,updated_at=? WHERE id=?""",
            (worker_id.strip(), claim_token, lease_until, now, row["id"]),
        )
        claimed = dict(conn.execute("SELECT * FROM jobs WHERE id=?", (row["id"],)).fetchone())
        record_event(conn, row["id"], claimed["trace_id"], "claimed", {"worker_id": worker_id.strip(), "attempt": claimed["attempts"], "lease_until": lease_until}, now)
        conn.commit()
        return claimed
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def renew(db_path, job_id, worker_id, claim_token, lease_seconds=120):
    """Extend only a live claim held by this worker and exact claim token."""
    if not isinstance(claim_token, str) or not claim_token:
        raise ValueError("claim_token is required")
    if not isinstance(lease_seconds, int) or not 5 <= lease_seconds <= 3600:
        raise ValueError("lease_seconds must be between 5 and 3600")
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        cursor = conn.execute(
            """UPDATE jobs SET lease_until=?,updated_at=?
               WHERE id=? AND status='claimed' AND worker_id=? AND claim_token=?
                 AND lease_until >= ? AND attempts >= 1 AND attempts <= max_attempts
                 AND cancelled_at IS NULL""",
            (now + lease_seconds, now, job_id, worker_id, claim_token, now),
        )
        if cursor.rowcount != 1:
            raise ValueError("job lease is no longer owned by this worker")
        row = conn.execute(
            """SELECT id,task,payload_json,status,created_at,updated_at,available_at,
                      attempts,max_attempts,worker_id,lease_until,result_json,error,trace_id
               FROM jobs WHERE id=?""", (job_id,)
        ).fetchone()
        result = dict(row)
        record_event(conn, job_id, result["trace_id"], "lease_renewed", {"worker_id": worker_id, "lease_until": now + lease_seconds}, now)
        return result


def finish(db_path, job_id, worker_id, result, claim_token=None):
    """Finish only this exact claim incarnation while its lease is valid.

    Claim tokens fence a reclaimed job even when the same worker ID is reused.
    Time is sampled after taking the SQLite write lock; equality at the lease
    deadline remains valid, matching claim()'s strict-expiry boundary.
    """
    if not isinstance(claim_token, str) or not claim_token:
        raise ValueError("claim_token is required")
    result_json = _bounded_json(result, MAX_RESULT_BYTES, "queue result")
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        cursor = conn.execute(
            """UPDATE jobs SET status='succeeded',result_json=?,updated_at=?,
               worker_id=NULL,claim_token=NULL,lease_until=NULL,error=NULL
               WHERE id=? AND status='claimed' AND worker_id=? AND claim_token=?
                 AND lease_until >= ? AND attempts >= 1
                 AND attempts <= max_attempts AND cancelled_at IS NULL""",
            (result_json, now, job_id, worker_id, claim_token, now),
        )
        if cursor.rowcount != 1:
            raise ValueError("job is not claimed by this worker")
        completed = dict(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
        record_event(conn, job_id, completed["trace_id"], "completed", {"worker_id": worker_id}, now)
    return completed


def fail(db_path, job_id, worker_id, error, claim_token=None):
    """Fail/requeue only this claim incarnation with one conditional update."""
    if not isinstance(claim_token, str) or not claim_token:
        raise ValueError("claim_token is required")
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        cursor = conn.execute(
            """UPDATE jobs
               SET status=CASE
                     WHEN attempts < max_attempts THEN 'queued'
                     ELSE 'failed'
                   END,
                   available_at=CASE WHEN attempts < max_attempts THEN ? + MIN(300, (1 << MIN(attempts, 9))) ELSE ? END,
                   error=?,updated_at=?,worker_id=NULL,claim_token=NULL,lease_until=NULL
               WHERE id=? AND status='claimed' AND worker_id=? AND claim_token=?
                 AND lease_until >= ? AND attempts >= 1
                 AND attempts <= max_attempts AND cancelled_at IS NULL""",
            (now, now, str(error)[:2000], now, job_id, worker_id, claim_token, now),
        )
        if cursor.rowcount != 1:
            raise ValueError("job is not claimed by this worker")
        updated = dict(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
        if updated["status"] == "failed":
            conn.execute("""INSERT INTO dead_letters(job_id,dead_lettered_at,reason,replay_count,replayed_at)
                           VALUES(?,?,?,?,NULL) ON CONFLICT(job_id) DO UPDATE SET
                           dead_lettered_at=excluded.dead_lettered_at,reason=excluded.reason,replayed_at=NULL""",
                         (job_id, now, str(error)[:2000], 0))
        record_event(conn, job_id, updated["trace_id"], "dead_lettered" if updated["status"] == "failed" else "retry_scheduled", {"error": str(error)[:2000], "status": updated["status"], "attempts": updated["attempts"]}, now)
    return updated


def cancel(db_path, job_id, reason="Cancelled by operator"):
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if row is None:
            raise ValueError("job not found")
        if row["cancelled_at"] is not None:
            result = dict(row)
            result["status"] = "cancelled"
            return result
        if row["status"] not in {"queued", "claimed"}:
            raise ValueError("only queued or claimed jobs can be cancelled")
        conn.execute("UPDATE jobs SET cancelled_at=?,cancel_reason=?,updated_at=?,worker_id=NULL,claim_token=NULL,lease_until=NULL WHERE id=? AND cancelled_at IS NULL AND status IN ('queued','claimed')", (now, str(reason)[:1000], now, job_id))
        result = dict(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
        record_event(conn, job_id, result["trace_id"], "cancelled", {"reason": str(reason)[:1000]}, now)
        result["status"] = "cancelled"
        return result


def check_job(db_path, job_id):
    job = get_job(db_path, job_id)
    if job and job.get("cancelled_at") is not None:
        job["status"] = "cancelled"
    return job


def list_dead_letters(db_path, limit=100):
    if not isinstance(limit, int) or not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    with connect(db_path) as conn:
        rows = conn.execute("""SELECT j.*,d.dead_lettered_at,d.reason AS dead_letter_reason,d.replay_count,d.replayed_at
                              FROM dead_letters d JOIN jobs j ON j.id=d.job_id
                              WHERE d.replayed_at IS NULL ORDER BY d.dead_lettered_at DESC LIMIT ?""", (limit,)).fetchall()
    return [dict(row) for row in rows]


def replay_dead_letter(db_path, job_id):
    with connect(db_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now = time.time()
        row = conn.execute("SELECT j.status,d.replayed_at FROM jobs j JOIN dead_letters d ON d.job_id=j.id WHERE j.id=?", (job_id,)).fetchone()
        if row is None or row["replayed_at"] is not None or row["status"] != "failed":
            raise ValueError("job is not an active dead letter")
        conn.execute("UPDATE jobs SET status='queued',attempts=0,available_at=?,error=NULL,updated_at=?,worker_id=NULL,claim_token=NULL,lease_until=NULL WHERE id=? AND status='failed'", (now, now, job_id))
        conn.execute("UPDATE dead_letters SET replayed_at=?,replay_count=replay_count+1 WHERE job_id=?", (now, job_id))
        replayed = dict(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
        record_event(conn, job_id, replayed["trace_id"], "replayed", {"replay_count": conn.execute("SELECT replay_count FROM dead_letters WHERE job_id=?", (job_id,)).fetchone()[0]}, now)
        return replayed


def list_jobs(db_path, status=None, limit=100):
    if status and status not in {"queued", "claimed", "succeeded", "failed", "cancelled"}:
        raise ValueError("invalid status")
    if not isinstance(limit, int) or not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    columns = "id,task,payload_json,status,created_at,updated_at,available_at,attempts,max_attempts,worker_id,lease_until,result_json,error,idempotency_key,trace_id,cancelled_at,cancel_reason"
    with connect(db_path) as conn:
        if status == "cancelled":
            rows = conn.execute(f"SELECT {columns} FROM jobs WHERE cancelled_at IS NOT NULL ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        elif status:
            rows = conn.execute(f"SELECT {columns} FROM jobs WHERE status=? AND cancelled_at IS NULL ORDER BY created_at DESC LIMIT ?",
                                (status, limit)).fetchall()
        else:
            rows = conn.execute(f"SELECT {columns} FROM jobs ORDER BY created_at DESC LIMIT ?",
                                (limit,)).fetchall()
    return [dict(row) for row in rows]


def list_events(db_path, job_id=None, trace_id=None, limit=100):
    if job_id is not None and (not isinstance(job_id, str) or not job_id.strip()):
        raise ValueError("job_id must be a non-empty string")
    if trace_id is not None and (not isinstance(trace_id, str) or not trace_id.strip()):
        raise ValueError("trace_id must be a non-empty string")
    if not isinstance(limit, int) or not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    if job_id is None and trace_id is None:
        raise ValueError("events requires job_id or trace_id")
    with connect(db_path) as conn:
        if job_id is not None:
            rows = conn.execute("SELECT * FROM job_events WHERE job_id=? ORDER BY created_at,event_id LIMIT ?", (job_id, limit)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM job_events WHERE trace_id=? ORDER BY created_at,event_id LIMIT ?", (trace_id, limit)).fetchall()
    return [{**dict(row), "details": json.loads(row["details_json"])} for row in rows]


def decode_job(job, *, include_claim_token=False):
    if job is None:
        return None
    if job.get("cancelled_at") is not None:
        job["status"] = "cancelled"
    if not include_claim_token:
        job.pop("claim_token", None)
    job["payload"] = json.loads(job.pop("payload_json"))
    if job.get("result_json") is not None:
        job["result"] = json.loads(job.pop("result_json"))
    else:
        job.pop("result_json", None)
    return job


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=str(DEFAULT_DB))
    sub = parser.add_subparsers(dest="command", required=True)
    add = sub.add_parser("enqueue")
    add.add_argument("--task", required=True)
    add.add_argument("--payload", default="{}")
    add.add_argument("--max-attempts", type=int, default=3)
    add.add_argument("--idempotency-key", help="Optional stable key to deduplicate enqueue retries.")
    add.add_argument("--trace-id", help="Optional caller-supplied trace ID; generated when omitted.")
    take = sub.add_parser("claim")
    take.add_argument("--worker", required=True)
    take.add_argument("--lease-seconds", type=int, default=120)
    heartbeat = sub.add_parser("renew")
    heartbeat.add_argument("--id", required=True)
    heartbeat.add_argument("--worker", required=True)
    heartbeat.add_argument("--claim-token", required=True)
    heartbeat.add_argument("--lease-seconds", type=int, default=120)
    done = sub.add_parser("complete")
    done.add_argument("--id", required=True)
    done.add_argument("--worker", required=True)
    done.add_argument("--claim-token", required=True)
    done.add_argument("--result", default="{}")
    error = sub.add_parser("fail")
    error.add_argument("--id", required=True)
    error.add_argument("--worker", required=True)
    error.add_argument("--claim-token", required=True)
    error.add_argument("--error", required=True)
    listing = sub.add_parser("list")
    listing.add_argument("--status", choices=["queued", "claimed", "succeeded", "failed", "cancelled"])
    listing.add_argument("--limit", type=int, default=100)
    cancel_parser = sub.add_parser("cancel")
    cancel_parser.add_argument("--id", required=True)
    cancel_parser.add_argument("--reason", default="Cancelled by operator")
    check_parser = sub.add_parser("check")
    check_parser.add_argument("--id", required=True)
    dead = sub.add_parser("dead-letters")
    dead.add_argument("--limit", type=int, default=100)
    replay = sub.add_parser("replay")
    replay.add_argument("--id", required=True)
    events = sub.add_parser("events")
    events.add_argument("--job-id")
    events.add_argument("--trace-id")
    events.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()
    try:
        if args.command == "enqueue":
            item = enqueue(args.db, args.task, json.loads(args.payload), args.max_attempts, args.idempotency_key, args.trace_id)
        elif args.command == "claim":
            item = claim(args.db, args.worker, args.lease_seconds)
        elif args.command == "renew":
            item = renew(args.db, args.id, args.worker, args.claim_token, args.lease_seconds)
        elif args.command == "complete":
            item = finish(args.db, args.id, args.worker, json.loads(args.result), args.claim_token)
        elif args.command == "fail":
            item = fail(args.db, args.id, args.worker, args.error, args.claim_token)
        elif args.command == "cancel":
            item = cancel(args.db, args.id, args.reason)
        elif args.command == "check":
            item = check_job(args.db, args.id)
        elif args.command == "dead-letters":
            item = list_dead_letters(args.db, args.limit)
        elif args.command == "replay":
            item = replay_dead_letter(args.db, args.id)
        elif args.command == "events":
            item = list_events(args.db, args.job_id, args.trace_id, args.limit)
        else:
            item = list_jobs(args.db, args.status, args.limit)
        if isinstance(item, list):
            output = item if args.command == "events" else [decode_job(row) for row in item]
        else:
            # Only the claiming worker needs this single-use completion capability.
            output = decode_job(item, include_claim_token=args.command == "claim")
        print(json.dumps({"status": "ready", "result": output}, indent=2))
    except Exception as exc:
        print(json.dumps({"status": "blocked", "error": str(exc)}, indent=2))
        raise SystemExit(2)


if __name__ == "__main__":
    main()
