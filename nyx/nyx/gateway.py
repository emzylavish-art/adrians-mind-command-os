"""Local-only Nyx mock gateway. No provider calls and no computer-action execution."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import sqlite3
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

MAX_BODY = 1_048_576
MAX_MESSAGE_CHARS = 20_000
MAX_STEPS = 100
SAFE_APP = re.compile(r"^[A-Za-z0-9_. -]{1,80}$")
SAFE_STEP = re.compile(r"^[A-Za-z0-9_.:-]{1,96}$")
SAFE_TASK = re.compile(r"^[A-Za-z0-9_.:-]{1,96}$")
SAFE_SESSION = re.compile(r"^ses_[A-Za-z0-9]{32}$")


class RequestError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class QuotaExceeded(RequestError):
    def __init__(self):
        super().__init__(429, "quota_exceeded", "The local demo quota is exhausted.")


@dataclass(frozen=True)
class Settings:
    client_key: str
    database: Path
    daily_requests: int = 100
    daily_estimated_tokens: int = 100_000
    allowed_apps: tuple[str, ...] = ()

    @classmethod
    def from_env(cls) -> "Settings":
        key = os.environ.get("NYX_CLIENT_KEY", "")
        if len(key) < 24:
            raise RuntimeError("Set NYX_CLIENT_KEY to a random local client credential of at least 24 characters.")
        db = Path(os.environ.get("NYX_DATABASE", "./nyx-local.sqlite3")).expanduser()
        apps = tuple(x.strip() for x in os.environ.get("NYX_ALLOWED_APPS", "").split(",") if x.strip())
        if len(apps) > 32 or len(set(apps)) != len(apps) or any(not SAFE_APP.fullmatch(app) for app in apps):
            raise RuntimeError("NYX_ALLOWED_APPS must contain at most 32 unique safe application identifiers.")
        return cls(
            client_key=key,
            database=db,
            daily_requests=_positive_int("NYX_DAILY_REQUEST_LIMIT", 100),
            daily_estimated_tokens=_positive_int("NYX_DAILY_TOKEN_LIMIT", 100_000),
            allowed_apps=apps,
        )


def _positive_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be a positive integer") from exc
    if value < 1:
        raise RuntimeError(f"{name} must be a positive integer")
    return value


def estimate_tokens(text: str) -> int:
    """Conservative, explicitly approximate local quota unit; not provider billing."""
    return max(1, (len(text) + 2) // 3)


class UsageLedger:
    """Atomic local daily request/token guard. Stores no prompts or completions."""
    def __init__(self, database: Path):
        self.database = database
        self.database.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        with self._connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS usage (
                day TEXT NOT NULL, tenant TEXT NOT NULL, requests INTEGER NOT NULL,
                estimated_tokens INTEGER NOT NULL, PRIMARY KEY(day, tenant))""")

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.database, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        return db

    def reserve(self, tenant: str, amount: int, request_limit: int, token_limit: int,
                now: datetime | None = None) -> dict[str, int]:
        day = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).date().isoformat()
        with self._lock, self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT requests, estimated_tokens FROM usage WHERE day=? AND tenant=?", (day, tenant)).fetchone()
            requests = int(row["requests"]) if row else 0
            tokens = int(row["estimated_tokens"]) if row else 0
            if requests + 1 > request_limit or tokens + amount > token_limit:
                db.execute("ROLLBACK")
                raise QuotaExceeded()
            requests += 1
            tokens += amount
            db.execute("""INSERT INTO usage(day,tenant,requests,estimated_tokens) VALUES(?,?,?,?)
                ON CONFLICT(day,tenant) DO UPDATE SET requests=excluded.requests, estimated_tokens=excluded.estimated_tokens""",
                (day, tenant, requests, tokens))
            db.execute("COMMIT")
            return {"requests": requests, "estimated_tokens": tokens,
                    "requests_remaining": max(0, request_limit - requests),
                    "estimated_tokens_remaining": max(0, token_limit - tokens)}


