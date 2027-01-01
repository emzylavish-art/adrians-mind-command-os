from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from nyx.gateway import (
    CheckpointStore,
    QuotaExceeded,
    RequestError,
    Settings,
    UsageLedger,
    create_server,
    evaluate_action,
    estimate_tokens,
)


class QuotaTests(unittest.TestCase):
    def test_reservation_is_atomic_and_refuses_before_limit(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = UsageLedger(Path(td) / "usage.sqlite")
            now = datetime(2026, 12, 27, tzinfo=timezone.utc)
            first = ledger.reserve("tenant", 3, 2, 5, now)
            self.assertEqual(first["requests_remaining"], 1)
            with self.assertRaises(QuotaExceeded):
                ledger.reserve("tenant", 3, 2, 5, now)
            second = ledger.reserve("tenant", 2, 2, 5, now)
            self.assertEqual(second["estimated_tokens"], 5)
            with self.assertRaises(QuotaExceeded):
                ledger.reserve("tenant", 1, 2, 5, now)

    def test_utc_day_buckets_are_separate(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = UsageLedger(Path(td) / "usage.sqlite")
            ledger.reserve("tenant", 1, 1, 2, datetime(2026, 12, 27, 23, 59, tzinfo=timezone.utc))
            result = ledger.reserve("tenant", 1, 1, 2, datetime(2026, 12, 28, 0, 1, tzinfo=timezone.utc))
            self.assertEqual(result["requests"], 1)

    def test_token_estimator_is_positive_and_documented_as_approximate(self):
        self.assertEqual(estimate_tokens(""), 1)
        self.assertEqual(estimate_tokens("abcd"), 2)


class ActionPolicyTests(unittest.TestCase):
    def test_read_only_scope_must_be_allowlisted_and_is_not_an_observation(self):
        proposal = {"kind": "observe", "application": "Notepad", "target_id": "window-1"}
        result = evaluate_action(proposal, ("Notepad",))
        self.assertEqual(result["decision"], "ALLOW_READ_ONLY")
        self.assertFalse(result["observation_verified"])
        self.assertEqual(evaluate_action(proposal, ())["decision"], "DENY")

    def test_reversible_actions_are_approval_only_and_never_executable(self):
        result = evaluate_action({"kind": "type", "application": "Notepad", "target_id": "field-1"}, ("Notepad",))
        self.assertEqual(result["decision"], "REQUIRES_HUMAN_APPROVAL")
        self.assertFalse(result["executable"])

    def test_high_impact_and_unknown_actions_fail_closed(self):
        for kind in ("delete", "purchase", "send", "sign_in", "shell", "unknown"):
            result = evaluate_action({"kind": kind, "application": "Notepad", "target_id": "x"}, ("Notepad",))
            self.assertEqual(result["decision"], "DENY", kind)
            self.assertFalse(result["executable"])

    def test_extra_fields_are_rejected(self):
        with self.assertRaises(RequestError):
            evaluate_action({"kind": "observe", "application": "Notepad", "target_id": "x", "command": "rm -rf /"}, ("Notepad",))


class CheckpointTests(unittest.TestCase):
    def test_roundtrip_is_session_scoped_and_stores_only_identifiers(self):
        with tempfile.TemporaryDirectory() as td:
            store = CheckpointStore(Path(td) / "state.sqlite")
            sid = "ses_" + "a" * 32
            value = {"task_id": "task-1", "stage": "paused", "allowed_apps": ["Notepad"], "verified_step_ids": ["step-1"]}
            saved = store.put(sid, value, ("Notepad",))
            self.assertEqual(store.get(sid, "task-1"), saved)
            self.assertIsNone(store.get("ses_" + "b" * 32, "task-1"))
            self.assertEqual(set(saved), {"task_id", "stage", "allowed_apps", "verified_step_ids", "updated_at", "session_id"})

    def test_free_text_and_unknown_keys_are_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            store = CheckpointStore(Path(td) / "state.sqlite")
            bad = {"task_id": "task-1", "stage": "running", "allowed_apps": [], "verified_step_ids": [], "prompt": "private content"}
            with self.assertRaises(RequestError):
                store.put("ses_" + "a" * 32, bad, ())

    def test_non_string_stage_is_rejected_cleanly(self):
        with tempfile.TemporaryDirectory() as td:
            store = CheckpointStore(Path(td) / "state.sqlite")
            bad = {"task_id": "task-1", "stage": ["running"], "allowed_apps": [], "verified_step_ids": []}
            with self.assertRaises(RequestError):
                store.put("ses_" + "a" * 32, bad, ())

    def test_task_id_cannot_be_reassigned_to_another_session(self):
        with tempfile.TemporaryDirectory() as td:
            store = CheckpointStore(Path(td) / "state.sqlite")
            one, two = "ses_" + "a" * 32, "ses_" + "b" * 32
            body = {"task_id": "task-1", "stage": "planned", "allowed_apps": [], "verified_step_ids": []}
            store.put(one, body, ())
            with self.assertRaises(RequestError) as caught:
                store.put(two, body, ())
            self.assertEqual(caught.exception.status, 409)


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        db = Path(self.temp.name) / "nyx.sqlite"
        self.settings = Settings("test-client-key-0123456789abcdef", db, 20, 1000, ("Notepad", "Calculator"))
        self.server = create_server(self.settings, "127.0.0.1", 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temp.cleanup()

    def call(self, path: str, method: str = "GET", body=None, auth=True, auth_key: str | None = None):
        data = None if body is None else json.dumps(body).encode()
        headers = {}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if auth:
            headers["Authorization"] = "Bearer " + (auth_key or self.settings.client_key)
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def create_session(self, apps=("Notepad",)):
        status, session = self.call("/v1/sessions", "POST", {"mode": "observe", "allowed_apps": list(apps)})
        self.assertEqual(status, 201)
        return session["session_id"]

    def test_health_and_ready_disclose_mock_only_state(self):
        self.assertEqual(self.call("/healthz")[0], 200)
        ready = self.call("/readyz")[1]
        self.assertEqual(ready["status"], "ready-local-mock-only")
        self.assertFalse(ready["provider_calls"])
        self.assertFalse(ready["computer_actions"])
        self.assertFalse(ready["freefall_connected"])

    def test_model_listing_requires_authentication_and_v1_request_id(self):
        self.assertEqual(self.call("/v1/models", auth=False)[0], 401)
        status, model_list = self.call("/v1/models")
        self.assertEqual(status, 200)
        self.assertEqual(model_list["data"][0]["id"], "nyx-mock")
        self.assertFalse(model_list["data"][0]["inference"])
        self.assertRegex(model_list["request_id"], r"^req_[0-9a-f]{32}$")

    def test_capabilities_distinguish_mock_from_missing_integrations(self):
        status, result = self.call("/v1/capabilities")
        self.assertEqual(status, 200)
        self.assertFalse(result["provider_calls"])
        self.assertFalse(result["computer_actions"])
        by_id = {item["id"]: item for item in result["capabilities"]}
        self.assertTrue(by_id["action_preview"]["available"])
        self.assertFalse(by_id["vision"]["available"])
        self.assertFalse(by_id["freefall_websocket"]["available"])

    def test_chat_endpoint_returns_fixed_mock_and_explicit_no_provider_billing(self):
        status, result = self.call("/v1/chat/completions", "POST", {"model": "nyx-mock", "messages": [{"role": "user", "content": "hello"}]})
        self.assertEqual(status, 200)
        self.assertIn("no model inference", result["choices"][0]["message"]["content"])
        self.assertFalse(result["usage"]["provider_billing"])
        self.assertEqual(result["usage"]["local_quota"]["requests"], 1)
        self.assertTrue(result["request_id"].startswith("req_"))

    def test_chat_endpoint_refuses_before_local_daily_request_limit(self):
        body = {"model": "nyx-mock", "messages": [{"role": "user", "content": "x"}]}
        for _ in range(20):
            self.assertEqual(self.call("/v1/chat/completions", "POST", body)[0], 200)
        status, result = self.call("/v1/chat/completions", "POST", body)
        self.assertEqual(status, 429)
        self.assertEqual(result["error"]["code"], "quota_exceeded")

    def test_chat_rejects_unknown_model_stream_and_ignored_parameters(self):
        self.assertEqual(self.call("/v1/chat/completions", "POST", {"model": "gemini", "messages": [{"role": "user", "content": "x"}]})[0], 400)
        self.assertEqual(self.call("/v1/chat/completions", "POST", {"model": "nyx-mock", "messages": [{"role": "user", "content": "x"}], "stream": True})[0], 501)
        self.assertEqual(self.call("/v1/chat/completions", "POST", {"model": "nyx-mock", "messages": [{"role": "user", "content": "x"}], "temperature": 0})[0], 400)

    def test_malformed_role_type_is_a_400_not_a_server_error(self):
        status, result = self.call("/v1/chat/completions", "POST", {"model": "nyx-mock", "messages": [{"role": [], "content": "x"}]})
        self.assertEqual(status, 400)
        self.assertEqual(result["error"]["code"], "invalid_messages")

    def test_session_is_authenticated_observe_only_and_server_allowlisted(self):
        status, session = self.call("/v1/sessions", "POST", {"mode": "observe", "allowed_apps": ["Notepad"]})
        self.assertEqual(status, 201)
        self.assertEqual(session["mode"], "observe")
        self.assertFalse(session["computer_actions"])
        self.assertEqual(self.call("/v1/sessions/" + session["session_id"])[0], 200)
        self.assertEqual(self.call("/v1/sessions", "POST", {"mode": "drive", "allowed_apps": ["Notepad"]})[0], 400)
        self.assertEqual(self.call("/v1/sessions", "POST", {"mode": "observe", "allowed_apps": ["PowerShell"]})[0], 403)
        self.assertEqual(self.call("/v1/sessions", "POST", {"mode": "observe", "allowed_apps": ["Notepad"], "owner": "ignored"})[0], 400)

    def test_unknown_gateway_key_is_rejected_and_unknown_session_is_not_found(self):
        session_id = self.create_session()
        status, result = self.call("/v1/sessions/" + session_id, auth_key="different-client-key-0123456789")
        self.assertEqual(status, 401)
        self.assertEqual(result["error"]["code"], "unauthorized")
        status, result = self.call("/v1/sessions/ses_" + "f" * 32)
        self.assertEqual(status, 404)
        self.assertEqual(result["error"]["code"], "not_found")

    def test_action_preview_is_session_scoped_non_executable_and_unobserved(self):
        session_id = self.create_session()
        body = {"steps": [{"step_id": "step-1", "kind": "type", "application": "Notepad", "target_id": "field-1"}]}
        status, result = self.call(f"/v1/sessions/{session_id}/actions/preview", "POST", body)
        self.assertEqual(status, 200)
        self.assertEqual(result["status"], "preview_only")
        self.assertEqual(result["steps"][0]["decision"], "REQUIRES_HUMAN_APPROVAL")
        self.assertFalse(result["steps"][0]["executable"])
        self.assertFalse(result["steps"][0]["observation_verified"])

    def test_action_preview_denies_out_of_session_application_and_unknown_session(self):
        session_id = self.create_session()
        body = {"steps": [{"step_id": "step-1", "kind": "read", "application": "Calculator", "target_id": "window-1"}]}
        _, result = self.call(f"/v1/sessions/{session_id}/actions/preview", "POST", body)
        self.assertEqual(result["steps"][0]["decision"], "DENY")
        status, _ = self.call("/v1/sessions/ses_" + "f" * 32 + "/actions/preview", "POST", body)
        self.assertEqual(status, 404)

    def test_preview_rejects_duplicate_or_unstructured_steps(self):
        session_id = self.create_session()
        path = f"/v1/sessions/{session_id}/actions/preview"
        duplicate = {"steps": [{"step_id": "same", "kind": "read", "application": "Notepad", "target_id": "w"}, {"step_id": "same", "kind": "read", "application": "Notepad", "target_id": "w2"}]}
        self.assertEqual(self.call(path, "POST", duplicate)[0], 400)
        injection = {"steps": [{"step_id": "step-1", "kind": "shell", "application": "Notepad", "target_id": "x", "command": "rm -rf /"}]}
        self.assertEqual(self.call(path, "POST", injection)[0], 400)

    def test_checkpoint_endpoint_rejects_free_text_and_out_of_session_scope(self):
        session_id = self.create_session()
        path = f"/v1/sessions/{session_id}/tasks/checkpoints"
        bad = {"task_id": "task-1", "stage": "running", "allowed_apps": [], "verified_step_ids": [], "screen": "private"}
        self.assertEqual(self.call(path, "POST", bad)[0], 400)
        outside = {"task_id": "task-2", "stage": "planned", "allowed_apps": ["Calculator"], "verified_step_ids": []}
        self.assertEqual(self.call(path, "POST", outside)[0], 403)

    def test_checkpoint_endpoint_roundtrips_by_session_only(self):
        one, two = self.create_session(), self.create_session()
        body = {"task_id": "task-2", "stage": "paused", "allowed_apps": ["Notepad"], "verified_step_ids": ["step-1"]}
        status, saved = self.call(f"/v1/sessions/{one}/tasks/checkpoints", "POST", body)
        self.assertEqual(status, 200)
        self.assertEqual(saved["verified_step_ids"], ["step-1"])
        status, restored = self.call(f"/v1/sessions/{one}/tasks/checkpoints/task-2")
        self.assertEqual(status, 200)
        self.assertEqual(restored["session_id"], one)
        self.assertEqual(self.call(f"/v1/sessions/{two}/tasks/checkpoints/task-2")[0], 404)

    def test_server_refuses_non_loopback_binding(self):
        with self.assertRaises(ValueError):
            create_server(self.settings, "0.0.0.0", 0)


if __name__ == "__main__":
    unittest.main()
