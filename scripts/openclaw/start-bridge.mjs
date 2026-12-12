#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const stdin = process.stdin;
if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
  process.stderr.write("The secure OpenClaw bridge launcher needs an interactive terminal so the Gateway token can be entered without echo.\n");
  process.exit(2);
}

let token = "";
let finished = false;
process.stdout.write("OpenClaw Gateway token (input hidden): ");
stdin.setRawMode(true);
stdin.resume();

function finish() {
  if (finished) return;
  finished = true;
  stdin.off("data", onData);
  stdin.setRawMode(false);
  stdin.pause();
  process.stdout.write("\n");
  const supplied = token;
  token = "";
  if (!supplied.trim()) {
    process.stderr.write("No Gateway token was entered. The bridge was not started.\n");
    process.exitCode = 2;
    return;
  }
  const bridgePath = fileURLToPath(new URL("../openclaw-local-bridge.mjs", import.meta.url));
  const child = spawn(process.execPath, [bridgePath], {
    stdio: "inherit",
    env: { ...process.env, OPENCLAW_GATEWAY_TOKEN: supplied },
    windowsHide: true,
  });
  child.once("error", (error) => {
    process.stderr.write("Could not start the local OpenClaw bridge: " + error.message + "\n");
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

function onData(chunk) {
  for (const char of Buffer.from(chunk).toString("utf8")) {
    if (char === "\u0003") {
      process.stdout.write("\nCancelled. The bridge was not started.\n");
      token = "";
      finished = true;
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.exitCode = 130;
      return;
    }
    if (char === "\r" || char === "\n") {
      finish();
      return;
    }
    if (char === "\u007f" || char === "\b") {
      token = token.slice(0, -1);
      continue;
    }
    if (char >= " " && char <= "~" && token.length < 4096) token += char;
  }
}
stdin.on("data", onData);
