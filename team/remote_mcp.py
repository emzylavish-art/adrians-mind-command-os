#!/usr/bin/env python3
"""Explicitly configured, authenticated remote MCP-over-HTTPS client bridge.

Every request resolves and validates all DNS answers, pins the TCP connection to
one validated public address, preserves TLS hostname verification, and refuses
redirects. Bearer credentials and remote response bodies are never logged.
"""
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "team" / "remote_mcp.json"
NAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,80}$")
MAX_RESPONSE = 2_000_000
MAX_REQUEST = 1_000_000
MAX_TIMEOUT = 120


class RemoteMCPError(RuntimeError):
    pass


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPS connection that uses a validated IP but authenticates the URL host."""

    def __init__(self, hostname, port, pinned_address, timeout):
        self._pinned_address = pinned_address
        context = ssl.create_default_context()
        super().__init__(hostname, port=port, timeout=timeout, context=context)

    def connect(self):
        raw = socket.create_connection((self._pinned_address, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except Exception:
            raw.close()
            raise


def load_config():
    try:
        data = json.loads(CONFIG.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"servers": {}}
    if not isinstance(data, dict) or not isinstance(data.get("servers", {}), dict):
        raise RemoteMCPError("Remote MCP config must contain an object named servers.")
    return data


def _server(name, config=None):
    if not isinstance(name, str) or not NAME_RE.fullmatch(name):
        raise RemoteMCPError("Invalid remote server name.")
    source = config if config is not None else load_config()
    servers = source.get("servers", {}) if isinstance(source, dict) else {}
    entry = servers.get(name) if isinstance(servers, dict) else None
    if not isinstance(entry, dict) or entry.get("enabled") is not True:
        raise RemoteMCPError("Remote MCP server is not explicitly enabled.")

    url = entry.get("url")
    url_env = entry.get("url_env")
    if url_env:
        if not isinstance(url_env, str) or not NAME_RE.fullmatch(url_env):
            raise RemoteMCPError("Invalid endpoint environment variable name.")
        url = os.environ.get(url_env)
        if not url:
            raise RemoteMCPError("Required remote MCP endpoint environment variable is unset.")

    parsed = urllib.parse.urlsplit(url or "")
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or
            parsed.password or parsed.fragment):
        raise RemoteMCPError("Remote MCP endpoint must be an HTTPS URL without embedded credentials or fragments.")
    try:
        port = parsed.port or 443
    except ValueError:
        raise RemoteMCPError("Remote MCP endpoint has an invalid port.") from None
    if not 1 <= port <= 65535:
        raise RemoteMCPError("Remote MCP endpoint has an invalid port.")

    token_env = entry.get("token_env")
    if not isinstance(token_env, str) or not NAME_RE.fullmatch(token_env):
        raise RemoteMCPError("An explicit bearer token environment variable is required.")
    token = os.environ.get(token_env)
    if not token:
        raise RemoteMCPError("Required remote MCP bearer credential is unset.")

    allowed = entry.get("allowed_tools")
    if (not isinstance(allowed, list) or not allowed or
            not all(isinstance(item, str) and NAME_RE.fullmatch(item) for item in allowed) or
            len(set(allowed)) != len(allowed)):
        raise RemoteMCPError("An explicit, non-empty, unique allowed_tools list is required.")

    host = parsed.hostname.rstrip(".").lower()
    if host.endswith((".localhost", ".local", ".internal")) or host in {"localhost", "metadata.google.internal"}:
        raise RemoteMCPError("Local and internal remote MCP hostnames are refused.")
    return url, token, entry


def _resolve_public_address(hostname, port):
    """Resolve once; reject every non-global answer and return one address to pin."""
    host = hostname.rstrip(".").lower()
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if not literal.is_global:
            raise RemoteMCPError("Remote MCP endpoint resolves to a non-public address.")
        return str(literal)

    try:
        rows = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, socket.gaierror):
        raise RemoteMCPError("Remote MCP hostname could not be resolved.") from None
    addresses = []
    for row in rows:
        try:
            address = ipaddress.ip_address(row[4][0].split("%", 1)[0])
        except (ValueError, IndexError, TypeError):
            raise RemoteMCPError("Remote MCP DNS returned an invalid address.") from None
        if not address.is_global:
            raise RemoteMCPError("Remote MCP DNS returned a private, loopback, link-local, or reserved address.")
        value = str(address)
        if value not in addresses:
            addresses.append(value)
    if not addresses:
        raise RemoteMCPError("Remote MCP hostname returned no usable addresses.")
    return next((item for item in addresses if ":" not in item), addresses[0])


def _post(url, token, payload, timeout=30, request_headers=None, return_metadata=False):
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 1 <= timeout <= MAX_TIMEOUT:
        raise RemoteMCPError("Remote MCP timeout must be between 1 and 120 seconds.")
    parsed = urllib.parse.urlsplit(url or "")
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise RemoteMCPError("Remote MCP endpoint must be a valid HTTPS URL.")
    try:
        port = parsed.port or 443
    except ValueError:
        raise RemoteMCPError("Remote MCP endpoint has an invalid port.") from None
    if not 1 <= port <= 65535:
        raise RemoteMCPError("Remote MCP endpoint has an invalid port.")
    hostname = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
    if hostname.endswith((".localhost", ".local", ".internal")) or hostname in {"localhost", "metadata.google.internal"}:
        raise RemoteMCPError("Local and internal remote MCP hostnames are refused.")
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(body) > MAX_REQUEST:
        raise RemoteMCPError("Remote MCP request exceeded the 1 MB limit.")
    pinned = _resolve_public_address(hostname, port)
    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if request_headers:
        headers.update(request_headers)
    connection = _PinnedHTTPSConnection(hostname, port, pinned, timeout)
    try:
        connection.request("POST", path, body=body, headers=headers)
        response = connection.getresponse()
        if 300 <= response.status < 400:
            raise RemoteMCPError("Remote MCP redirects are refused; no redirected request was sent.")
        if response.status not in (200, 202):
            raise RemoteMCPError("Remote MCP returned an unsuccessful HTTP status.")
        length = response.getheader("Content-Length")
        if length:
            try:
                if int(length) > MAX_RESPONSE:
                    raise RemoteMCPError("Remote MCP response exceeded the 2 MB limit.")
            except ValueError:
                raise RemoteMCPError("Remote MCP returned an invalid content length.") from None
        raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise RemoteMCPError("Remote MCP response exceeded the 2 MB limit.")
        content_type = (response.getheader("Content-Type") or "application/json").lower()
        session_headers = {}
        session_id = response.getheader("Mcp-Session-Id")
        protocol_version = response.getheader("MCP-Protocol-Version") or "2025-03-26"
        if session_id:
            if len(session_id) > 512 or any(ord(char) < 33 or ord(char) > 126 for char in session_id):
                raise RemoteMCPError("Remote MCP returned an invalid session identifier.")
            if not re.fullmatch(r"\\d{4}-\\d{2}-\\d{2}", protocol_version):
                raise RemoteMCPError("Remote MCP returned an invalid protocol version.")
            session_headers["Mcp-Session-Id"] = session_id
            session_headers["MCP-Protocol-Version"] = protocol_version
    except RemoteMCPError:
        raise
    except (OSError, TimeoutError, ssl.SSLError, http.client.HTTPException) as exc:
        raise RemoteMCPError("Remote MCP request failed: " + type(exc).__name__ + ".") from None
    finally:
        connection.close()

    if not raw:
        message = None
    elif "text/event-stream" in content_type:
        message = _parse_sse_message(raw, payload.get("id"))
    else:
        try:
            message = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise RemoteMCPError("Remote MCP returned invalid JSON.") from None
    if message is not None:
        if not isinstance(message, dict):
            raise RemoteMCPError("Remote MCP response must be a JSON object.")
        expected_id = payload.get("id")
        if expected_id is not None and message.get("id") != expected_id:
            raise RemoteMCPError("Remote MCP response id did not match the request.")
        if message.get("error"):
            raise RemoteMCPError("Remote MCP JSON-RPC request failed.")
        result = message.get("result")
    else:
        result = None
    return (result, session_headers) if return_metadata else result


def _parse_sse_message(raw, expected_id=None):
    try:
        body = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise RemoteMCPError("Remote MCP returned invalid event-stream text.") from None
    for block in re.split(r"\r?\n\r?\n", body):
        data = [line[5:].lstrip() for line in block.splitlines() if line.startswith("data:")]
        if not data:
            continue
        payload = "\n".join(data)
        if payload == "[DONE]":
            continue
        try:
            message = json.loads(payload)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise RemoteMCPError("Remote MCP returned invalid event-stream JSON.") from None
        if isinstance(message, dict) and "id" in message:
            if expected_id is None or message.get("id") == expected_id:
                return message
    raise RemoteMCPError("Remote MCP event stream contained no matching JSON-RPC response.")


def _rpc(url, token, method, params=None, request_id=1, timeout=30, request_headers=None, return_metadata=False):
    return _post(url, token, {
        "jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}
    }, timeout=timeout, request_headers=request_headers, return_metadata=return_metadata)


def list_tools(server_name, timeout=30):
    url, token, entry = _server(server_name)
    _init_result, session_headers = _rpc(url, token, "initialize", {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "mind-command-os-remote-bridge", "version": "0.1.0"},
    }, timeout=timeout, return_metadata=True)
    _post(url, token, {"jsonrpc": "2.0", "method": "notifications/initialized"}, timeout=timeout, request_headers=session_headers)
    result = _rpc(url, token, "tools/list", timeout=timeout, request_headers=session_headers)
    tools = result.get("tools", []) if isinstance(result, dict) else []
    allowed = set(entry["allowed_tools"])
    tools = [tool for tool in tools if isinstance(tool, dict) and tool.get("name") in allowed]
    return {"server": server_name, "tools": tools, "count": len(tools)}


def call_tool(server_name, tool_name, arguments, timeout=30):
    if not isinstance(tool_name, str) or not NAME_RE.fullmatch(tool_name):
        raise RemoteMCPError("Invalid remote tool name.")
    if not isinstance(arguments, dict):
        raise RemoteMCPError("Remote tool arguments must be a JSON object.")
    url, token, entry = _server(server_name)
    if tool_name not in entry["allowed_tools"]:
        raise RemoteMCPError("Tool is not in this server's explicit allowed_tools list.")
    _init_result, session_headers = _rpc(url, token, "initialize", {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "mind-command-os-remote-bridge", "version": "0.1.0"},
    }, timeout=timeout, return_metadata=True)
    _post(url, token, {"jsonrpc": "2.0", "method": "notifications/initialized"}, timeout=timeout, request_headers=session_headers)
    result = _rpc(url, token, "tools/call", {
        "name": tool_name, "arguments": arguments
    }, timeout=timeout, request_headers=session_headers)
    if not isinstance(result, dict):
        raise RemoteMCPError("Remote MCP tools/call returned an invalid result.")
    return {"server": server_name, "tool": tool_name, "result": result}


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["list", "call"])
    parser.add_argument("--server", required=True)
    parser.add_argument("--tool")
    parser.add_argument("--arguments", default="{}")
    parser.add_argument("--timeout", type=int, default=30)
    args = parser.parse_args()
    try:
        if args.action == "list":
            result = list_tools(args.server, args.timeout)
        else:
            if not args.tool:
                parser.error("call requires --tool")
            result = call_tool(args.server, args.tool, json.loads(args.arguments), args.timeout)
        print(json.dumps({"status": "ready", "result": result}, indent=2))
    except (RemoteMCPError, ValueError) as exc:
        print(json.dumps({"status": "blocked", "error": str(exc)}, indent=2))
        raise SystemExit(2)


if __name__ == "__main__":
    main()
