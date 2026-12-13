import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyWorkspace } from "./workspace.ts";
import { DEFAULT_NOTIFICATION_PREFERENCES, isQuietHour, workspaceNotices } from "./notifications.ts";

test("pending approvals are urgent and repeated snapshots do not duplicate activity", () => {
  const ws = emptyWorkspace();
  ws.runs = [{ id: "r", state: "waiting_approval", goal: "Review exact destination", updatedAt: "2026-01-01T00:00:00Z" }] as unknown as typeof ws.runs;
  ws.audit = [{ id: "a", action: "finished", result: "Result ready", target: "r", at: "2026-01-01T00:00:00Z" }];
  ws.audit.push(ws.audit[0]!);
  const notices = workspaceNotices(ws);
  assert.equal(notices.length, 2); assert.equal(notices[0]?.view, "runs"); assert.equal(notices[0]?.urgent, true);
  assert.deepEqual(workspaceNotices(ws).map((n) => n.id), notices.map((n) => n.id));
  assert.equal(workspaceNotices(ws, { ...DEFAULT_NOTIFICATION_PREFERENCES, activity: false })[0]?.urgent, true);
});

test("quiet hours handle overnight intervals without removing urgent history", () => {
  const settings = { ...DEFAULT_NOTIFICATION_PREFERENCES, quietStart: 22, quietEnd: 7 };
  assert.equal(isQuietHour(settings, 23), true); assert.equal(isQuietHour(settings, 6), true); assert.equal(isQuietHour(settings, 12), false);
});

test("new approval identities stay unread even on the same run and identify destination", () => {
  const ws = emptyWorkspace();
  ws.runs = [{ id: "r", agentId: "a", state: "waiting_approval", goal: "Send reviewed content", updatedAt: "2026-01-01T00:00:00Z", pendingApproval: { id: "approval-one", tool: "mail.send", destination: "fixture@example.invalid", expiresAt: "2026-01-01T00:05:00Z" } }] as unknown as typeof ws.runs;
  const first = workspaceNotices(ws)[0]!;
  assert.match(first.detail, /mail.send → fixture@example.invalid/);
  ws.runs[0]!.pendingApproval!.id = "approval-two";
  assert.notEqual(workspaceNotices(ws)[0]!.id, first.id);
  assert.equal(workspaceNotices(ws)[0]!.group, first.group);
});

test("research versions and completed media retain direct authorized destinations", () => {
  const ws = emptyWorkspace();
  ws.chats = [
    { id: "saved", title: "Saved work", messages: [{ id: "image", role: "assistant", content: "Image", at: "2026-01-01T00:00:00Z", images: [{ origin: "generated", blobId: "fixture" }] }] },
    { id: "temporary", title: "Private", temporary: true, messages: [{ id: "private-video", role: "assistant", content: "Video", at: "2026-01-01T00:00:00Z", videoUrl: "https://example.invalid/video" }] },
  ] as typeof ws.chats;
  const reports = [1, 2].map((version) => ({ id: "report", version, question: "Fixture research", at: "2026-01-01T00:00:00Z" }));
  const rows = workspaceNotices(ws, DEFAULT_NOTIFICATION_PREFERENCES, reports);
  assert.equal(rows.length, 3);
  assert.equal(rows.find((row) => row.view === "chat")?.messageId, "image");
  assert.equal(rows.find((row) => row.view === "chat")?.target, "saved");
  assert.deepEqual(rows.filter((row) => row.view === "research").map((row) => row.id), ["research:report:1", "research:report:2"]);
  assert.equal(workspaceNotices(ws, { ...DEFAULT_NOTIFICATION_PREFERENCES, media: false, research: false }, reports).length, 0);
});

test("one damaged notification setting does not load another account's state", async () => {
  const { notificationIds, readNotificationPreferences, DEFAULT_NOTIFICATION_PREFERENCES } = await import("./notifications.ts");
  const storage = { getItem: (key: string) => key === "read" ? '["first",false,"second"]' : "broken" };
  assert.deepEqual(notificationIds(storage, "read"), ["first", "second"]);
  assert.deepEqual(notificationIds(storage, "dismissed"), []);
  assert.deepEqual(readNotificationPreferences(storage), DEFAULT_NOTIFICATION_PREFERENCES);
});


