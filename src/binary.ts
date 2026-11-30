// Findet die heddle-CLI: Einstellung, PATH, dann feste Installationspfade.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? "heddle.exe" : "heddle";

function isExecutable(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** `~` am Anfang durch das Home-Verzeichnis ersetzen. */
function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function fixedCandidates(): string[] {
  const home = os.homedir();
  if (WINDOWS) {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return [path.join(localAppData, "Programs", "heddle", "heddle.exe")];
  }
  return [
    path.join(home, ".local", "bin", "heddle"),
    "/usr/local/bin/heddle",
    "/opt/homebrew/bin/heddle",
    "/usr/bin/heddle",
  ];
}

/** Liefert den ausführbaren Pfad oder `null`. */
export function resolveBinary(setting: string): string | null {
  const configured = String(setting ?? "").trim();
  if (configured) {
    const candidate = expandHome(configured);
    return isExecutable(candidate) ? candidate : null;
  }

  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!entry) continue;
    const candidate = path.join(entry, EXE);
    if (isExecutable(candidate)) return candidate;
  }

  for (const candidate of fixedCandidates()) {
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}
