import http.client
import json
import sys
import threading
import unittest
import hashlib
import base64
import io
from email.message import Message
from pathlib import Path
from http.server import ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "team"))
import mcp_http  # noqa: E402
import runner  # noqa: E402
from oauth import OAuthManager  # noqa: E402


class MCPHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.token = "unit-test-token"
        cls.server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            mcp_http.make_handler(cls.token, runner.load_manifest()),
        )
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        payload = None if body is None else json.dumps(body)
        conn.request(method, path, body=payload, headers=headers or {})
        response = conn.getresponse()
        raw = response.read()
        conn.close()
        parsed = json.loads(raw) if raw else None
        return response.status, parsed

    def test_health_endpoint(self):
        status, body = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(body, {"status": "ok"})

    def test_requires_bearer_token(self):
        status, body = self.request("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                    {"Content-Type": "application/json", "Host": "localhost", "Origin": "https://attacker.example"})
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "Unauthorized.")

    def test_authenticated_tools_list(self):
        status, body = self.request(
            "POST", "/mcp",
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            {"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(status, 200)
        names = [tool["name"] for tool in body["result"]["tools"]]
        self.assertIn("rea.scan", names)
        self.assertIn("team.worker", names)
        self.assertIn("team.agent.resolve", names)
        self.assertIn("model.generate", names)
        self.assertIn("notion.controller", names)

    def test_notification_returns_accepted(self):
        status, body = self.request(
            "POST", "/mcp",
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(status, 202)
        self.assertIsNone(body)

    def test_wrong_path_is_not_found(self):
        status, body = self.request(
            "POST", "/wrong",
            {"jsonrpc": "2.0", "id": 3, "method": "ping"},
            {"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(status, 404)

    def test_invalid_jsonrpc_is_rejected(self):
        status, body = self.request(
            "POST", "/mcp", {"jsonrpc": "1.0", "id": 3, "method": "ping"},
            {"Content-Type": "application/json", "Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], -32600)

    def test_ephemeral_oauth_store_is_rejected_outside_development(self):
        from unittest.mock import patch

        with patch.dict("os.environ", {"MCP_OAUTH_ISSUER": "https://mcp.example.test", "MCP_ENV": "production"}):
            with self.assertRaisesRegex(RuntimeError, "development-only"):
                mcp_http.create_oauth_manager_from_env()

    def test_ephemeral_oauth_store_is_available_in_development(self):
        from unittest.mock import patch

        with patch.dict("os.environ", {"MCP_OAUTH_ISSUER": "https://mcp.example.test", "MCP_ENV": "development"}):
            manager = mcp_http.create_oauth_manager_from_env()
        self.assertIsInstance(manager, OAuthManager)

    def test_oauth_form_body_rejects_truncated_content_length(self):
        handler_type = mcp_http.make_handler("test", runner.load_manifest(), oauth=OAuthManager("https://issuer.example"))
        handler = handler_type.__new__(handler_type)
        handler.headers = Message()
        handler.headers["Content-Type"] = "application/x-www-form-urlencoded"
        handler.headers["Content-Length"] = "10"
        handler.rfile = io.BytesIO(b"short")
        handler.close_connection = False
        sent = []
        handler._send = lambda status, payload=None, **kwargs: sent.append((status, payload))
        self.assertIsNone(handler._form_body())
        self.assertTrue(handler.close_connection)
        self.assertEqual(sent[0][0], 400)
        self.assertIn("Incomplete form body", sent[0][1]["error_description"])

    def test_oauth_discovery_and_bearer_token(self):
        manager = OAuthManager("https://mcp.example.test", audience="https://mcp.example.test/mcp", secret="test")
        manager.register_client("client", ["https://client.example.test/callback"])
        verifier = "v" * 43
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        location = manager.authorize({"response_type": "code", "client_id": "client", "redirect_uri": "https://client.example.test/callback", "scope": "mind.tools", "code_challenge": challenge, "code_challenge_method": "S256"}, subject="owner")
        code = location.split("code=", 1)[1]
        token = manager.exchange({"code": code, "client_id": "client", "redirect_uri": "https://client.example.test/callback", "code_verifier": verifier})
        server = ThreadingHTTPServer(("127.0.0.1", 0), mcp_http.make_handler("", runner.load_manifest(), oauth=manager))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/.well-known/oauth-authorization-server")
            response = conn.getresponse(); metadata = json.loads(response.read()); conn.close()
            self.assertEqual(response.status, 200)
            self.assertEqual(metadata["code_challenge_methods_supported"], ["S256"])
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("POST", "/mcp", json.dumps({"jsonrpc": "2.0", "id": 4, "method": "ping"}), {"Content-Type": "application/json", "Authorization": f"Bearer {token['access_token']}"})
            response = conn.getresponse(); body = json.loads(response.read()); conn.close()
            self.assertEqual(response.status, 200)
            self.assertEqual(body["result"], {})
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=3)


    def _raw_request(self, headers, body):
        import socket
        request = "POST /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer " + self.token + "\r\nContent-Type: application/json\r\n" + headers + "Connection: close\r\n\r\n"
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
            sock.sendall(request.encode("ascii") + body)
            chunks = []
            while True:
                try:
                    chunk = sock.recv(4096)
                except TimeoutError:
                    break
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks).decode("iso-8859-1")

    def test_rejects_transfer_encoding(self):
        response = self._raw_request("Content-Length: 2\r\nTransfer-Encoding: chunked\r\n", b"0\r\n\r\n")
        self.assertIn("400", response.split("\r\n", 1)[0])
        self.assertIn("Transfer-Encoding is not supported", response)

    def test_rejects_duplicate_content_length(self):
        response = self._raw_request("Content-Length: 2\r\nContent-Length: 2\r\n", b"{}")
        self.assertIn("400", response.split("\r\n", 1)[0])
        self.assertIn("Multiple Content-Length", response)


if __name__ == "__main__":
    unittest.main()
