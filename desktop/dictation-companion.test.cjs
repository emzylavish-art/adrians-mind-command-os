const assert = require("node:assert/strict");
const test = require("node:test");
const { decideInsert, escapeSendKeys, isCrossSiteBrowserRequest, isLoopbackAddress, psSingleQuote } = require("./dictation-companion.cjs");

test("Done on Windows reports insertion and does not send", () => {
  const result = decideInsert({ text: "Hello there", platform: "win32", typed: true });
  assert.equal(result.inserted, true);
  assert.match(result.note, /Nothing was sent/);
});

test("Done keeps the words when Windows did not type", () => {
  const result = decideInsert({ text: "organise my files", platform: "linux", typed: false });
  assert.equal(result.inserted, false);
  assert.equal(result.kept, "organise my files");
});

test("SendKeys special characters are escaped", () => {
  assert.equal(escapeSendKeys("a+b"), "a{+}b");
});

test("PowerShell single quoting neutralizes quotes, smart quotes, and newlines", () => {
  assert.equal(psSingleQuote("$(calc)'\r\n‘ok’"), "'$(calc)''  ''ok'''");
});

test("localhost dictation guard accepts only exact loopback addresses and blocks cross-site browser requests", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.5"), false);
  assert.equal(isLoopbackAddress("203.0.113.127.0.0.1"), false);
  assert.equal(isCrossSiteBrowserRequest({ origin: "https://evil.example" }), true);
  assert.equal(isCrossSiteBrowserRequest({ "sec-fetch-site": "cross-site" }), true);
  assert.equal(isCrossSiteBrowserRequest({ "sec-fetch-site": "none" }), false);
  assert.equal(isCrossSiteBrowserRequest({}), false);
});
