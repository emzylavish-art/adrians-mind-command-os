import json
import os
import unittest
from unittest.mock import patch

import remote_mcp


def config_entry(**overrides):
    entry = {
        "enabled": True,
        "url": "https://mcp.example/tools",
        "token_env": "DEMO_MCP_TOKEN",
        "allowed_tools": ["read"],
    }
    entry.update(overrides)
    return {"servers": {"demo": entry}}


class FakeResponse:
    def __init__(self, status=200, body=None, headers=None):
        self.status = status
        self.body = body if body is not None else json.dumps({
            "jsonrpc": "2.0", "id": 1, "result": {"ok": True}
        }).encode("utf-8")
        self.headers = {key.lower(): value for key, value in (headers or {}).items()}

    def getheader(self, name):
        key = name.lower()
        if key == "content-length":
            return str(len(self.body))
        return self.headers.get(key)

    def read(self, limit):
        return self.body[:limit]


class FakeConnection:
    instances = []
    response = FakeResponse()
    responses = []

    def __init__(self, hostname, port, pinned_address, timeout):
        self.hostname = hostname
        self.port = port
        self.pinned_address = pinned_address
        self.timeout = timeout
        self.request_args = None
        self.closed = False
        FakeConnection.instances.append(self)

    def request(self, method, path, body=None, headers=None):
        self.request_args = (method, path, body, headers)

    def getresponse(self):
        if FakeConnection.responses:
            return FakeConnection.responses.pop(0)
        return FakeConnection.response

    def close(self):
        self.closed = True


