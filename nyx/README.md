# Nyx companion mock gateway

This directory contains an isolated Python prototype of the Nyx companion gateway. It is a loopback-only mock, not a production service, desktop application, or MindOS/Freefall runtime integration. The mock returns fixed responses and performs no computer actions. It makes no provider calls and requires no provider credentials or external network access.

## Included behavior

- `GET /healthz` reports process liveness; `GET /readyz` reports `ready-local-mock-only` and disabled external capabilities.
- Authenticated `GET /v1/models` lists only `nyx-mock`; authenticated `GET /v1/capabilities` reports unavailable provider, vision, grounding, speech, and Freefall capabilities.
- Authenticated `POST /v1/chat/completions` validates a bounded plain-text request and returns a fixed mock response. Its quota counter is local accounting, not provider token or spend data.
- Authenticated `POST /v1/sessions` and `GET /v1/sessions/{session_id}` expose observe-only session metadata scoped to the client key and server-side application allowlist.
- Session-bound preview and checkpoint routes validate narrow structured data. Previews are non-executable; checkpoints contain constrained identifiers rather than prompts or raw action payloads.

`nyx/gemini_adapter.py` contains pure text request/response mapping and a retry-boundary helper only. There is no HTTP transport, key loading, retry loop, streaming support, or gateway route that invokes it. `nyx/contracts.py` contains provisional strict payload validators; the contracts are not jointly frozen with MindOS, and memory writes remain disabled.

## Run locally

From the repository root, create a throwaway client secret for the local mock (never use a provider key):

```bash
cd nyx
export NYX_CLIENT_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
export NYX_DATABASE="/tmp/nyx.sqlite3"
export NYX_ALLOWED_APPS="Notepad,Calculator"
python3 -m nyx.gateway
```

The mock binds to loopback at `127.0.0.1:8787`. Check `http://127.0.0.1:8787/readyz`; readiness means only that the local mock is available.

## Test

```bash
cd nyx
python3 -m unittest discover -s tests -v
python3 -m compileall -q nyx tests
```

The 40-test suite covers the mock gateway, session-scoped checkpoints, strict contract validation, Gemini mapping, malformed inputs, and retry-boundary rules. Tests do not contact Google or any other service.

## Integration and operator boundaries

The component is intentionally separate from MindOS's runtime, manifest, and team tools. It is not wire-compatible with Freefall's separately maintained Windows client and does not implement its WebSocket session protocol or consent UI. No Windows device testing, real provider access, live model execution, or deployment has been performed.

Before any real provider transport, device control, or integration is considered, the owner and implementer must agree the protocol and threat model, authorize the account and scopes, define consent and emergency-stop behavior, establish secret handling and quota/error semantics, and add dedicated integration and device tests. Treat the existing Gemini mapper and boundary validators as source-only prototypes—not as working provider or MindOS integrations.
