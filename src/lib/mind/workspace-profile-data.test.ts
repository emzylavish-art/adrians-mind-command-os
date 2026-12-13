import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultWorkspaceProfile, formatProfileDate, formatProfileTime, readWorkspaceProfile, validateWorkspaceProfile } from "./workspace-profile-data.ts";

test("profile migration preserves existing name and handle while adding safe defaults", () => {
  const fallback = defaultWorkspaceProfile("Ada");
  const migrated = readWorkspaceProfile(JSON.stringify({ name: "Ada Lovelace", handle: "ada", projects: ["p1"] }), fallback);
  assert.equal(migrated.name, "Ada Lovelace");
  assert.equal(migrated.handle, "ada");
  assert.equal(migrated.bio, "");
  assert.equal(migrated.location, "");
  assert.equal(migrated.language, "en-US");
  assert.equal(migrated.timeZone, fallback.timeZone);
  assert.deepEqual(migrated.projects, ["p1"]);
});

test("profile reader rejects malformed values and bounds untrusted saved fields", () => {
  const fallback = defaultWorkspaceProfile("Fallback");
  assert.equal(readWorkspaceProfile("{broken", fallback), fallback);
  assert.equal(readWorkspaceProfile(JSON.stringify({ name: "  " }), fallback), fallback);
  const parsed = readWorkspaceProfile(JSON.stringify({
    name: "N".repeat(100), handle: "h".repeat(100), bio: "b".repeat(400),
    location: "l".repeat(200), language: "x".repeat(50), timeZone: "t".repeat(100),
    projects: ["ok", 2, null], avatar: "javascript:alert(1)",
  }), fallback);
  assert.equal(parsed.name.length, 70);
  assert.equal(parsed.handle.length, 40);
  assert.equal(parsed.bio.length, 280);
  assert.equal(parsed.location.length, 100);
  assert.equal(parsed.language, fallback.language);
  assert.equal(parsed.timeZone, fallback.timeZone);
  assert.deepEqual(parsed.projects, ["ok"]);
  assert.equal(parsed.avatar, undefined);
});

test("profile validation rejects invalid language and timezone values", () => {
  const profile = defaultWorkspaceProfile("Ada");
  assert.equal(validateWorkspaceProfile({ ...profile, language: "not_a_language_tag" }), "Enter a valid language tag, such as en-US.");
  assert.equal(validateWorkspaceProfile({ ...profile, timeZone: "Mars/Olympus" }), "Enter a valid IANA time zone, such as America/New_York.");
  assert.equal(validateWorkspaceProfile({ ...profile, name: " " }), "Enter a display name.");
  assert.equal(validateWorkspaceProfile(profile), undefined);
});

test("profile date and time formats are applied to profile activity labels", () => {
  const profile = defaultWorkspaceProfile("Ada");
  assert.equal(formatProfileDate("2026-12-13", profile), "12/13/2026");
  assert.equal(formatProfileDate("2026-12-13", { ...profile, dateFormat: "DD/MM/YYYY" }), "13/12/2026");
  assert.equal(formatProfileDate("2026-12-13", { ...profile, dateFormat: "YYYY-MM-DD" }), "2026-12-13");
  assert.equal(formatProfileDate("not-a-date", profile), "not-a-date");
  const at = new Date("2026-01-02T13:05:00.000Z");
  assert.equal(formatProfileTime(at, { ...profile, timeZone: "UTC", timeFormat: "24h" }), "13:05");
  assert.equal(formatProfileTime(at, { ...profile, timeZone: "UTC", timeFormat: "12h" }), "1:05 PM");
});

test("sharing remains opt-in for private profile fields", () => {
  const fallback = defaultWorkspaceProfile("Ada");
  assert.equal(fallback.shareBio, false);
  assert.equal(fallback.shareLocation, false);
  assert.equal(fallback.shareHandle, false);
  const parsed = readWorkspaceProfile(JSON.stringify({ name: "Ada", bio: "Private", location: "Private", shareBio: true }), fallback);
  assert.equal(parsed.shareBio, true);
  assert.equal(parsed.shareLocation, false);
  assert.equal(parsed.shareHandle, false);
});

test("profile reader falls back from corrupt saved locale and timezone values", () => {
  const fallback = defaultWorkspaceProfile("Ada");
  const parsed = readWorkspaceProfile(JSON.stringify({ name: "Ada", language: "bad_tag", timeZone: "Mars/Olympus" }), fallback);
  assert.equal(parsed.language, fallback.language);
  assert.equal(parsed.timeZone, fallback.timeZone);
  assert.doesNotThrow(() => formatProfileTime(new Date("2026-01-02T13:05:00.000Z"), parsed));
});

test("profile handle is private unless explicitly included in sharing", () => {
  const fallback = defaultWorkspaceProfile("Ada");
  const parsed = readWorkspaceProfile(JSON.stringify({ name: "Ada", handle: "ada" }), fallback);
  assert.equal(parsed.shareHandle, false);
  assert.equal(readWorkspaceProfile(JSON.stringify({ name: "Ada", handle: "ada", shareHandle: true }), fallback).shareHandle, true);
});
