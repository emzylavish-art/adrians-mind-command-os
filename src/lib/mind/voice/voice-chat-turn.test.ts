import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildVoiceChatTurn, pcm16MonoDurationMs } from "./voice-chat-turn.ts";

describe("voice chat turn", () => {
  it("builds user + assistant messages for the thread", () => {
    let n = 0;
    const turn = buildVoiceChatTurn({
      userText: "  What time is it? ",
      assistantText: "It is about noon.",
      nowIso: "2026-11-01T15:00:00.000Z",
      idFactory: () => `id-${++n}`,
    });
    assert.ok(turn);
    assert.equal(turn!.user.content, "What time is it?");
    assert.equal(turn!.assistant.content, "It is about noon.");
    assert.equal(turn!.user.role, "user");
    assert.equal(turn!.assistant.role, "assistant");
  });

  it("rejects empty sides", () => {
    assert.equal(buildVoiceChatTurn({ userText: "", assistantText: "x" }), null);
  });

  it("computes PCM16 mono duration from byte count", () => {
    // 0.8s at 24kHz = 19200 samples = 38400 bytes
    assert.equal(pcm16MonoDurationMs(38400, 24000), 800);
    assert.equal(pcm16MonoDurationMs(0, 24000), 0);
  });

  it("rejects nullish, non-string, and control-only turn inputs", () => {
    assert.equal(buildVoiceChatTurn(null as unknown as { userText: string; assistantText: string }), null);
    assert.equal(
      buildVoiceChatTurn({
        userText: 123 as unknown as string,
        assistantText: "hi",
      }),
      null,
    );
    assert.equal(
      buildVoiceChatTurn({
        userText: "\u0000\u202E\u0085",
        assistantText: "hello",
      }),
      null,
    );
  });

  it("strips C0/C1/BiDi controls and normalizes blank model/nowIso", () => {
    let n = 0;
    const turn = buildVoiceChatTurn({
      userText: "hi\u202E there\u0007",
      assistantText: "\u0000ok\u009F",
      model: "   ",
      nowIso: "  ",
      idFactory: () => `t-${++n}`,
    });
    assert.ok(turn);
    assert.equal(turn!.user.content, "hi there");
    assert.equal(turn!.assistant.content, "ok");
    assert.equal(turn!.assistant.model, "voice-direct");
    assert.ok(turn!.user.at.length > 0);

    const ctrlMeta = buildVoiceChatTurn({
      userText: "hello",
      assistantText: "world",
      model: "grok\u0007\u202E-voice",
      nowIso: "2026-12-24T17:55:00Z\u0000\u009F",
      idFactory: () => `t-${++n}`,
    });
    assert.ok(ctrlMeta);
    assert.equal(ctrlMeta!.assistant.model, "grok-voice");
    assert.equal(ctrlMeta!.user.at, "2026-12-24T17:55:00Z");
  });

  it("returns 0 for non-finite or negative PCM16 duration inputs", () => {
    assert.equal(pcm16MonoDurationMs(Number.NaN, 24000), 0);
    assert.equal(pcm16MonoDurationMs(Number.POSITIVE_INFINITY, 24000), 0);
    assert.equal(pcm16MonoDurationMs(38400, Number.NaN), 0);
    assert.equal(pcm16MonoDurationMs(38400, Number.POSITIVE_INFINITY), 0);
    assert.equal(pcm16MonoDurationMs(-100, 24000), 0);
    assert.equal(pcm16MonoDurationMs(38400, -1), 0);
  });

  it("falls back to generated UUIDs when idFactory throws or returns blank/control-only IDs", () => {
    const throwingTurn = buildVoiceChatTurn({
      userText: "hello",
      assistantText: "hi there",
      idFactory: () => {
        throw new Error("id factory boom");
      },
    });
    assert.ok(throwingTurn);
    assert.ok(throwingTurn!.user.id.length > 0);
    assert.ok(throwingTurn!.assistant.id.length > 0);
    assert.notEqual(throwingTurn!.user.id, throwingTurn!.assistant.id);

    const blankIds = ["   ", "\u0000\u202E\u0007"];
    let i = 0;
    const blankTurn = buildVoiceChatTurn({
      userText: "hello",
      assistantText: "hi there",
      idFactory: () => blankIds[i++] ?? "",
    });
    assert.ok(blankTurn);
    assert.ok(blankTurn!.user.id.length > 0);
    assert.ok(blankTurn!.assistant.id.length > 0);
    assert.notEqual(blankTurn!.user.id, blankTurn!.assistant.id);
  });
});
