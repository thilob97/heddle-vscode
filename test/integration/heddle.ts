// Startet die heddle-CLI für das Seed-Skript und die Erweiterungstests.
// Kein `vscode`-Import: das Skript läuft einmal außerhalb und einmal im
// Extension Host.

import { spawn } from "node:child_process";

export interface HeddleRun {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export function runHeddle(
  binary: string,
  args: string[],
  options: RunOptions = {},
): Promise<HeddleRun> {
  const { promise, resolve, reject } = Promise.withResolvers<HeddleRun>();
  const child = spawn(binary, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: false,
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error(`heddle ${args.join(" ")}: Zeitlimit`));
  }, options.timeoutMs ?? 60_000);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  child.on("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    resolve({ code: code ?? -1, stdout, stderr });
  });
  return promise;
}

/** Führt heddle aus und verlangt Exit 0; der Fehlertext nennt stderr. */
export async function heddleOk(
  binary: string,
  args: string[],
  options: RunOptions = {},
): Promise<string> {
  const result = await runHeddle(binary, args, options);
  if (result.code !== 0) {
    throw new Error(
      `heddle ${args.join(" ")} endete mit ${result.code}: ` +
        (result.stderr.trim() || result.stdout.trim() || "(keine Ausgabe)"),
    );
  }
  return result.stdout;
}

export async function heddleJson<T>(
  binary: string,
  args: string[],
  options: RunOptions = {},
): Promise<T> {
  const stdout = await heddleOk(binary, args, options);
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error(`heddle ${args.join(" ")} lieferte kein JSON: ${stdout.slice(0, 300)}`);
  }
}