test("completed one-time reminders become stable scheduled inbox and delivery events", () => {
  const ws = emptyWorkspace();
  ws.schedules = [{
    id: "reminder-1",
    kind: "reminder",
    name: "Call the dentist",
    reminderText: "Confirm Friday's appointment",
    lastStatus: "ran",
    occurrences: [{
      id: "reminder:reminder-1:2026-12-12T14:00:00.000Z",
      dueAt: "2026-12-12T14:00:00.000Z",
      updatedAt: "2026-12-12T14:00:03.000Z",
      state: "completed",
      detail: "Confirm Friday's appointment",
    }],
  }] as unknown as typeof ws.schedules;
  ws.audit = [{
    id: "audit-1",
    at: "2026-12-12T14:00:03.000Z",
    action: "schedule_reminder_due",
    target: "reminder-1",
    result: "Confirm Friday's appointment",
  }];
  const first = workspaceNotices(ws).filter(notice => notice.view === "scheduled");
  const second = workspaceNotices(ws).filter(notice => notice.view === "scheduled");
  assert.equal(first.length, 1);
  assert.equal(first[0]?.id, "schedule-reminder:reminder:reminder-1:2026-12-12T14:00:00.000Z");
  assert.equal(first[0]?.title, "Reminder due");
  assert.equal(first[0]?.target, "reminder-1");
  assert.equal(first[0]?.at, "2026-12-12T14:00:03.000Z");
  assert.match(first[0]?.detail ?? "", /Confirm Friday's appointment/);
  assert.deepEqual(second.map(notice => notice.id), first.map(notice => notice.id));
  assert.deepEqual(first.map(notice => notice.channels), [[], []], "legacy reminders default to in-app only");
  const optedIn = structuredClone(ws);
  optedIn.schedules[0]!.notificationMethod = "both";
  assert.deepEqual(workspaceNotices(optedIn).filter(notice => notice.view === "scheduled").map(notice => notice.channels), [["push", "email"], ["push", "email"]]);
  assert.equal(workspaceNotices(ws).some(notice => notice.id === "activity:audit-1"), false);
  assert.equal(workspaceNotices(ws, { ...DEFAULT_NOTIFICATION_PREFERENCES, activity: false }).length, 0);
});

test("pending and skipped reminder occurrences do not appear as completed reminder events", () => {
  const ws = emptyWorkspace();
  ws.schedules = [{
    id: "reminder-2",
    kind: "reminder",
    name: "Pay invoice",
    occurrences: [
      { id: "pending", dueAt: "2026-12-12T15:00:00.000Z", updatedAt: "2026-12-12T14:00:00.000Z", state: "queued", detail: "" },
      { id: "skipped", dueAt: "2026-12-12T14:00:00.000Z", updatedAt: "2026-12-12T14:01:00.000Z", state: "skipped", detail: "Missed" },
    ],
  }] as unknown as typeof ws.schedules;
  assert.equal(workspaceNotices(ws).some(notice => notice.view === "scheduled"), false);
});


test("recurring reminders create one stable scheduled notice per completed occurrence", () => {
  const ws = emptyWorkspace();
  ws.schedules = [{
    id: "weekly-reminder",
    kind: "reminder",
    oneTime: false,
    name: "Weekly review",
    reminderText: "Review the week",
    enabled: true,
    occurrences: [
      { id: "reminder:weekly-reminder:2026-12-06T15:30:00.000Z", dueAt: "2026-12-06T15:30:00.000Z", updatedAt: "2026-12-06T15:30:02.000Z", state: "completed", detail: "Review the week" },
      { id: "reminder:weekly-reminder:2026-12-13T15:30:00.000Z", dueAt: "2026-12-13T15:30:00.000Z", updatedAt: "2026-12-13T15:30:02.000Z", state: "completed", detail: "Review the week" },
    ],
  }] as unknown as typeof ws.schedules;
  const first = workspaceNotices(ws).filter(notice => notice.view === "scheduled");
  const second = workspaceNotices(ws).filter(notice => notice.view === "scheduled");
  assert.equal(first.length, 2);
  assert.notEqual(first[0]?.id, first[1]?.id);
  assert.deepEqual(second.map(notice => notice.id), first.map(notice => notice.id));
  assert.equal(workspaceNotices(ws, { ...DEFAULT_NOTIFICATION_PREFERENCES, activity: false }).length, 0);
});


test("reminder notification methods constrain external channels without hiding the in-app notice", () => {
  const ws = emptyWorkspace();
  ws.schedules = (["in_app", "push", "email", "both"] as const).map((notificationMethod, index) => ({
    id: "method-" + notificationMethod, kind: "reminder" as const, name: notificationMethod,
    notificationMethod, occurrences: [{ id: "event-" + index, dueAt: "2026-12-13T10:00:00Z", updatedAt: "2026-12-13T10:00:01Z", state: "completed" as const, detail: notificationMethod }],
  })) as unknown as typeof ws.schedules;
  const rows = workspaceNotices(ws).filter(notice => notice.view === "scheduled");
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.find(notice => notice.target === "method-in_app")?.channels, []);
  assert.deepEqual(rows.find(notice => notice.target === "method-push")?.channels, ["push"]);
  assert.deepEqual(rows.find(notice => notice.target === "method-email")?.channels, ["email"]);
  assert.deepEqual(rows.find(notice => notice.target === "method-both")?.channels, ["push", "email"]);
});
