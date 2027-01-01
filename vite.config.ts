import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */
function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(
            req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080",
          );
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

/**
 * Client-only vendor chunk splitting (BUG-302). Scoped strictly to
 * `environment.name === "client"` so SSR/Nitro externalized modules are untouched.
 */
function clientVendorChunksPlugin(): Plugin {
  return {
    name: "amcos:client-vendor-chunks",
    apply: "build",
    configEnvironment(name) {
      if (name !== "client") return;
      return {
        build: {
          rollupOptions: {
            output: {
              manualChunks(id: string) {
                if (id.includes("node_modules")) {
                  if (/[/\\]node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(id)) return "vendor-react";
                  if (id.includes("/@tanstack/")) return "vendor-tanstack";
                  if (id.includes("/@radix-ui/")) return "vendor-radix";
                  if (/[/\\]node_modules[/\\](motion|framer-motion)[/\\]/.test(id)) return "vendor-motion";
                  if (id.includes("/@codemirror/") || id.includes("/@lezer/")) return "vendor-codemirror";
                  if (/[/\\]node_modules[/\\](recharts|d3-[^/\\]+|victory-[^/\\]+)[/\\]/.test(id)) return "vendor-charts";
                  if (/[/\\]node_modules[/\\](lucide-react|simple-icons)[/\\]/.test(id)) return "vendor-icons";
                  if (/[/\\]node_modules[/\\](three|3d-force-graph)[/\\]/.test(id)) return "vendor-three";
                  if (
                    /[/\\]node_modules[/\\](better-auth|@better-auth|@supabase|jose|@noble)[/\\]/.test(id)
                  ) {
                    return "vendor-auth";
                  }
                  return;
                }
                // App-domain chunk splitting (BUG-302) keeps command-app.tsx ceilings untouched
                // while breaking the monolith into cacheable subsystem chunks.
                const norm = id.replace(/\\/g, "/");
                if (
                  norm.includes("/src/components/mind/voice-cloning-studio/") ||
                  norm.includes("/src/components/mind/live-voice-bar/") ||
                  norm.includes("/src/components/mind/voice-ui/") ||
                  norm.includes("/src/components/mind/speak-stage.tsx") ||
                  norm.includes("/src/components/mind/surfaces/speak-panel.tsx") ||
                  norm.includes("/src/lib/mind/voice/")
                ) {
                  return "mind-voice";
                }
                if (
                  norm.includes("/src/components/mind/eve-workbench.tsx") ||
                  norm.includes("/src/components/mind/eve-turn.tsx") ||
                  norm.includes("/src/components/mind/eve-control.tsx") ||
                  norm.includes("/src/components/mind/nuance-call.tsx") ||
                  norm.includes("/src/components/mind/intelligence-artifacts.tsx")
                ) {
                  return "mind-intelligence";
                }
                if (
                  norm.includes("/src/components/mind/fleet-panels.tsx") ||
                  norm.includes("/src/components/mind/shared-fleet.tsx") ||
                  norm.includes("/src/components/mind/service-board.tsx")
                ) {
                  return "mind-fleet";
                }
                if (
                  norm.includes("/src/components/mind/ai-provider-connections.tsx") ||
                  norm.includes("/src/components/mind/subscription-harness-panel.tsx") ||
                  norm.includes("/src/components/mind/colab-runtime-panel.tsx") ||
                  norm.includes("/src/components/mind/provider-brain-native-vault-settings.tsx") ||
                  norm.includes("/src/components/mind/environment-model-catalog.tsx")
                ) {
                  return "mind-providers";
                }
                if (
                  norm.includes("/src/components/mind/local-skills-tools.tsx") ||
                  norm.includes("/src/components/mind/skill-forge-panel.tsx")
                ) {
                  return "mind-skills";
                }
                if (norm.includes("/src/components/mind/dashboard-3d/")) {
                  return "mind-dashboard-3d";
                }
              },
            },
          },
        },
      };
    },
  };
}

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
    allowedHosts: true,
    watch: {
      ignored: ["**/upstream/**", "**/.git/**"],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    tsconfigPaths: true,
    alias: {
      talkinghead: fileURLToPath(new URL("./vendor/talkinghead/modules/talkinghead.mjs", import.meta.url)),
    },
  },
  optimizeDeps: {
    include: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@radix-ui/react-dialog", "motion/react"],
    exclude: ["@nuancelabs/js-sdk"],
  },
  plugins: [
    pgliteBootstrapPlugin(),
    // Before tanstackStart so /auth/popup never falls through to the SPA.
    authPopupPlugin(),
    // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
    appEnvPlugin(),
    // PWA head + ?install=1 tutorial page; runs before Start/Nitro.
    grokPwaPlugin(),
    clientVendorChunksPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: process.env.ADRIAN_DESKTOP === "1" ? "node-server" : "vercel",
            // Auto-registers server/middleware/* (the PWA install page +
            // manifest + head-tag middleware). Nitro v3 defaults serverDir to
            // false, so removing this silently unwires /?install=1 on deploys.
            serverDir: "./server",
          }),
        ]
      : []),
    viteReact(),
  ],
}));