class SessionStore:
    """Persist observe-only session metadata, scoped to a hash of one gateway key."""
    def __init__(self, database: Path):
        self.database = database
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.database) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS sessions (
                session_id TEXT PRIMARY KEY, owner_fingerprint TEXT NOT NULL,
                mode TEXT NOT NULL, allowed_apps TEXT NOT NULL, created_at TEXT NOT NULL)""")

    @staticmethod
    def _owner_fingerprint(client_key: str) -> str:
        return hashlib.sha256(client_key.encode("utf-8")).hexdigest()

    def create(self, payload: Any, client_key: str, server_allowed_apps: tuple[str, ...]) -> dict[str, Any]:
        if not isinstance(payload, dict) or set(payload) != {"mode", "allowed_apps"}:
            raise RequestError(400, "invalid_session", "Session must contain only mode and allowed_apps.")
        if payload["mode"] != "observe":
            raise RequestError(400, "invalid_session", "Only observe mode is implemented in this local mock.")
        apps = payload["allowed_apps"]
        if not isinstance(apps, list) or len(apps) > 32 or any(not isinstance(app, str) or not SAFE_APP.fullmatch(app) for app in apps):
            raise RequestError(400, "invalid_session", "allowed_apps must be a list of safe application identifiers.")
        if len(set(apps)) != len(apps):
            raise RequestError(400, "invalid_session", "allowed_apps must not contain duplicates.")
        if any(app not in server_allowed_apps for app in apps):
            raise RequestError(403, "scope_denied", "Session application scope exceeds the server-configured allowlist.")
        session_id = "ses_" + uuid.uuid4().hex
        stamp = datetime.now(timezone.utc).isoformat()
        owner = self._owner_fingerprint(client_key)
        with sqlite3.connect(self.database) as db:
            db.execute("INSERT INTO sessions VALUES(?,?,?,?,?)", (session_id, owner, "observe", json.dumps(apps), stamp))
        return self.get(session_id, client_key)  # type: ignore[return-value]

    def get(self, session_id: str, client_key: str) -> dict[str, Any] | None:
        if not SAFE_SESSION.fullmatch(session_id):
            return None
        with sqlite3.connect(self.database) as db:
            row = db.execute("SELECT owner_fingerprint,mode,allowed_apps,created_at FROM sessions WHERE session_id=?", (session_id,)).fetchone()
        if not row or not hmac.compare_digest(row[0], self._owner_fingerprint(client_key)):
            return None
        return {"session_id": session_id, "mode": row[1], "allowed_apps": json.loads(row[2]),
                "state": "created", "computer_actions": False, "created_at": row[3]}


class CheckpointStore:
    """Persist constrained task state per session; never store prompts, media, or secrets."""
    STAGES = {"planned", "running", "paused", "completed", "failed"}

    def __init__(self, database: Path):
        self.database = database
        self.database.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.database) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS checkpoints (
                task_id TEXT PRIMARY KEY, stage TEXT NOT NULL, allowed_apps TEXT NOT NULL,
                verified_step_ids TEXT NOT NULL, updated_at TEXT NOT NULL)""")
            columns = {row[1] for row in db.execute("PRAGMA table_info(checkpoints)")}
            if "session_id" not in columns:
                db.execute("ALTER TABLE checkpoints ADD COLUMN session_id TEXT")
            db.execute("CREATE INDEX IF NOT EXISTS checkpoints_session_idx ON checkpoints(session_id)")

    def put(self, session_id: str, payload: Any, session_apps: tuple[str, ...]) -> dict[str, Any]:
        fields = {"task_id", "stage", "allowed_apps", "verified_step_ids"}
        if not isinstance(payload, dict) or set(payload) != fields:
            raise RequestError(400, "invalid_checkpoint", "Checkpoint must contain only task_id, stage, allowed_apps, and verified_step_ids.")
        task_id, stage = payload["task_id"], payload["stage"]
        apps, steps = payload["allowed_apps"], payload["verified_step_ids"]
        if not isinstance(task_id, str) or not SAFE_TASK.fullmatch(task_id):
            raise RequestError(400, "invalid_checkpoint", "task_id must be a short identifier, not task content.")
        if not isinstance(stage, str) or stage not in self.STAGES:
            raise RequestError(400, "invalid_checkpoint", "Unsupported checkpoint stage.")
        if not isinstance(apps, list) or len(apps) > 32 or any(not isinstance(app, str) or not SAFE_APP.fullmatch(app) for app in apps):
            raise RequestError(400, "invalid_checkpoint", "allowed_apps must be a list of short application identifiers.")
        if len(set(apps)) != len(apps) or any(app not in session_apps for app in apps):
            raise RequestError(403, "scope_denied", "Checkpoint application scope exceeds its session.")
        if not isinstance(steps, list) or len(steps) > MAX_STEPS or any(not isinstance(step, str) or not SAFE_STEP.fullmatch(step) for step in steps):
            raise RequestError(400, "invalid_checkpoint", "verified_step_ids must contain short step identifiers only.")
        if len(set(steps)) != len(steps):
            raise RequestError(400, "invalid_checkpoint", "verified_step_ids must not contain duplicates.")
        stamp = datetime.now(timezone.utc).isoformat()
        with sqlite3.connect(self.database, timeout=10) as db:
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT session_id FROM checkpoints WHERE task_id=?", (task_id,)).fetchone()
            if prior and prior[0] != session_id:
                raise RequestError(409, "task_conflict", "task_id is already scoped to another session.")
            db.execute("""INSERT INTO checkpoints(task_id,stage,allowed_apps,verified_step_ids,updated_at,session_id)
                VALUES(?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET
                stage=excluded.stage, allowed_apps=excluded.allowed_apps,
                verified_step_ids=excluded.verified_step_ids, updated_at=excluded.updated_at""",
                (task_id, stage, json.dumps(apps), json.dumps(steps), stamp, session_id))
        return self.get(session_id, task_id)  # type: ignore[return-value]

    def get(self, session_id: str, task_id: str) -> dict[str, Any] | None:
        if not SAFE_SESSION.fullmatch(session_id) or not SAFE_TASK.fullmatch(task_id):
            return None
        with sqlite3.connect(self.database) as db:
            row = db.execute("""SELECT task_id,stage,allowed_apps,verified_step_ids,updated_at,session_id
                FROM checkpoints WHERE task_id=? AND session_id=?""", (task_id, session_id)).fetchone()
        if not row:
            return None
        return {"task_id": row[0], "stage": row[1], "allowed_apps": json.loads(row[2]),
                "verified_step_ids": json.loads(row[3]), "updated_at": row[4], "session_id": row[5]}


