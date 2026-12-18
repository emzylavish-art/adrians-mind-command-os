"""Pinned HTTPS transport for remote MCP endpoints.

Resolve every address before connecting, reject any non-global answer, and pin
the TCP socket to the selected address while retaining hostname-based TLS SNI
and certificate verification. Redirects are never followed.
"""
import http.client
import ipaddress
import socket
import ssl
import urllib.parse


class PinnedRequestError(RuntimeError):
    pass


def _public_pin(hostname):
    try:
        literal = ipaddress.ip_address(hostname)
        addresses = [str(literal)]
    except ValueError:
        try:
            rows = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
        except OSError:
            raise PinnedRequestError("hostname resolution failed") from None
        addresses = list(dict.fromkeys(row[4][0] for row in rows))
    if not addresses:
        raise PinnedRequestError("hostname resolution returned no addresses")
    parsed = []
    for address in addresses:
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            raise PinnedRequestError("hostname resolution returned an invalid address") from None
        # is_global rejects loopback, private, link-local, reserved,
        # documentation, multicast, unspecified and transition ranges.
        if not ip.is_global:
            raise PinnedRequestError("hostname resolved to a non-public address")
        parsed.append(ip)
    return next((ip for ip in parsed if ip.version == 4), parsed[0])


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, hostname, port, pinned_ip, timeout):
        super().__init__(hostname, port=port, timeout=timeout, context=ssl.create_default_context())
        self._pinned_ip = str(pinned_ip)

    def connect(self):
        raw = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except Exception:
            raw.close()
            raise


def pinned_https_post(url, headers, body, timeout):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise PinnedRequestError("invalid HTTPS endpoint")
    try:
        port = parsed.port or 443
    except ValueError:
        raise PinnedRequestError("invalid HTTPS port") from None
    if not 1 <= port <= 65535:
        raise PinnedRequestError("invalid HTTPS port")
    pin = _public_pin(parsed.hostname)
    connection = _PinnedHTTPSConnection(parsed.hostname, port, pin, timeout)
    path = urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
    request_headers = dict(headers)
    if port != 443:
        request_headers["Host"] = f"{parsed.hostname}:{port}"
    else:
        request_headers["Host"] = parsed.hostname
    try:
        connection.request("POST", path, body=body, headers=request_headers)
        response = connection.getresponse()
        # Do not follow 3xx: a redirect could send a bearer token elsewhere.
        raw = response.read(2_000_001)
        return response.status, raw
    finally:
        connection.close()
