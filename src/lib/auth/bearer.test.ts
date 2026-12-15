import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBearerHeader, readBearerToken } from "./bearer.ts";

describe("parseBearerHeader", () => {
  it("extracts a valid bearer token case-insensitively", () => {
    assert.equal(parseBearerHeader("Bearer abc123"), "abc123");
    assert.equal(parseBearerHeader("bearer   tok.en_1-2  "), "tok.en_1-2");
    assert.equal(parseBearerHeader("BEARER xyz"), "xyz");
  });

  it("rejects non-Bearer schemes, empty headers, and malformed tokens", () => {
    assert.equal(parseBearerHeader(undefined), undefined);
    assert.equal(parseBearerHeader(null), undefined);
    assert.equal(parseBearerHeader(""), undefined);
    assert.equal(parseBearerHeader("Bearer"), undefined);
    assert.equal(parseBearerHeader("Bearer    "), undefined);
    assert.equal(parseBearerHeader("Basic dXNlcjpwYXNz"), undefined);
    assert.equal(parseBearerHeader("Token abc123"), undefined);
    assert.equal(parseBearerHeader("Bearer two words"), undefined);
    assert.equal(parseBearerHeader("abc123"), undefined);
  });

  it("reads the authorization header from a Request object", () => {
    const req = new Request("https://example.test/api", {
      headers: { authorization: "Bearer session-token" },
    });
    assert.equal(readBearerToken(req), "session-token");

    const basic = new Request("https://example.test/api", {
      headers: { authorization: "Basic abc" },
    });
    assert.equal(readBearerToken(basic), undefined);
  });
});