def evaluate_action(payload: Any, allowed_apps: tuple[str, ...]) -> dict[str, Any]:
    """Classify a proposal only. No observation, approval UI, or execution is implemented."""
    fields = {"kind", "application", "target_id"}
    if not isinstance(payload, dict) or set(payload) != fields:
        raise RequestError(400, "invalid_action", "Action must contain exactly kind, application, and target_id.")
    kind, app, target = payload["kind"], payload["application"], payload["target_id"]
    if not all(isinstance(value, str) for value in (kind, app, target)):
        raise RequestError(400, "invalid_action", "Action fields must be strings.")
    if not SAFE_APP.fullmatch(app) or not SAFE_STEP.fullmatch(target):
        raise RequestError(400, "invalid_action", "Application and target must be safe identifiers.")
    if app not in allowed_apps:
        decision, reason = "DENY", "Application is not in this session's server-authorized allowlist."
    elif kind in {"observe", "read"}:
        decision, reason = "ALLOW_READ_ONLY", "Rule-only proposal classification; no live observation or read occurred."
    elif kind in {"click", "type", "navigate", "save"}:
        decision, reason = "REQUIRES_HUMAN_APPROVAL", "No consent UI or execution integration exists in this local mock."
    elif kind in {"delete", "purchase", "send", "sign_in", "shell", "install", "system_settings"}:
        decision, reason = "DENY", "This high-impact action is disabled in the local prototype."
    else:
        decision, reason = "DENY", "Unknown action kinds fail closed."
    return {"decision": decision, "reason": reason, "executable": False, "observation_verified": False}


def _response_body(payload: dict[str, Any]) -> bytes:
    return json.dumps(payload, separators=(",", ":")).encode()


