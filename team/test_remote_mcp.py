import json
import os
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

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

    def test_tool_call_requires_explicit_allowlist(self):
        config = {"servers": {"demo": {"enabled": True, "url": "https://example.com/mcp", "allowed_tools": ["read"]}}}
        with patch.object(remote_mcp, "_server", return_value=("https://example.com/mcp", None, config["servers"]["demo"])), patch.object(remote_mcp, "_rpc") as rpc, patch.object(remote_mcp, "_post"):
            rpc.side_effect = [{"ok": True}, {"content": [{"type": "text", "text": "ok"}]}]
            result = remote_mcp.call_tool("demo", "read", {})
            self.assertEqual(result["tool"], "read")
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp.call_tool("demo", "write", {})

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

if __name__ == "__main__":
    unittest.main()