class RemoteMCPConfigTests(unittest.TestCase):
    def setUp(self):
        FakeConnection.instances = []
        FakeConnection.response = FakeResponse()
        FakeConnection.responses = []

    def test_disabled_server_is_blocked(self):
        with self.assertRaises(remote_mcp.RemoteMCPError):
            remote_mcp._server("demo", {"servers": {"demo": {"enabled": False}}})

    def test_http_endpoint_is_blocked(self):
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config_entry(url="http://mcp.example/tools"))

    def test_embedded_credentials_are_blocked(self):
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config_entry(url="https://user:pass@mcp.example/tools"))

    def test_local_and_internal_hosts_are_blocked(self):
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            for host in ("localhost", "service.local", "metadata.google.internal"):
                with self.subTest(host=host):
                    with self.assertRaises(remote_mcp.RemoteMCPError):
                        remote_mcp._server("demo", config_entry(url="https://" + host + "/mcp"))

    def test_endpoint_can_be_read_from_environment(self):
        config = config_entry(url=None, url_env="DEMO_MCP_URL")
        with patch.dict(os.environ, {"DEMO_MCP_URL": "https://mcp.example/tools", "DEMO_MCP_TOKEN": "secret"}):
            self.assertEqual(remote_mcp._server("demo", config)[0], "https://mcp.example/tools")
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}, clear=True):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config)

    def test_bearer_token_is_mandatory(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "bearer"):
                remote_mcp._server("demo", config_entry())
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._server("demo", config_entry(token_env=None))

    def test_nonempty_explicit_allowlist_is_mandatory(self):
        with patch.dict(os.environ, {"DEMO_MCP_TOKEN": "secret"}):
            for allowed in (None, [], ["read", "read"], ["read", "not a tool"]):
                with self.subTest(allowed=allowed):
                    with self.assertRaises(remote_mcp.RemoteMCPError):
                        remote_mcp._server("demo", config_entry(allowed_tools=allowed))

    def test_tool_call_requires_explicit_allowlist(self):
        with patch.object(remote_mcp, "_server", return_value=(
            "https://mcp.example/tools", "secret", config_entry()["servers"]["demo"]
        )), patch.object(remote_mcp, "_rpc") as rpc, patch.object(remote_mcp, "_post"):
            rpc.side_effect = [{"ok": True}, {"content": [{"type": "text", "text": "ok"}]}]
            result = remote_mcp.call_tool("demo", "read", {})
            self.assertEqual(result["tool"], "read")
            self.assertEqual(rpc.call_args_list[-1].args[2], "tools/call")
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp.call_tool("demo", "write", {})

    def test_dns_rebinding_rejects_any_private_answer(self):
        answers = [
            (remote_mcp.socket.AF_INET, remote_mcp.socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
            (remote_mcp.socket.AF_INET, remote_mcp.socket.SOCK_STREAM, 6, "", ("169.254.169.254", 443)),
        ]
        with patch.object(remote_mcp.socket, "getaddrinfo", return_value=answers):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "private"):
                remote_mcp._resolve_public_address("rebinder.example", 443)

    def test_private_ip_literal_is_blocked_without_dns(self):
        with patch.object(remote_mcp.socket, "getaddrinfo") as lookup:
            with self.assertRaises(remote_mcp.RemoteMCPError):
                remote_mcp._resolve_public_address("127.0.0.1", 443)
            lookup.assert_not_called()

    def test_post_pins_socket_and_preserves_host_and_bearer(self):
        with patch.object(remote_mcp, "_resolve_public_address", return_value="8.8.8.8"), \
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            result = remote_mcp._post(
                "https://mcp.example:8443/rpc?version=1",
                "secret-token",
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )
        self.assertEqual(result, {"ok": True})
        connection = FakeConnection.instances[-1]
        self.assertEqual(connection.pinned_address, "8.8.8.8")
        method, path, _body, headers = connection.request_args
        self.assertEqual((method, path), ("POST", "/rpc?version=1"))
        self.assertEqual(headers["Authorization"], "Bearer secret-token")
        self.assertTrue(connection.closed)

    def test_streamable_http_session_headers_are_forwarded_after_initialize(self):
        FakeConnection.responses = [
            FakeResponse(body=json.dumps({"jsonrpc": "2.0", "id": 1, "result": {}}).encode(),
                         headers={"Mcp-Session-Id": "session-123", "MCP-Protocol-Version": "2025-03-26"}),
            FakeResponse(status=202, body=b""),
            FakeResponse(body=json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"tools": [{"name": "read"}]}}).encode()),
        ]
        with patch.object(remote_mcp, "_server", return_value=(
            "https://mcp.example/tools", "secret", config_entry()["servers"]["demo"]
        )), patch.object(remote_mcp, "_resolve_public_address", return_value="8.8.8.8"), \\
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            result = remote_mcp.list_tools("demo")
        self.assertEqual(result["count"], 1)
        self.assertNotIn("Mcp-Session-Id", FakeConnection.instances[0].request_args[3])
        for connection in FakeConnection.instances[1:]:
            headers = connection.request_args[3]
            self.assertEqual(headers["Mcp-Session-Id"], "session-123")
            self.assertEqual(headers["MCP-Protocol-Version"], "2025-03-26")

    def test_post_rejects_malformed_session_header_values(self):
        FakeConnection.response = FakeResponse(
            body=json.dumps({"jsonrpc": "2.0", "id": 1, "result": {}}).encode(),
            headers={"Mcp-Session-Id": "session-123\\r\\nInjected: yes", "MCP-Protocol-Version": "2025-03-26"},
        )
        with patch.object(remote_mcp, "_resolve_public_address", return_value="8.8.8.8"), \\
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "session identifier"):
                remote_mcp._post("https://mcp.example/rpc", "secret", {"jsonrpc": "2.0", "id": 1, "method": "initialize"}, return_metadata=True)

    def test_post_accepts_json_rpc_response_in_event_stream(self):
        payload = {"jsonrpc": "2.0", "id": 1, "result": {"ok": True}}
        body = ("event: message\ndata: " + json.dumps(payload) + "\n\n").encode()
        FakeConnection.response = FakeResponse(body=body, headers={"Content-Type": "text/event-stream"})
        with patch.object(remote_mcp, "_resolve_public_address", return_value="8.8.8.8"), \\
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            result = remote_mcp._post("https://mcp.example/rpc", "secret", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        self.assertEqual(result, {"ok": True})

    def test_post_refuses_redirect_without_following(self):
        FakeConnection.response = FakeResponse(status=302, body=b"")
        with patch.object(remote_mcp, "_resolve_public_address", return_value="8.8.8.8"), \
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "redirects"):
                remote_mcp._post("https://mcp.example/rpc", "secret", {"method": "tools/list"})
        self.assertEqual(len(FakeConnection.instances), 1)
        self.assertTrue(FakeConnection.instances[0].closed)

    def test_oversized_request_is_rejected_before_dns_or_network(self):
        with patch.object(remote_mcp.socket, "getaddrinfo") as lookup, \\
                patch.object(remote_mcp, "_PinnedHTTPSConnection", FakeConnection):
            with self.assertRaisesRegex(remote_mcp.RemoteMCPError, "1 MB limit"):
                remote_mcp._post("https://mcp.example/rpc", "secret", {"data": "x" * remote_mcp.MAX_REQUEST})
        lookup.assert_not_called()
        self.assertEqual(FakeConnection.instances, [])

    def test_timeout_is_bounded(self):
        with self.assertRaises(remote_mcp.RemoteMCPError):
            remote_mcp._post("https://mcp.example/rpc", "secret", {}, timeout=0)
        with self.assertRaises(remote_mcp.RemoteMCPError):
            remote_mcp._post("https://mcp.example/rpc", "secret", {}, timeout=121)


if __name__ == "__main__":
    unittest.main()
