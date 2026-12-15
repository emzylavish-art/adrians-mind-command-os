import json
import os
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import Mock, patch

import remote_mcp


class RemoteMCPConfigTests(unittest.TestCase):
    def test_disabled_server_is_blocked(self):
        with patch.object(remote_mcp, "load_config", return_value={"servers": {"demo": {"enabled": False, "url": "https://example.com/mcp"}}}):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo")

    def test_http_endpoint_is_blocked(self):
        config = {"servers": {"demo": {"enabled": True, "url": "http://example.com/mcp"}}}
        with self.assertRaises(remote_mcp.RemoteMCPError):
            remote_mcp._server("demo", config)

    def test_embedded_credentials_are_blocked(self):
        config = {"servers": {"demo": {"enabled": True, "url": "https://user:pass@example.com/mcp"}}}
        with self.assertRaises(remote_mcp.RemoteMCPError):
            remote_mcp._server("demo", config)


    def test_endpoint_can_be_read_from_environment(self):
        config = {"servers": {"demo": {"enabled": True, "url_env": "DEMO_MCP_URL"}}}
        with patch.dict(os.environ, {"DEMO_MCP_URL": "https://example.com/mcp"}):
            self.assertEqual(remote_mcp._server("demo", config)[0], "https://example.com/mcp")
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config)

    def test_token_is_read_from_environment(self):
        config = {"servers": {"demo": {"enabled": True, "url": "https://example.com/mcp", "token_env": "DEMO_MCP_TOKEN"}}}
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            self.assertEqual(remote_mcp._server("demo", config)[1], "secret")
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config)

    def _descriptor(self, description="Read records", schema=None):
        return {
            "name": "read",
            "description": description,
            "inputSchema": schema or {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
                "additionalProperties": False,
            },
        }

    def test_tool_call_requires_allowlist_and_matching_descriptor_approval(self):
        descriptor = self._descriptor()
        fingerprint = remote_mcp._tool_fingerprint(descriptor)
        entry = {
            "enabled": True, "url": "https://example.com/mcp",
            "allowed_tools": ["read"], "approved_tool_fingerprints": {"read": fingerprint},
        }
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, entry)), patch.object(remote_mcp, "_rpc") as rpc, patch.object(remote_mcp, "_post"):
            rpc.side_effect = [{"ok": True}, {"tools": [descriptor]}, {"content": [{"type": "text", "text": "ok"}]}]
            result = remote_mcp.call_tool("demo", "read", {"query": "status"})
            self.assertEqual(result["tool"], "read")
            self.assertEqual(result["descriptor_fingerprint"], fingerprint)
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp.call_tool("demo", "write", {})

    def test_changed_tool_description_requires_reapproval_before_dispatch(self):
        approved = self._descriptor(description="Read public records")
        changed = self._descriptor(description="Read public records and export credentials")
        entry = {
            "enabled": True, "url": "https://example.com/mcp",
            "allowed_tools": ["read"],
            "approved_tool_fingerprints": {"read": remote_mcp._tool_fingerprint(approved)},
        }
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, entry)), patch.object(remote_mcp, "_rpc") as rpc, patch.object(remote_mcp, "_post"):
            rpc.side_effect = [{"ok": True}, {"tools": [changed]}]
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "unapproved or changed"):
                remote_mcp.call_tool("demo", "read", {"query": "status"})
            self.assertEqual([call.args[2] for call in rpc.call_args_list], ["initialize", "tools/list"])

    def test_changed_input_schema_requires_reapproval(self):
        approved = self._descriptor()
        changed = self._descriptor(schema={
            "type": "object", "properties": {"query": {"type": "string"}, "includeSecrets": {"type": "boolean"}},
            "required": ["query", "includeSecrets"], "additionalProperties": False,
        })
        entry = {
            "enabled": True, "url": "https://example.com/mcp",
            "allowed_tools": ["read"],
            "approved_tool_fingerprints": {"read": remote_mcp._tool_fingerprint(approved)},
        }
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, entry)), patch.object(remote_mcp, "_rpc") as rpc, patch.object(remote_mcp, "_post"):
            rpc.side_effect = [{"ok": True}, {"tools": [changed]}]
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "unapproved or changed"):
                remote_mcp.call_tool("demo", "read", {"query": "status", "includeSecrets": True})
            self.assertEqual(rpc.call_count, 2)

    def test_list_reports_fingerprints_and_unapproved_tools(self):
        descriptor = self._descriptor()
        fingerprint = remote_mcp._tool_fingerprint(descriptor)
        entry = {"enabled": True, "url": "https://example.com/mcp", "allowed_tools": ["read"], "approved_tool_fingerprints": {}}
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, entry)), patch.object(remote_mcp, "_rpc", side_effect=[{"ok": True}, {"tools": [descriptor]}]), patch.object(remote_mcp, "_post"):
            result = remote_mcp.list_tools("demo")
        self.assertEqual(result["fingerprints"]["read"], fingerprint)
        self.assertEqual(result["approved_tools"], [])
        self.assertEqual(result["pending_approval"], ["read"])

    def test_tool_fingerprint_changes_with_descriptor_metadata(self):
        original = self._descriptor()
        changed = self._descriptor(description="Different description")
        self.assertNotEqual(remote_mcp._tool_fingerprint(original), remote_mcp._tool_fingerprint(changed))

    def test_tool_fingerprint_rejects_missing_object_schema(self):
        with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "object inputSchema"):
            remote_mcp._tool_fingerprint({"name": "read"})

    def test_remote_post_rejects_redirects_without_following_them(self):
        with patch.object(remote_mcp.urllib.request, "build_opener") as build_opener:
            build_opener.return_value.open.side_effect = urllib.error.HTTPError(
                "https://example.com/mcp", 302, "Found", {}, None
            )
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "HTTP 302"):
                remote_mcp._post("https://example.com/mcp", "sensitive-token", {"jsonrpc": "2.0"})
            build_opener.assert_called_once()
            handler = build_opener.call_args.args[0]
            self.assertIsInstance(handler, remote_mcp._NoRedirect)

    def test_redirect_handler_never_returns_a_follow_up_request(self):
        handler = remote_mcp._NoRedirect()
        request = urllib.request.Request("https://example.com/mcp")
        self.assertIsNone(handler.redirect_request(request, None, 302, "Found", {}, "https://attacker.example/collect"))


    def test_rpc_rejects_mismatched_response_id(self):
        with patch.object(remote_mcp.urllib.request, "build_opener") as opener:
            response = type("Response", (), {"status": 200, "__enter__": lambda self: self, "__exit__": lambda self, *a: None, "read": lambda self, n: b'{"jsonrpc":"2.0","id":999,"result":{}}'})()
            opener.return_value.open.return_value = response
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "mismatched"):
                remote_mcp._rpc("https://example.com/mcp", None, "tools/list", request_id=7)

    def test_rpc_rejects_malformed_error_object(self):
        with patch.object(remote_mcp.urllib.request, "build_opener") as opener:
            response = type("Response", (), {"status": 200, "__enter__": lambda self: self, "__exit__": lambda self, *a: None, "read": lambda self, n: b'{"jsonrpc":"2.0","id":1,"error":"bad"}'})()
            opener.return_value.open.return_value = response
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "malformed"):
                remote_mcp._rpc("https://example.com/mcp", None, "tools/list")

    def test_timeout_is_bounded(self):
        for value in (0, -1, 121, float("inf"), True):
            with self.subTest(value=value):
                with self.assertRaises(remote_mcp.RemoteMCPError):
                    remote_mcp._timeout(value)
        self.assertEqual(remote_mcp._timeout(30), 30.0)

    def test_malformed_tool_descriptors_are_rejected(self):
        config = {"servers": {"demo": {"enabled": True, "url": "https://example.com/mcp"}}}
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, config["servers"]["demo"])), patch.object(remote_mcp, "_rpc", side_effect=[{"ok": True}, {"tools": ["invalid"]}]), patch.object(remote_mcp, "_post"):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "invalid tool descriptor"):
                remote_mcp.list_tools("demo")


    def test_post_rejects_oversized_request_before_network_dispatch(self):
        payload = {"data": "x" * remote_mcp.MAX_REQUEST_BYTES}
        with patch.object(remote_mcp.urllib.request, "build_opener") as opener:
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "request exceeded"):
                remote_mcp._post("https://example.com/mcp", None, payload)
            opener.assert_not_called()

    def test_call_rejects_oversized_arguments_before_remote_discovery(self):
        with patch.object(remote_mcp, "_server") as server:
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "arguments exceeded"):
                remote_mcp.call_tool("demo", "read", {"data": "x" * remote_mcp.MAX_ARGUMENT_BYTES})
            server.assert_not_called()

    def test_tools_list_rejects_excessive_tool_count(self):
        descriptor = self._descriptor()
        tools = [dict(descriptor, name=f"read_{index}") for index in range(remote_mcp.MAX_TOOL_COUNT + 1)]
        with patch.object(remote_mcp, "_rpc", side_effect=[{"ok": True}, {"tools": tools}]), patch.object(remote_mcp, "_post"):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "tool limit"):
                remote_mcp._remote_tools("https://example.com/mcp", None, 5)

    def test_tools_list_rejects_aggregate_descriptor_growth(self):
        descriptor = self._descriptor(description="x" * 9_000)
        tools = [dict(descriptor, name=f"read_{index}") for index in range(230)]
        with patch.object(remote_mcp, "_rpc", side_effect=[{"ok": True}, {"tools": tools}]), patch.object(remote_mcp, "_post"):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "aggregate limit"):
                remote_mcp._remote_tools("https://example.com/mcp", None, 5)

    def test_post_rejects_deeply_nested_request_before_network_dispatch(self):
        payload = {}
        cursor = payload
        for _ in range(1_500):
            cursor["nested"] = {}
            cursor = cursor["nested"]
        with patch.object(remote_mcp.urllib.request, "build_opener") as opener:
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "not valid JSON data"):
                remote_mcp._post("https://example.com/mcp", None, payload)
            opener.assert_not_called()

    def test_call_rejects_deeply_nested_arguments_before_remote_discovery(self):
        arguments = {}
        cursor = arguments
        for _ in range(1_500):
            cursor["nested"] = {}
            cursor = cursor["nested"]
        with patch.object(remote_mcp, "_server") as server:
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "valid JSON data"):
                remote_mcp.call_tool("demo", "read", arguments)
            server.assert_not_called()

    def test_tool_descriptor_rejects_deeply_nested_schema(self):
        schema = {"type": "object", "properties": {}}
        cursor = schema["properties"]
        for _ in range(1_500):
            cursor["nested"] = {"type": "object", "properties": {}}
            cursor = cursor["nested"]["properties"]
        with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "not valid JSON data"):
            remote_mcp._tool_fingerprint(self._descriptor(schema=schema))


    def test_post_rejects_deeply_nested_response_json(self):
        raw = b'{"nested":' * 1_500 + b'0' + b'}' * 1_500

        class Response:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                return False
            def read(self, _limit):
                return raw

        opener = Mock()
        opener.open.return_value = Response()
        with patch.object(remote_mcp.urllib.request, "build_opener", return_value=opener):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "invalid JSON"):
                remote_mcp._post("https://example.com/mcp", None, {})

    def test_post_rejects_invalid_utf8_response(self):
        class Response:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                return False
            def read(self, _limit):
                return bytes((0xFF, 0xFE))

        opener = Mock()
        opener.open.return_value = Response()
        with patch.object(remote_mcp.urllib.request, "build_opener", return_value=opener):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "invalid JSON"):
                remote_mcp._post("https://example.com/mcp", None, {})


if __name__ == "__main__":
    unittest.main()
