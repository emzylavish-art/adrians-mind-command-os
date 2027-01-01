import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import {
  isLocalHarnessHostAvailable,
  probeInstalledHarnesses,
  SUBSCRIPTION_HARNESSES,
  type HarnessCommandRunner,
} from "@/lib/mind/subscription-harnesses";

const execFileAsync = promisify(execFile);

const safeNodeRunner: HarnessCommandRunner = async (binary, args, env, timeoutMs) => {
  try {
    const { stdout } = await execFileAsync(binary, [...args], {
      env,
      timeout: timeoutMs,
      maxBuffer: 64 * 1024,
      shell: false,
      windowsHide: true,
    });
    return { exitCode: 0, stdout: String(stdout || "") };
  } catch (err) {
    const e = err as { code?: string | number; stdout?: string; stderr?: string };
    if (e?.code === "ENOENT") {
      return { exitCode: 127, stdout: "", notFound: true };
    }
    return {
      exitCode: typeof e?.code === "number" ? e.code : 1,
      stdout: String(e?.stdout || e?.stderr || ""),
    };
  }
};

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function handleProbe(request: Request, isPost: boolean): Promise<Response> {
  if (isPost) {
    const origin = assertSameOrigin(request);
    if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
  }
  let userId: string;
  try {
    userId = await requireUserId(readBearerToken(request));
  } catch (error) {
    const status = sessionErrorStatus(error);
    return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account verification unavailable." }, status);
  }
  if (!await allowSharedMindRequest("harnesses_probe", userId, 20)) {
    return reply({ ok: false, error: "Too many harness checks. Wait a moment." }, 429);
  }
  if (!isLocalHarnessHostAvailable(process.env)) {
    return reply({
      ok: true,
      hostMode: "cloud",
      detail: "Hosted cloud deployments cannot run local CLIs on your PC. Run the Mind OS desktop / Nyx local host to activate Codex, Claude Code, Gemini CLI, or Ollama harnesses.",
      harnesses: SUBSCRIPTION_HARNESSES.map((h) => ({
        id: h.id,
        label: h.label,
        kind: h.kind,
        status: h.kind === "official-api" ? "api_preset" : "missing",
        detail: h.kind === "official-api" ? h.note : "Requires local desktop host (unavailable in serverless cloud).",
        loginHint: h.loginHint,
        apiPresetKind: h.apiPresetKind,
      })),
    });
  }
  const harnesses = await probeInstalledHarnesses(safeNodeRunner, process.env, 4000);
  return reply({
    ok: true,
    hostMode: "local",
    detail: "Checked official local CLI harnesses without reading or copying tokens.",
    harnesses,
  });
}

export const Route = createFileRoute("/api/mind/harnesses")({
  server: {
    handlers: {
      GET: ({ request }) => handleProbe(request, false),
      POST: ({ request }) => handleProbe(request, true),
    },
  },
});
