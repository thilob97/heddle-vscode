// Zugriff auf die heddle-CLI: spawn ohne Shell, Zeitlimit, Log und JSON.
// Kein `vscode`-Import.

import { spawn } from "node:child_process";

export interface Logger {
  appendLine(line: string): void;
}

export interface RunOptions {
  timeoutMs?: number;
  allowExitCodes?: number[];
  signal?: AbortSignal;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class HeddleError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "HeddleError";
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 5_000;
const TEXT_LIMIT = 80;

/** Zeitlimits der Aktionen in Millisekunden: Lesen, Schreiben, `dispatch`,
 *  `accept` und `verify` (die CLI wartet bis `verify_wait` 1800 s). */
export const TIMEOUTS = Object.freeze({
  read: 60_000,
  write: 120_000,
  dispatch: 300_000,
  accept: 300_000,
  verify: 1_860_000,
});

/** Kommandozeile fürs Log; Freitexte nach `--` werden gekürzt. */
function displayArgs(args: string[]): string {
  const shown: string[] = [];
  let afterSeparator = false;
  for (const arg of args) {
    if (afterSeparator && arg.length > TEXT_LIMIT) {
      shown.push(`${arg.slice(0, TEXT_LIMIT - 1)}…`);
    } else {
      shown.push(arg);
    }
    if (arg === "--") afterSeparator = true;
  }
  return shown.join(" ");
}

export class Heddle {
  readonly log: Logger;

  constructor(private binary: string, log: Logger) {
    this.log = log;
  }

  run(args: string[], opts: RunOptions = {}): Promise<RunResult> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const allowExitCodes = opts.allowExitCodes ?? [0];
    const display = displayArgs(args);
    this.log.appendLine(`$ heddle ${display}`);

    return new Promise<RunResult>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        cwd: process.cwd(),
        env: process.env,
        shell: false,
        windowsHide: true,
      });

      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let spawnError: Error | null = null;
      let timeout: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;

      const cleanup = (): void => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        opts.signal?.removeEventListener("abort", onAbort);
      };

      const fail = (message: string, code: number): void => {
        if (settled) return;
        settled = true;
        cleanup();
        const trimmed = stderr.trim();
        if (trimmed) this.log.appendLine(trimmed);
        this.log.appendLine(`exit ${code}`);
        reject(new HeddleError(message, code, stdout, stderr));
      };

      const stop = (): void => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
      };

      const onAbort = (): void => {
        aborted = true;
        stop();
      };

      timeout = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        spawnError = error;
      });
      child.on("close", (code) => {
        if (settled) return;
        const exitCode = code ?? -1;
        if (spawnError) {
          fail(`heddle ${display}: ${spawnError.message}`, -1);
          return;
        }
        if (timedOut) {
          fail(`heddle ${display}: Zeitlimit nach ${Math.round(timeoutMs / 1000)} s`, exitCode);
          return;
        }
        if (aborted) {
          fail(`heddle ${display}: abgebrochen`, exitCode);
          return;
        }
        if (!allowExitCodes.includes(exitCode)) {
          fail(stderr.trim() || stdout.trim() || `heddle endete mit Code ${exitCode}`, exitCode);
          return;
        }
        settled = true;
        cleanup();
        resolve({ code: exitCode, stdout, stderr });
      });

      if (opts.signal) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async json<T>(args: string[], opts: RunOptions = {}): Promise<T> {
    const result = await this.run(args, opts);
    try {
      return JSON.parse(result.stdout) as T;
    } catch {
      const head = result.stdout.trim().slice(0, 200);
      throw new HeddleError(
        `heddle lieferte kein JSON: ${head}`,
        result.code,
        result.stdout,
        result.stderr,
      );
    }
  }
}
