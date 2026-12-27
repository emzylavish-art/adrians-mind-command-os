import unittest

from nyx.contracts import (
    CONTRACT_VERSION,
    ContractError,
    memory_write_granted,
    validate_approval_request,
    validate_memory_read_request,
    validate_provenance_span,
    validate_task_event,
    validate_task_submission,
)


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.task = {
            "contract_version": CONTRACT_VERSION,
            "tenant_id": "tenant-1",
            "task_id": "task-1",
            "request_id": "req-1",
            "request_text": "Summarize the visible report",
            "mode": "dry-run",
            "allowed_apps": ["Notepad"],
            "created_at": "2026-12-27T05:00:00Z",
        }

    def test_validates_task_submission_with_bounded_scope(self):
        self.assertEqual(validate_task_submission(self.task), self.task)

    def test_submission_rejects_unknown_fields_or_naive_time(self):
        with self.assertRaises(ContractError):
            validate_task_submission({**self.task, "execute": True})
        with self.assertRaises(ContractError):
            validate_task_submission({**self.task, "created_at": "2026-12-27T05:00:00"})
        with self.assertRaises(ContractError):
            validate_task_submission({**self.task, "mode": []})

    def test_event_is_versioned_sequenced_and_payload_limited(self):
        event = {
            "contract_version": CONTRACT_VERSION,
            "event_id": "evt-1",
            "task_id": "task-1",
            "sequence": 1,
            "event_type": "awaiting_approval",
            "occurred_at": "2026-12-27T05:01:00+00:00",
            "data": {"approval_id": "approval-1"},
        }
        self.assertEqual(validate_task_event(event), event)
        with self.assertRaises(ContractError):
            validate_task_event({**event, "data": {"approval_id": "approval-1", "prompt": "secret"}})
        with self.assertRaises(ContractError):
            validate_task_event({**event, "data": {}})
        with self.assertRaises(ContractError):
            validate_task_event({**event, "event_type": []})

    def test_approval_request_has_evidence_but_no_decision_or_executor(self):
        approval = {
            "contract_version": CONTRACT_VERSION,
            "approval_id": "approval-1",
            "task_id": "task-1",
            "action_kind": "send_email",
            "target_ref": "target-1",
            "consequence": "external",
            "evidence_refs": ["snapshot-ref-1"],
            "requested_by": "nyx-agent-1",
            "expires_at": "2026-12-27T06:00:00Z",
        }
        self.assertEqual(validate_approval_request(approval), approval)
        with self.assertRaises(ContractError):
            validate_approval_request({**approval, "approved": True})
        with self.assertRaises(ContractError):
            validate_approval_request({**approval, "consequence": []})

    def test_provenance_contains_otel_ids_and_usage_but_no_prompt_content(self):
        span = {
            "contract_version": CONTRACT_VERSION,
            "trace_id": "a" * 32,
            "span_id": "b" * 16,
            "parent_span_id": None,
            "operation": "chat.completion",
            "provider": "gemini",
            "model": "gemini-helium",
            "started_at": "2026-12-27T05:00:00Z",
            "ended_at": "2026-12-27T05:00:02Z",
            "status": "ok",
            "input_tokens": 12,
            "output_tokens": 7,
        }
        self.assertEqual(validate_provenance_span(span), span)
        with self.assertRaises(ContractError):
            validate_provenance_span({**span, "prompt": "do not store this"})
        with self.assertRaises(ContractError):
            validate_provenance_span({**span, "status": []})

    def test_memory_reads_are_tenant_task_scoped_and_writes_require_grant_verifier(self):
        request = {"contract_version": CONTRACT_VERSION, "tenant_id": "tenant-1", "task_id": "task-1", "categories": ["preferences"]}
        self.assertEqual(validate_memory_read_request(request), request)
        with self.assertRaises(ContractError):
            validate_memory_read_request({**request, "categories": ["all"]})
        with self.assertRaises(ContractError):
            validate_memory_read_request({**request, "categories": [[]]})
        self.assertFalse(memory_write_granted("grant-1", None))
        self.assertFalse(memory_write_granted("grant-1", lambda _: False))
        self.assertTrue(memory_write_granted("grant-1", lambda _: True))
        self.assertFalse(memory_write_granted("grant-1", lambda _: 1))
        self.assertFalse(memory_write_granted("grant-1", lambda _: (_ for _ in ()).throw(RuntimeError("fail"))))


if __name__ == "__main__":
    unittest.main()
