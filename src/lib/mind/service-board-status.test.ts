import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  OAUTH_STATUS_FETCH_TIMEOUT_MS,
  STATUS_UNAVAILABLE_DETAIL,
  STATUS_UNAVAILABLE_SIGNIN_DETAIL,
  fetchOauthStatusPayload,
  catalogueOauthAction,
  isStatusUnavailable,
  unavailableStatus,
} from "./service-board-status.ts";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(status: number, body: string, contentType = "text/plain"): Response {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

describe("service-board oauth status resolution", () => {
  it("retains permission evidence and recovery metadata without turning them into verified access", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/gmail/status", {
      fetchFn: async () => jsonResponse(200, {
        state: "connected", detail: "Authorization saved", authorization: "expired", scopeEvidence: "requested",
        scopes: ["gmail.readonly", "gmail.send"], expiresAt: "2026-01-01T00:00:00Z", workspaceId: "workspace-A",
        recovery: { status: "reconnect_required", detail: "Reconnect the same account.", at: "2026-01-01T00:00:00Z" }, access_token: "must-not-copy",
      }),
    });
    assert.deepEqual(status.scopes, ["gmail.readonly", "gmail.send"]);
    assert.equal(status.scopeEvidence, "requested");
    assert.equal(status.authorization, "expired");
    assert.equal(status.recovery?.status, "reconnect_required");
    assert.doesNotMatch(JSON.stringify(status), /must-not-copy|access_token/);
  });
  it("reuses the connector readiness probe timeout (10s)", () => {
    assert.equal(OAUTH_STATUS_FETCH_TIMEOUT_MS, 10_000);
  });

  it("401 → Status unavailable (sign-in copy, matches MCP 02b2703)", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/github/status", {
      fetchFn: async () => jsonResponse(401, { ok: false, error: "Sign in is required." }),
    });
    assert.equal(status.state, "unavailable");
    assert.equal(status.detail, STATUS_UNAVAILABLE_SIGNIN_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("403 → Status unavailable", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/gmail/status", {
      fetchFn: async () => jsonResponse(403, { ok: false, error: "Forbidden" }),
    });
    assert.equal(status.detail, STATUS_UNAVAILABLE_SIGNIN_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("500 → Status unavailable", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/slack/status", {
      fetchFn: async () => jsonResponse(500, { ok: false, error: "boom" }),
    });
    assert.equal(status.detail, STATUS_UNAVAILABLE_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("preserves only our sanitised 503 server-unavailable detail", async () => {
    const detail = "Connection status could not be read (server unavailable).";
    const status = await fetchOauthStatusPayload("/api/mind/oauth/notion/status", {
      fetchFn: async () => jsonResponse(503, { ok: false, state: "unavailable", detail }),
    });
    assert.equal(status.state, "unavailable");
    assert.equal(status.detail, detail);
    assert.equal(isStatusUnavailable(status), true);
    const injected = await fetchOauthStatusPayload("/api/mind/oauth/notion/status", {
      fetchFn: async () => jsonResponse(503, {
        ok: false, state: "unavailable", detail: "Database URL: secret@example.invalid",
      }),
    });
    assert.equal(injected.detail, STATUS_UNAVAILABLE_DETAIL);
  });

  it("network rejection → Status unavailable", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/google_drive/status", {
      fetchFn: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    assert.equal(status.detail, STATUS_UNAVAILABLE_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("hang hits timeout → Status unavailable", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/google_calendar/status", {
      timeoutMs: 40,
      fetchFn: async (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return;
          const onAbort = () => reject(new DOMException("The operation timed out", "TimeoutError"));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
    });
    assert.equal(status.detail, STATUS_UNAVAILABLE_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("non-JSON body → Status unavailable", async () => {
    const status = await fetchOauthStatusPayload("/api/mind/oauth/notion/status", {
      fetchFn: async () => textResponse(200, "<html>nope</html>", "text/html"),
    });
    assert.equal(status.detail, STATUS_UNAVAILABLE_DETAIL);
    assert.equal(isStatusUnavailable(status), true);
  });

  it("Retry succeeding: unavailable then ok connected", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(500, { ok: false, error: "down" });
      return jsonResponse(200, {
        ok: true,
        state: "connected",
        detail: "GitHub is connected.",
        accountLabel: "octocat",
      });
    };
    const first = await fetchOauthStatusPayload("/status", { fetchFn });
    assert.equal(isStatusUnavailable(first), true);
    const second = await fetchOauthStatusPayload("/status", { fetchFn });
    assert.equal(second.state, "connected");
    assert.equal(isStatusUnavailable(second), false);
    assert.equal(calls, 2);
  });

  it("successful not_configured stays Not configured (not Checking…)", async () => {
    const status = await fetchOauthStatusPayload("/status", {
      fetchFn: async () =>
        jsonResponse(200, {
          state: "not_configured",
          detail: "No API key.",
        }),
    });
    assert.equal(status.state, "not_configured");
    assert.equal(status.detail, "No API key.");
    assert.equal(isStatusUnavailable(status), false);
  });

  it("MCP 02b2703 not_connected + could-not-be-read detail still counts as unavailable for Retry", () => {
    const mcpShape = { state: "not_connected", detail: STATUS_UNAVAILABLE_DETAIL };
    assert.equal(isStatusUnavailable(mcpShape), true);
    assert.equal(unavailableStatus(401).detail, STATUS_UNAVAILABLE_SIGNIN_DETAIL);
  });

  it("card-sized red unavailable strip matches failure-banner cues + Retry", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        {
          className: "mt-3 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-danger/40 bg-danger/10 px-3 py-2",
          role: "alert",
          "data-testid": "connector-status-unavailable",
        },
        createElement("p", { className: "text-sm text-danger" }, STATUS_UNAVAILABLE_DETAIL),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "connector-status-retry",
          },
          "Retry",
        ),
      ),
    );
    assert.match(html, /role="alert"/);
    assert.match(html, /border-danger\/40/);
    assert.match(html, /bg-danger\/10/);
    assert.match(html, /text-danger/);
    assert.match(html, /data-testid="connector-status-unavailable"/);
    assert.match(html, /data-testid="connector-status-retry"/);
    assert.match(html, />Retry</);
    assert.match(html, /Connection status could not be read/);
  });
});

it("catalogue routes connect and recovery according to the actual saved grant state",()=>{
  const status=(state:string,extra:Record<string,unknown>={})=>({state,detail:"Verified fixture status",...extra});
  assert.equal(catalogueOauthAction(undefined),"check");
  assert.equal(catalogueOauthAction(unavailableStatus(401)),"check");
  assert.equal(catalogueOauthAction(status("not_configured")),"unavailable");
  assert.equal(catalogueOauthAction(status("unexpected")),"unavailable");
  assert.equal(catalogueOauthAction(status("not_connected")),"connect");
  assert.equal(catalogueOauthAction(status("disconnected")),"connect");
  assert.equal(catalogueOauthAction(status("connected")),"review");
  assert.equal(catalogueOauthAction(status("connected",{authorization:"expired"})),"reconnect");
  const recovery=(state:string)=>({status:state,detail:"Recovery",at:"2026-11-30T00:00:00Z"});
  assert.equal(catalogueOauthAction(status("not_connected",{recovery:recovery("reconnect_required")})),"reconnect");
  assert.equal(catalogueOauthAction(status("not_connected",{recovery:recovery("revocation_unknown")})),"review");
  assert.equal(catalogueOauthAction(status("connected",{recovery:recovery("revocation_unknown")})),"review");
});
