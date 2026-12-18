# Hosted MCP transport

The repository has two MCP transports:

- `team/mcp_server.py`: stdio transport for an MCP host that launches a process.
- `team/mcp_http.py`: stateless JSON-over-HTTP transport for a hosted service.

The HTTP server is authenticated and does not make the repository publicly callable by
itself. It requires a secret bearer token supplied as `MCP_AUTH_TOKEN` in the hosting
platform's secret manager. Do not commit the token or place it in a public URL.

## Container

Build the image from the repository root:

```bash
docker build -f Dockerfile.mcp -t mind-command-mcp .
```

Run it with a token supplied by your secret manager:

```bash
docker run --rm -p 8080:8080 \
  -e MCP_AUTH_TOKEN="$MCP_AUTH_TOKEN" \
  mind-command-mcp
```

- MCP endpoint: `POST /mcp`
- Health endpoint: `GET /health`
- Default port: `8080`
- Authentication: `Authorization: Bearer <token>`

The transport returns JSON-RPC JSON responses and HTTP 202 for notifications. The remote client rejects HTTP redirects rather than forwarding bearer credentials to a potentially different host; configure the final HTTPS MCP endpoint directly. It is
stateless and does not implement the optional GET/SSE stream or server-initiated
notifications. Connect only MCP clients that support the JSON POST transport. Use
TLS at the hosting platform/reverse proxy. Set a strong secret and rotate it if exposed.

## Remote endpoint network safety

The Python remote bridge resolves every endpoint hostname before each request,
rejects the request if any DNS answer is non-public, and pins the TCP connection
to a validated public address while retaining hostname-based TLS certificate
verification. It does not follow HTTP redirects. Private, loopback, link-local,
reserved, documentation, multicast, and unspecified addresses are refused,
including mixed public/private DNS answers.

Run the focused regression suite from the repository root:

```bash
cd team && python3 -m unittest -v test_remote_mcp
```

Do not weaken the address policy to support private-network MCP servers. If an
internal MCP endpoint is required, expose it through an explicitly managed,
authenticated gateway with a separate reviewed trust boundary.

## Remote tool descriptor approval

A server's explicit allowed_tools name list is not sufficient approval: a server can
change a tool description or argument schema while keeping the same name. Every
advertised descriptor is therefore fingerprinted using canonical JSON and SHA-256.
The fingerprint covers the complete descriptor, including description, input/output
schemas, annotations and metadata. A descriptor over 100 KB or with an invalid
object input schema is rejected.

1. Configure the final HTTPS endpoint and secret environment variables.
2. Run python team/remote_mcp.py list --server n8n-mcp and review each tool's
   complete descriptor and displayed fingerprint out of band.
3. Only after human review, add the tool name to allowed_tools and copy its exact
   64-character fingerprint into approved_tool_fingerprints in team/remote_mcp.json.
4. Every call re-fetches tools/list and compares the current fingerprint with the
   reviewed value before sending tools/call. A new, missing, or changed descriptor
   is blocked. Reapproval requires another explicit review and a deliberate config
   update; the client never auto-approves a changed tool.

Example (replace the sample fingerprint only with the value produced by the reviewed
endpoint):

```json
{
  "allowed_tools": ["read_status"],
  "approved_tool_fingerprints": {
    "read_status": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }
}
```

## Deployment status

This adds deployable code and a container definition; it does not create a public
service, DNS name, or cloud deployment. A hosting target, secret, and deployment
authorization are still required. Local SQLite queue persistence is suitable for a
single persistent container volume; it is not shared durable storage for ephemeral
multi-instance serverless deployments.


## Publish the container image

A manual GitHub Actions workflow is available at
`.github/workflows/publish-mcp-image.yml`. In GitHub, open **Actions → Publish hosted
MCP container → Run workflow** and supply an image tag. It publishes to
`ghcr.io/<owner>/<repository>:<tag>` using the repository's GitHub Actions token.
The workflow validates the tag. Publishing the image is not the same as deploying a
running service; the hosting platform must still be configured with `MCP_AUTH_TOKEN`.
