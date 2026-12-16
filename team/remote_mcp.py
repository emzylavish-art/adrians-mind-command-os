#!/usr/bin/env python3
"""Explicitly configured remote MCP-over-HTTP client bridge.

Only named HTTPS endpoints from team/remote_mcp.json may be contacted.
Bearer tokens are read from environment variables and never returned or logged.
"""
import hashlib
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from json_bounds import validate_json_depth

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "team" / "remote_mcp.json"
NAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,80}$")
MAX_RESPONSE = 2_000_000
MAX_REQUEST_BYTES = 1_000_000
MAX_ARGUMENT_BYTES = 256_000
MAX_DESCRIPTOR_BYTES = 100_000
MAX_TOOL_COUNT = 256
MAX_TOOLSET_BYTES = 2_000_000
FINGERPRINT_RE = re.compile(r"^[a-f0-9]{64}$")
MIN_TIMEOUT = 1
MAX_TIMEOUT = 120


def _timeout(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not MIN_TIMEOUT <= value <= MAX_TIMEOUT:
        raise RemoteMCPError(f"Remote MCP timeout must be {MIN_TIMEOUT}..{MAX_TIMEOUT} seconds.")
    return float(value)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never forward an MCP bearer token to a redirect destination."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class RemoteMCPError(RuntimeError):
    pass


def _tool_fingerprint(tool):
    """Hash the complete reviewed descriptor so metadata/schema drift needs reapproval."""
    if not isinstance(tool, dict) or not isinstance(tool.get("name"), str) or not NAME_RE.fullmatch(tool["name"]):
        raise RemoteMCPError("Remote MCP tools/list contains an invalid tool descriptor.")
    if not isinstance(tool.get("inputSchema"), dict) or tool["inputSchema"].get("type") != "object":
        raise RemoteMCPError("Remote MCP tool descriptor must contain an object inputSchema.")
    if "description" in tool and (not isinstance(tool["description"], str) or len(tool["description"]) > 10_000):
        raise RemoteMCPError("Remote MCP tool description is invalid or too large.")
    if "title" in tool and (not isinstance(tool["title"], str) or len(tool["title"]) > 200):
        raise RemoteMCPError("Remote MCP tool title is invalid or too large.")
    if "annotations" in tool and not isinstance(tool["annotations"], dict):
        raise RemoteMCPError("Remote MCP tool annotations must be an object.")
    if "outputSchema" in tool and not isinstance(tool["outputSchema"], dict):
        raise RemoteMCPError("Remote MCP tool outputSchema must be an object.")
    try:
        validate_json_depth(tool, "Remote MCP tool descriptor")
        canonical = json.dumps(tool, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        encoded = canonical.encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise RemoteMCPError("Remote MCP tool descriptor is not valid JSON data.") from None
    if len(encoded) > MAX_DESCRIPTOR_BYTES:
        raise RemoteMCPError("Remote MCP tool descriptor exceeded the 100 KB limit.")
    return hashlib.sha256(encoded).hexdigest()


def _approved_fingerprints(entry):
    approved = entry.get("approved_tool_fingerprints", {})
    if not isinstance(approved, dict):
        raise RemoteMCPError("approved_tool_fingerprints must be an object keyed by tool name.")
    for name, fingerprint in approved.items():
        if not isinstance(name, str) or not NAME_RE.fullmatch(name) or not isinstance(fingerprint, str) or not FINGERPRINT_RE.fullmatch(fingerprint):
            raise RemoteMCPError("approved_tool_fingerprints contains an invalid tool name or SHA-256 fingerprint.")
    return approved


def _remote_tools(url, token, timeout):
    _rpc(url, token, "initialize", {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "mind-command-os-remote-bridge", "version": "0.1.0"},
    }, timeout=timeout)
    _post(url, token, {"jsonrpc": "2.0", "method": "notifications/initialized"}, timeout=timeout)
    result = _rpc(url, token, "tools/list", timeout=timeout)
    if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
        raise RemoteMCPError("Remote MCP tools/list returned an invalid result.")
    tools = result["tools"]
    if len(tools) > MAX_TOOL_COUNT:
        raise RemoteMCPError(f"Remote MCP tools/list exceeded the {MAX_TOOL_COUNT}-tool limit.")
    fingerprints = {}
    total_descriptor_bytes = 0
    for tool in tools:
        fingerprint = _tool_fingerprint(tool)
        total_descriptor_bytes += len(json.dumps(tool, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8"))
        if total_descriptor_bytes > MAX_TOOLSET_BYTES:
            raise RemoteMCPError("Remote MCP tool descriptors exceeded the 2 MB aggregate limit.")
        name = tool["name"]
        if name in fingerprints:
            raise RemoteMCPError("Remote MCP tools/list contains duplicate tool names.")
        fingerprints[name] = fingerprint
    return tools, fingerprints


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
    servers = (config or load_config()).get("servers", {})
    entry = servers.get(name)
    if not isinstance(entry, dict) or entry.get("enabled") is not True:
        raise RemoteMCPError(f"Remote MCP server is not explicitly enabled: {name}")
    url = entry.get("url")
    url_env = entry.get("url_env")
    if url_env:
        if not NAME_RE.fullmatch(url_env):
            raise RemoteMCPError("Invalid endpoint environment variable name.")
        url = os.environ.get(url_env)
        if not url:
            raise RemoteMCPError(f"Required endpoint environment variable is unset: {url_env}")
    if not isinstance(url, str) or not url or any(ord(char) < 32 for char in url):
        raise RemoteMCPError("Remote MCP endpoint must be a valid HTTPS URL.")
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError:
        raise RemoteMCPError("Remote MCP endpoint has an invalid port or URL.") from None
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise RemoteMCPError("Remote MCP endpoint must be an HTTPS URL without embedded credentials.")
    token_env = entry.get("token_env")
    if token_env:
        if not NAME_RE.fullmatch(token_env):
            raise RemoteMCPError("Invalid token environment variable name.")
        token = os.environ.get(token_env)
        if not token:
            raise RemoteMCPError(f"Required credential environment variable is unset: {token_env}")
    else:
        token = None
    if port is not None and not 1 <= port <= 65535:
        raise RemoteMCPError("Remote MCP endpoint port is invalid.")
    return url, token, entry


def _post(url, token, payload, timeout=30, expected_id=None):
    timeout = _timeout(timeout)
    try:
        validate_json_depth(payload, "Remote MCP request")
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise RemoteMCPError("Remote MCP request is not valid JSON data.") from None
    if len(body) > MAX_REQUEST_BYTES:
        raise RemoteMCPError("Remote MCP request exceeded the 1 MB limit.")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        # Redirects are rejected: even HTTPS-to-HTTPS redirects can move a bearer
        # credential to a different authority. Configure the final MCP URL instead.
        opener = urllib.request.build_opener(_NoRedirect())
        with opener.open(request, timeout=timeout) as response:
            raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise RemoteMCPError("Remote MCP response exceeded the 2 MB limit.")
            if response.status not in (200, 202):
                raise RemoteMCPError(f"Remote MCP returned HTTP {response.status}.")
    except urllib.error.HTTPError as exc:
        # Never include request headers or response bodies that could contain secrets.
        raise RemoteMCPError(f"Remote MCP returned HTTP {exc.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RemoteMCPError(f"Remote MCP request failed: {type(exc).__name__}.") from None
    if not raw:
        return None
    try:
        message = json.loads(raw)
        validate_json_depth(message, "Remote MCP response")
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise RemoteMCPError("Remote MCP returned invalid JSON.") from None
    if not isinstance(message, dict):
        raise RemoteMCPError("Remote MCP response must be a JSON object.")
    if expected_id is not None:
        if message.get("jsonrpc") != "2.0" or message.get("id") != expected_id:
            raise RemoteMCPError("Remote MCP returned a mismatched JSON-RPC response.")
        has_result, has_error = "result" in message, "error" in message
        if has_result == has_error:
            raise RemoteMCPError("Remote MCP response must contain exactly one of result or error.")
    if "error" in message:
        err = message["error"]
        if not isinstance(err, dict) or isinstance(err.get("code"), bool) or not isinstance(err.get("code"), int) or not isinstance(err.get("message"), str):
            raise RemoteMCPError("Remote MCP returned a malformed JSON-RPC error.")
        raise RemoteMCPError(f"Remote MCP JSON-RPC error: {err['code']} {err['message'][:300]}")
    return message.get("result")


def _rpc(url, token, method, params=None, request_id=1, timeout=30):
    return _post(url, token, {
        "jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}
    }, timeout=timeout, expected_id=request_id)


def list_tools(server_name, timeout=30):
    """Inspect live descriptors and show which exact versions are approved."""
    url, token, entry = _server(server_name)
    tools, fingerprints = _remote_tools(url, token, timeout)
    allowed = entry.get("allowed_tools", [])
    if not isinstance(allowed, list) or not all(isinstance(x, str) and NAME_RE.fullmatch(x) for x in allowed):
        raise RemoteMCPError("allowed_tools must be a list of valid tool names.")
    approved = _approved_fingerprints(entry)
    pending = [
        name for name, fingerprint in fingerprints.items()
        if name not in allowed or approved.get(name) != fingerprint
    ]
    return {
        "server": server_name,
        "tools": tools,
        "count": len(tools),
        "fingerprints": fingerprints,
        "approved_tools": sorted(name for name, fingerprint in fingerprints.items()
                                 if name in allowed and approved.get(name) == fingerprint),
        "pending_approval": sorted(pending),
    }


def call_tool(server_name, tool_name, arguments, timeout=30):
    if not isinstance(tool_name, str) or not NAME_RE.fullmatch(tool_name):
        raise RemoteMCPError("Invalid remote tool name.")
    if not isinstance(arguments, dict):
        raise RemoteMCPError("Remote tool arguments must be a JSON object.")
    try:
        validate_json_depth(arguments, "Remote tool arguments")
        argument_bytes = json.dumps(arguments, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise RemoteMCPError("Remote tool arguments must contain valid JSON data.") from None
    if len(argument_bytes) > MAX_ARGUMENT_BYTES:
        raise RemoteMCPError("Remote tool arguments exceeded the 256 KB limit.")
    url, token, entry = _server(server_name)
    allowed = entry.get("allowed_tools")
    if not isinstance(allowed, list) or tool_name not in allowed:
        raise RemoteMCPError("Tool is not in this server's explicit allowed_tools list.")
    approved = _approved_fingerprints(entry)
    tools, fingerprints = _remote_tools(url, token, timeout)
    if tool_name not in fingerprints:
        raise RemoteMCPError("Approved remote MCP tool is no longer advertised by the server.")
    current = fingerprints[tool_name]
    if approved.get(tool_name) != current:
        raise RemoteMCPError(
            "Remote MCP tool descriptor is unapproved or changed. Review list output and explicitly update approved_tool_fingerprints before calling it."
        )
    result = _rpc(url, token, "tools/call", {
        "name": tool_name, "arguments": arguments
    }, timeout=timeout)
    if not isinstance(result, dict):
        raise RemoteMCPError("Remote MCP tools/call returned an invalid result.")
    return {"server": server_name, "tool": tool_name, "descriptor_fingerprint": current, "result": result}


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["list", "call"])
    parser.add_argument("--server", required=True)
    parser.add_argument("--tool")
    parser.add_argument("--arguments", default="{}")
    parser.add_argument("--timeout", type=int, default=30, help="Request timeout in seconds (1..120).")
    args = parser.parse_args()
    try:
        _timeout(args.timeout)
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