def make_handler(settings: Settings, ledger: UsageLedger, sessions: SessionStore, checkpoints: CheckpointStore):
    class Handler(BaseHTTPRequestHandler):
        server_version = "NyxLocal/0.2"
        sys_version = ""

        def log_message(self, fmt: str, *args: Any) -> None:
            # Avoid access logs that can accidentally capture paths or request content.
            return

        def _send(self, status: int, payload: dict[str, Any]) -> None:
            request_id = getattr(self, "request_id", "req_" + uuid.uuid4().hex)
            body_payload = dict(payload)
            if urlsplit(self.path).path.startswith("/v1/"):
                body_payload["request_id"] = request_id
            body = _response_body(body_payload)
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Request-Id", request_id)
            if urlsplit(self.path).path.startswith("/v1/"):
                self.send_header("X-Nyx-API-Version", "v1")
            self.end_headers()
            self.wfile.write(body)

        def _auth(self) -> bool:
            header = self.headers.get("Authorization", "")
            supplied = header[7:] if header.startswith("Bearer ") else ""
            return hmac.compare_digest(supplied.encode(), settings.client_key.encode())

        def _json(self) -> Any:
            raw_length = self.headers.get("Content-Length", "")
            try:
                length = int(raw_length)
            except ValueError as exc:
                raise RequestError(400, "invalid_length", "A valid Content-Length is required.") from exc
            if length < 0 or length > MAX_BODY:
                raise RequestError(413, "body_too_large", "Request body exceeds the local size limit.")
            raw = self.rfile.read(length)
            try:
                return json.loads(raw)
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise RequestError(400, "invalid_json", "Request body must be valid JSON.") from exc

        def _session(self, session_id: str) -> dict[str, Any]:
            record = sessions.get(session_id, settings.client_key)
            if record is None:
                raise RequestError(404, "not_found", "Session not found.")
            return record

        def do_GET(self) -> None:
            self.request_id = "req_" + uuid.uuid4().hex
            path = urlsplit(self.path).path
            if path == "/healthz":
                self._send(200, {"status": "alive", "service": "nyx-local-mock"})
                return
            if path == "/readyz":
                self._send(200, {"status": "ready-local-mock-only", "provider_calls": False,
                                 "computer_actions": False, "freefall_connected": False})
                return
            if path.startswith("/v1/") and not self._auth():
                self._send(401, {"error": {"code": "unauthorized", "message": "Bearer client credential required."}})
                return
            if path == "/v1/models":
                self._send(200, {"object": "list", "data": [{"id": "nyx-mock", "object": "model",
                                 "owned_by": "local-mock", "inference": False}]})
                return
            if path == "/v1/capabilities":
                self._send(200, {"api_version": "v1", "provider_calls": False, "computer_actions": False,
                    "capabilities": [
                        {"id": "text_chat", "status": "deterministic_mock", "available": True},
                        {"id": "observe_only_sessions", "status": "local_metadata", "available": True},
                        {"id": "action_preview", "status": "rule_only_non_executable", "available": True},
                        {"id": "task_checkpoints", "status": "local_metadata", "available": True},
                        {"id": "vision", "status": "not_implemented", "available": False},
                        {"id": "grounding", "status": "not_implemented", "available": False},
                        {"id": "speech", "status": "not_implemented", "available": False},
                        {"id": "freefall_websocket", "status": "not_connected", "available": False},
                    ]})
                return
            if path.startswith("/v1/sessions/"):
                try:
                    parts = [unquote(part) for part in path.split("/") if part]
                    if len(parts) == 3 and parts[:2] == ["v1", "sessions"]:
                        self._send(200, self._session(parts[2]))
                        return
                    if len(parts) == 6 and parts[:2] == ["v1", "sessions"] and parts[3:5] == ["tasks", "checkpoints"]:
                        self._session(parts[2])
                        record = checkpoints.get(parts[2], parts[5])
                        if record is None:
                            self._send(404, {"error": {"code": "not_found", "message": "Checkpoint not found."}})
                        else:
                            self._send(200, record)
                        return
                except RequestError as exc:
                    self._send(exc.status, {"error": {"code": exc.code, "message": exc.message}})
                    return
            self._send(404, {"error": {"code": "not_found", "message": "Route not found."}})

        def do_POST(self) -> None:
            self.request_id = "req_" + uuid.uuid4().hex
            path = urlsplit(self.path).path
            if not self._auth():
                self._send(401, {"error": {"code": "unauthorized", "message": "Bearer client credential required."}})
                return
            try:
                payload = self._json()
                if path == "/v1/chat/completions":
                    self._chat(payload)
                    return
                if path == "/v1/sessions":
                    created = sessions.create(payload, settings.client_key, settings.allowed_apps)
                    self._send(201, created)
                    return
                parts = [unquote(part) for part in path.split("/") if part]
                if len(parts) == 5 and parts[:2] == ["v1", "sessions"] and parts[3:] == ["actions", "preview"]:
                    session = self._session(parts[2])
                    self._preview_actions(parts[2], session, payload)
                    return
                if len(parts) == 5 and parts[:2] == ["v1", "sessions"] and parts[3:5] == ["tasks", "checkpoints"]:
                    session = self._session(parts[2])
                    saved = checkpoints.put(parts[2], payload, tuple(session["allowed_apps"]))
                    self._send(200, saved)
                    return
                self._send(404, {"error": {"code": "not_found", "message": "Route not found."}})
            except RequestError as exc:
                self._send(exc.status, {"error": {"code": exc.code, "message": exc.message}})

        def _preview_actions(self, session_id: str, session: dict[str, Any], payload: Any) -> None:
            if not isinstance(payload, dict) or set(payload) != {"steps"}:
                raise RequestError(400, "invalid_preview", "Preview request must contain only steps.")
            steps = payload["steps"]
            if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_STEPS:
                raise RequestError(400, "invalid_preview", f"steps must contain 1 to {MAX_STEPS} proposals.")
            results = []
            seen: set[str] = set()
            for step in steps:
                if not isinstance(step, dict) or set(step) != {"step_id", "kind", "application", "target_id"}:
                    raise RequestError(400, "invalid_preview", "Each step must contain exactly step_id, kind, application, and target_id.")
                step_id = step["step_id"]
                if not isinstance(step_id, str) or not SAFE_STEP.fullmatch(step_id) or step_id in seen:
                    raise RequestError(400, "invalid_preview", "step_id values must be unique short identifiers.")
                seen.add(step_id)
                proposal = {key: step[key] for key in ("kind", "application", "target_id")}
                results.append({"step_id": step_id, **evaluate_action(proposal, tuple(session["allowed_apps"]))})
            self._send(200, {"session_id": session_id, "mode": "observe", "status": "preview_only",
                             "model_inference": False, "executable": False, "steps": results})

        def _chat(self, payload: Any) -> None:
            if not isinstance(payload, dict) or set(payload) - {"model", "messages", "stream"}:
                raise RequestError(400, "invalid_request", "Only model, messages, and stream fields are supported.")
            if not isinstance(payload.get("stream", False), bool):
                raise RequestError(400, "invalid_request", "stream must be a boolean.")
            if payload.get("stream", False):
                raise RequestError(501, "mock_only", "Streaming is not implemented in the local mock.")
            model = payload.get("model", "nyx-mock")
            if model != "nyx-mock":
                raise RequestError(400, "unknown_model", "Only nyx-mock is available; no provider model is connected.")
            messages = payload.get("messages")
            if not isinstance(messages, list) or not messages or len(messages) > 64:
                raise RequestError(400, "invalid_messages", "messages must be a non-empty list of at most 64 entries.")
            total_chars = 0
            for msg in messages:
                if (not isinstance(msg, dict) or set(msg) != {"role", "content"}
                        or not isinstance(msg.get("role"), str) or not isinstance(msg.get("content"), str)
                        or msg["role"] not in {"system", "user", "assistant"}):
                    raise RequestError(400, "invalid_messages", "Only plain text system, user, and assistant messages are accepted.")
                total_chars += len(msg["content"])
            if total_chars > MAX_MESSAGE_CHARS:
                raise RequestError(413, "message_too_large", "Combined message text exceeds the local limit.")
            amount = estimate_tokens("".join(message["content"] for message in messages))
            usage = ledger.reserve("local", amount, settings.daily_requests, settings.daily_estimated_tokens)
            self._send(200, {"id": "chatcmpl_" + uuid.uuid4().hex, "object": "chat.completion",
                             "created": int(datetime.now(timezone.utc).timestamp()), "model": "nyx-mock",
                             "choices": [{"index": 0, "message": {"role": "assistant", "content": "Nyx local mock: request validated; no model inference or external call was made."}, "finish_reason": "stop"}],
                             "usage": {"prompt_tokens": amount, "completion_tokens": 0, "total_tokens": amount,
                                       "local_quota": usage, "provider_billing": False}})

    return Handler


def create_server(settings: Settings, host: str = "127.0.0.1", port: int = 8787) -> ThreadingHTTPServer:
    if host not in {"127.0.0.1", "::1", "localhost"}:
        raise ValueError("The local prototype may bind only to loopback.")
    ledger = UsageLedger(settings.database)
    sessions = SessionStore(settings.database)
    checkpoints = CheckpointStore(settings.database)
    return ThreadingHTTPServer((host, port), make_handler(settings, ledger, sessions, checkpoints))


def main() -> None:
    settings = Settings.from_env()
    host = os.environ.get("NYX_BIND_HOST", "127.0.0.1")
    port = _positive_int("NYX_PORT", 8787)
    server = create_server(settings, host, port)
    print(f"Nyx mock gateway listening on {host}:{port}; no provider calls or computer actions are enabled.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
