import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type GitHubTool = {
  id: string;
  repo: string;
  binary: string | null;
  gap: string;
};

export const GITHUB_TOOLS: readonly GitHubTool[] = [
  { id: "backup", repo: "https://github.com/restic/restic", binary: "restic", gap: "A restic snapshot is not a restore of the HP EliteBook." },
  { id: "cad", repo: "https://github.com/openscad/openscad", binary: "openscad", gap: "An STL export is not a manufacturer or a machine." },
  { id: "translation", repo: "https://github.com/LibreTranslate/LibreTranslate", binary: null, gap: "LibreTranslate is not installed. No text was translated." },
  { id: "bank", repo: "", binary: null, gap: "No GitHub repository is this owner's bank, card, or refund provider." },
  { id: "booking", repo: "", binary: null, gap: "No booking provider is connected." },
  { id: "identity-network", repo: "", binary: null, gap: "No external identity network was called." },
  { id: "marketplace", repo: "", binary: null, gap: "No agent marketplace was contacted." },
  { id: "headset", repo: "", binary: null, gap: "No headset answered. None was simulated." },
  { id: "sensor", repo: "", binary: null, gap: "No sensor returned a reading." },
  { id: "second-person", repo: "", binary: null, gap: "A second person was not contacted and was not invented." },
];

function which(name: string): boolean {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return false;
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    try {
      accessSync(path.join(dir, name), constants.X_OK);
      return true;
    } catch { /* try next PATH entry */ }
  }
  return false;
}

export function listGitHubTools(): string {
  return GITHUB_TOOLS.map((tool) => {
    const present = tool.binary ? which(tool.binary) : false;
    const source = tool.repo || "no repository substitutes for this";
    return `${tool.id}: ${present ? "binary present" : "not connected"} (${source}). ${tool.gap}`;
  }).join(" ");
}

function isSymlink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

export function backupWithRestic(root: string): string {
  if (!which("restic")) return "restic is not installed. Nothing was backed up. https://github.com/restic/restic";
  const work = path.join(root, "restic-work");
  const repo = path.join(work, "repo");
  const data = path.join(work, "data");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const note = path.join(data, "note.txt");
  if (isSymlink(work) || isSymlink(data) || isSymlink(note)) return "restic work path is a symbolic link. Nothing was backed up.";
  if (!existsSync(note)) writeFileSync(note, "adrian-backup-check", { encoding: "utf8", mode: 0o600, flag: "wx" });
  const password = process.env.RESTIC_PASSWORD?.trim() || randomBytes(24).toString("base64url");
  const env = { ...process.env, RESTIC_PASSWORD: password };
  try {
    execFileSync("restic", ["init", "--repo", repo], { env, stdio: "pipe" });
    execFileSync("restic", ["backup", data, "--repo", repo], { env, stdio: "pipe" });
    const snaps = execFileSync("restic", ["snapshots", "--repo", repo, "--json"], { env, encoding: "utf8" });
    const count = JSON.parse(snaps).length;
    return `restic created ${count} snapshot in ${repo}. The HP EliteBook was not backed up.`;
  } catch {
    return "restic did not finish. Nothing was claimed as restored.";
  }
}

export function makeCubeWithOpenScad(root: string): string {
  if (!which("openscad")) return "OpenSCAD is not installed. No model was made. https://github.com/openscad/openscad";
  const dir = path.join(root, "openscad-work");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const scad = path.join(dir, "cube.scad");
  const stl = path.join(dir, "cube.stl");
  if (isSymlink(dir) || isSymlink(scad) || isSymlink(stl)) return "OpenSCAD work path is a symbolic link. No model was made.";
  if (!existsSync(scad)) writeFileSync(scad, "cube([10,10,10]);\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
  try {
    execFileSync("openscad", ["-o", stl, scad], { stdio: "pipe", timeout: 60_000 });
  } catch {
    return "OpenSCAD did not export a model. Nothing was sent to a manufacturer.";
  }
  if (!existsSync(stl) || isSymlink(stl) || readFileSync(stl).length < 20) return "OpenSCAD returned no STL. Nothing was invented.";
  return `OpenSCAD wrote ${stl}. No manufacturer was contacted.`;
}

export function runGitHubTool(text: string, root = path.join(os.tmpdir(), "adrian-tools")): string | null {
  const lower = text.trim().toLowerCase();
  if (lower === "list tools") return listGitHubTools();
  if (lower === "backup folder") return backupWithRestic(root);
  if (lower === "make model") return makeCubeWithOpenScad(root);
  const translated = text.trim().match(/^translate\s+(.{1,180})\s+to\s+([A-Za-z]+)$/i);
  if (translated) return translateWithArgos(translated[1].trim(), translated[2].trim());
  if (/^translate\b/i.test(lower)) return "Choose a target language, for example translate hello to Spanish. No text was translated.";
  return null;
}

const LANGUAGE_CODES: Record<string, string> = { spanish: "es", french: "fr", german: "de", portuguese: "pt", english: "en" };

export function translateWithArgos(text: string, language: string): string {
  const code = LANGUAGE_CODES[language.toLowerCase()];
  if (!code) return `No installed language package was selected for ${language}. Nothing was translated.`;
  const customPython = process.env.ARGOS_PYTHON?.trim();
  const python = customPython && existsSync(customPython) ? customPython : "python3";
  const script = "import sys, argostranslate.translate as t\nprint(t.translate(sys.argv[1], 'en', sys.argv[2]))";
  try {
    const output = execFileSync(python, ["-c", script, text, code], { encoding: "utf8", timeout: 30_000 }).trim();
    return output ? `Translated to ${language}: ${output}` : "The translator returned nothing. Nothing was invented.";
  } catch {
    return "Argos Translate is not installed on this computer. No text was translated. https://github.com/LibreTranslate/LibreTranslate";
  }
}

export function detectLocalDevices(): string {
  const found: string[] = [];
  if (process.platform === "linux") {
    try {
      const entries = readdirSync("/dev")
        .filter((entry) => entry.startsWith("video") || entry === "snd")
        .sort()
        .slice(0, 10)
        .map((entry) => `/dev/${entry}`);
      if (entries.length) found.push(entries.join(" "));
    } catch { /* no device node answered */ }
  }
  if (!found.length) return "No headset, room controller, sensor, wearable, or neural device answered. None was simulated.";
  return `Device nodes answered: ${found.join("; ")}. No neural reading was taken. None was simulated.`;
}
