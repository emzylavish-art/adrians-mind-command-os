import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPTS_DIR = resolve(import.meta.dirname);
const SHELL_SCRIPTS = [
  "dev-preview.sh",
  "preview-serve.sh",
  "preview-supervise.sh",
  "make_probe_clip.sh",
];

function runBash(scriptName, args = [], env = {}) {
  return spawnSync("bash", [join(SCRIPTS_DIR, scriptName), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 15_000,
  });
}

test("all 4 shell scripts pass bash -n syntax check", () => {
  for (const name of SHELL_SCRIPTS) {
    const res = spawnSync("bash", ["-n", join(SCRIPTS_DIR, name)], { encoding: "utf8" });
    assert.equal(res.status, 0, `bash -n failed for ${name}: ${res.stderr}`);
  }
});

test("dev-preview.sh rejects invalid port, invalid mode, unknown args, missing/blank secrets, and management key collision", () => {
  const dir = mkdtempSync(join(tmpdir(), "vs-dev-preview-"));
  try {
    const infFile = join(dir, "inf.env");
    const voiceFile = join(dir, "voice.env");
    writeFileSync(infFile, "XAI_API_KEY=dummy-chat-key-12345\n");
    writeFileSync(voiceFile, "XAI_VOICE_API_KEY=dummy-voice-key-67890\n");
    const baseEnv = {
      XAI_INFERENCE_ENV_FILE: infFile,
      XAI_VOICE_ENV_FILE: voiceFile,
      XAI_MANAGEMENT_KEY: "",
      XAI_MANAGEMENT_API_KEY: "",
    };

    // Invalid port & mode & unknown flag -> exit 2
    assert.equal(runBash("dev-preview.sh", ["--port=abc", "--dry-run"], baseEnv).status, 2);
    assert.equal(runBash("dev-preview.sh", ["--port=70000", "--dry-run"], baseEnv).status, 2);
    assert.equal(runBash("dev-preview.sh", ["--dry-run"], { ...baseEnv, VOICE_PREVIEW_MODE: "bogus" }).status, 2);
    assert.equal(runBash("dev-preview.sh", ["--bogus"], baseEnv).status, 2);

    // Missing env file -> exit 1 without leaking path
    const missing = runBash("dev-preview.sh", ["--dry-run"], { ...baseEnv, XAI_VOICE_ENV_FILE: join(dir, "nope.env") });
    assert.equal(missing.status, 1);
    assert.ok(!missing.stderr.includes("nope.env"), "path should be redacted");

    // Whitespace-only voice key -> exit 1 (even if inherited env had a stale value)
    const blankVoice = join(dir, "blank.env");
    writeFileSync(blankVoice, 'XAI_VOICE_API_KEY="   "\n');
    const blankRes = runBash("dev-preview.sh", ["--dry-run"], {
      ...baseEnv,
      XAI_VOICE_ENV_FILE: blankVoice,
      XAI_VOICE_API_KEY: "stale-inherited-key",
    });
    assert.equal(blankRes.status, 1);

    // Management key collision on XAI_MANAGEMENT_API_KEY (for both chat & voice keys) -> exit 1
    assert.equal(
      runBash("dev-preview.sh", ["--dry-run"], { ...baseEnv, XAI_MANAGEMENT_API_KEY: "dummy-chat-key-12345" }).status,
      1
    );
    assert.equal(
      runBash("dev-preview.sh", ["--dry-run"], { ...baseEnv, XAI_MANAGEMENT_API_KEY: "dummy-voice-key-67890" }).status,
      1
    );

    // Valid dry-run succeeds, deduplicates NODE_OPTIONS heap cap, and never prints secret values
    const ok = runBash("dev-preview.sh", ["--preview", "--port=8099", "--dry-run"], {
      ...baseEnv,
      NODE_OPTIONS: "--max-old-space-size=2048 --trace-warnings",
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /mode=preview chat_key_len=20 voice_key_len=21 port=8099/);
    assert.match(ok.stdout, /NODE_OPTIONS=--trace-warnings --max-old-space-size=256/);
    assert.ok(!ok.stdout.includes("dummy-chat-key-12345"));
    assert.ok(!ok.stdout.includes("dummy-voice-key-67890"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preview-serve.sh validates port, forwards --port, and keeps 256 MB preview heap cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "vs-preview-serve-"));
  try {
    const infFile = join(dir, "inf.env");
    const voiceFile = join(dir, "voice.env");
    writeFileSync(infFile, "XAI_API_KEY=dummy-chat-key-12345\n");
    writeFileSync(voiceFile, "XAI_VOICE_API_KEY=dummy-voice-key-67890\n");
    const baseEnv = {
      XAI_INFERENCE_ENV_FILE: infFile,
      XAI_VOICE_ENV_FILE: voiceFile,
      XAI_MANAGEMENT_KEY: "",
      XAI_MANAGEMENT_API_KEY: "",
    };

    assert.equal(runBash("preview-serve.sh", ["--port=0", "--skip-build", "--dry-run"], baseEnv).status, 2);
    assert.equal(runBash("preview-serve.sh", ["--unknown"], baseEnv).status, 2);

    const ok = runBash("preview-serve.sh", ["--port=8097", "--skip-build", "--dry-run"], baseEnv);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /starting vite preview on :8097/);
    assert.match(ok.stdout, /port=8097/);
    assert.match(ok.stdout, /--max-old-space-size=256/);
    assert.ok(!ok.stdout.includes("--max-old-space-size=2048"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preview-supervise.sh validates port, stops on exit code 2, and bounds restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "vs-supervise-"));
  try {
    const logFile = join(dir, "sup.log");
    assert.equal(
      runBash("preview-supervise.sh", [], { VOICE_PREVIEW_PORT: "notaport", VOICE_PREVIEW_LOG: logFile }).status,
      2
    );

    // Child exiting with code 2 stops supervisor immediately without looping
    const stubExit2 = join(dir, "exit2.sh");
    writeFileSync(stubExit2, "#!/usr/bin/env bash\nexit 2\n");
    chmodSync(stubExit2, 0o755);
    const r2 = runBash("preview-supervise.sh", [], {
      VOICE_PREVIEW_PORT: "8098",
      VOICE_PREVIEW_LOG: logFile,
      VOICE_PREVIEW_CMD: stubExit2,
      VOICE_PREVIEW_SKIP_PORT_CHECK: "1",
      VOICE_PREVIEW_BACKOFF_START: "0",
      VOICE_PREVIEW_MAX_RESTARTS: "5",
    });
    assert.equal(r2.status, 2);
    assert.match(readFileSync(logFile, "utf8"), /config\/usage error \(code=2\) — stopping supervisor/);

    // Bounded restarts (MAX_RESTARTS=2) with exit code 137 (OOM)
    const log2 = join(dir, "sup2.log");
    const countFile = join(dir, "count.txt");
    const stubOom = join(dir, "oom.sh");
    writeFileSync(stubOom, `#!/usr/bin/env bash\necho x >> "${countFile}"\nexit 137\n`);
    chmodSync(stubOom, 0o755);
    const rOom = runBash("preview-supervise.sh", [], {
      VOICE_PREVIEW_PORT: "8098",
      VOICE_PREVIEW_LOG: log2,
      VOICE_PREVIEW_CMD: stubOom,
      VOICE_PREVIEW_SKIP_PORT_CHECK: "1",
      VOICE_PREVIEW_BACKOFF_START: "0",
      VOICE_PREVIEW_BACKOFF_MAX: "0",
      VOICE_PREVIEW_MAX_RESTARTS: "2",
    });
    assert.equal(rOom.status, 137);
    const runs = readFileSync(countFile, "utf8").trim().split("\n").length;
    assert.equal(runs, 2);
    assert.match(readFileSync(log2, "utf8"), /likely signal\/OOM \(exit 137\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("make_probe_clip.sh validates args, converts audio to 24kHz PCM16 mono atomically, and leaves no temp files", () => {
  const dir = mkdtempSync(join(tmpdir(), "vs-probe-clip-"));
  try {
    const outPcm = join(dir, "out.pcm");
    assert.equal(runBash("make_probe_clip.sh", [join(dir, "missing.wav"), "1.0"], { PROBE_CLIP_OUT: outPcm }).status, 1);
    assert.equal(runBash("make_probe_clip.sh", [join(dir, "missing.wav"), "0"], { PROBE_CLIP_OUT: outPcm }).status, 2);
    assert.equal(runBash("make_probe_clip.sh", [join(dir, "missing.wav"), "-2"], { PROBE_CLIP_OUT: outPcm }).status, 2);
    assert.equal(runBash("make_probe_clip.sh", [join(dir, "missing.wav"), "abc"], { PROBE_CLIP_OUT: outPcm }).status, 2);

    // Generate a 0.5s 16kHz sine WAV via ffmpeg and convert 0.25s to 24kHz PCM16 mono (12,000 bytes)
    const srcWav = join(dir, "in.wav");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=0.5",
      srcWav,
    ]);
    const res = runBash("make_probe_clip.sh", [srcWav, "0.25"], { PROBE_CLIP_OUT: outPcm });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(existsSync(outPcm));
    assert.match(res.stdout, /12000 bytes/);
    assert.equal(readFileSync(outPcm).length, 12000);
    // No leftover .probe_clip_tmp.* files
    const leftovers = readdirSync(dir).filter((f) => f.startsWith(".probe_clip_tmp."));
    assert.deepEqual(leftovers, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
