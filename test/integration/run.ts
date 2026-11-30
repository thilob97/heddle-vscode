// Startet die Integrationstests: seedet ein Wegwerf-HEDDLE_HOME über die CLI,
// baut die Erweiterung und den Testbundle und lässt @vscode/test-electron ein
// echtes VS Code herunterladen und starten.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { runTests } from "@vscode/test-electron";
import { build } from "esbuild";

import { heddleJson, heddleOk, runHeddle } from "./heddle";

const EXE = process.platform === "win32" ? "heddle.exe" : "heddle";
const repoRoot = process.cwd();
const vscodeVersion = process.env.HEDDLE_VSCODE_VERSION ?? "1.96.4";

function findBinary(): string {
  const configured = String(process.env.HEDDLE_TEST_BINARY ?? "").trim();
  const candidates = [
    configured,
    path.join(repoRoot, "..", "heddle", "bin", EXE),
    path.join(repoRoot, "..", "heddle", EXE),
    path.join(os.tmpdir(), EXE === "heddle.exe" ? "heddle-dev.exe" : "heddle-dev"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return path.resolve(candidate);
      }
    } catch {
      // Kandidat fehlt oder ist nicht ausführbar.
    }
  }
  throw new Error(
    "heddle-Binary nicht gefunden. HEDDLE_TEST_BINARY setzen oder " +
      "`go build -o ../heddle/bin/heddle ./cmd/heddle` im heddle-Repo ausführen.",
  );
}

function git(args: string[], cwd: string): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr || result.stdout}`);
  }
}

async function insertRoster(home: string, roster: unknown): Promise<void> {
  const script = [
    'const { DatabaseSync } = require("node:sqlite");',
    "const db = new DatabaseSync(process.argv[1]);",
    'db.prepare("INSERT OR REPLACE INTO config(key,value,updated_at) VALUES(?,?,?)")',
    '  .run("roster", process.argv[2], Date.now());',
    "db.close();",
  ].join("\n");
  const result = await runHeddle(
    process.execPath,
    ["--experimental-sqlite", "-e", script, path.join(home, "heddle.db"), JSON.stringify(roster)],
    { timeoutMs: 30_000 },
  );
  if (result.code !== 0) {
    throw new Error(`Roster-Seed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
}

interface Fixture {
  root: string;
  home: string;
  config: string;
  workspace: string;
  repo: string;
  env: NodeJS.ProcessEnv;
  ticketIds: string[];
}

async function seed(binary: string): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heddle-vscode-it-"));
  const home = path.join(root, "home");
  const config = path.join(root, "config.toml");
  const workspace = path.join(root, "workspace");
  const repoDir = path.join(root, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(workspace, ".vscode"), { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  const repo = fs.realpathSync(repoDir);

  git(["init", "-q"], repo);
  git(["config", "user.email", "test@example.com"], repo);
  git(["config", "user.name", "test"], repo);
  fs.writeFileSync(path.join(repo, "README.md"), "# Fixture\n", "utf8");
  git(["add", "."], repo);
  git(["commit", "-q", "-m", "init"], repo);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HEDDLE_HOME: home,
    HEDDLE_CONFIG: config,
    HEDDLE_TEST_GUARD: "1",
  };
  const run = { env, cwd: repo };
  const actor = "mensch";

  // Erster Leseaufruf legt Schema und Datenbank an.
  await heddleJson<unknown>(binary, ["list", "--json"], run);

  // Die CLI kennt (noch) kein `roster init`; der Plan seedet die eine Zeile
  // ebenfalls direkt. Alles Weitere läuft über heddle.
  await insertRoster(home, {
    max_sessions: 4,
    max_sessions_total: 4,
    reviewer: "ada",
    orchestrator: { argv: ["true"], prompt: "prompts/orchestrator.md" },
    agents: [
      { name: "zap", role: "umsetzer", color: "c1", prompt: "prompts/zap.md", argv: ["true"] },
      { name: "ada", role: "pruefer", color: "c2", prompt: "prompts/ada.md", argv: ["true"] },
    ],
    blueprints: [
      { name: "zap", role: "umsetzer", color: "c1", prompt: "prompts/zap.md", argv: ["true"] },
      { name: "ada", role: "pruefer", color: "c2", prompt: "prompts/ada.md", argv: ["true"] },
    ],
    teams: [
      {
        name: "herdr-app",
        repos: [repo],
        members: [{ blueprint: "zap" }, { blueprint: "ada" }],
        reviewer: "ada",
        max_sessions: 4,
      },
    ],
  });

  const tickets: string[] = [];
  for (const [title, from] of [
    ["Review-Test", "mensch"],
    ["Frage-Test", "mensch"],
    ["Entwurf-Test", "mensch"],
  ] as const) {
    const stdout = await heddleOk(
      binary,
      ["new", title, `--repo=${repo}`, "--no-wake", `--from=${from}`],
      run,
    );
    tickets.push(stdout.trim().split(/\s+/)[0] ?? "");
  }
  if (tickets.some((id) => !id)) throw new Error(`Ticket-IDs fehlen: ${tickets.join(",")}`);

  await heddleOk(binary, ["status", tickets[1], "doing", `--from=${actor}`], run);
  await heddleOk(binary, ["comment", tickets[1], "Bitte prüfen @mensch", "--from=zap"], run);
  await heddleOk(binary, ["status", tickets[0], "review", "--from=zap"], run);
  await heddleOk(
    binary,
    [
      "decide",
      "propose",
      tickets[0],
      "Wir nehmen den einfachen Weg",
      "--reason=klein",
      "--from=ada",
    ],
    run,
  );

  const list = await heddleJson<{ id: string; status: string }[]>(binary, ["list", "--json"], run);
  if (list.length !== 3) throw new Error(`Seed lieferte ${list.length} Tickets statt 3`);
  const inbox = await heddleJson<{ kind: string }[]>(binary, ["inbox", "--json"], run);
  for (const kind of ["review", "question", "decision"]) {
    if (!inbox.some((entry) => entry.kind === kind)) {
      throw new Error(`Seed ohne Inbox-Eintrag ${kind}: ${JSON.stringify(inbox)}`);
    }
  }

  fs.writeFileSync(
    path.join(workspace, ".vscode", "settings.json"),
    JSON.stringify(
      {
        "heddle.binary": binary,
        "heddle.actor": actor,
        "heddle.pollInterval": 1000,
        "heddle.doneLimit": 20,
      },
      null,
      2,
    ),
    "utf8",
  );

  return { root, home, config, workspace, repo, env, ticketIds: tickets };
}

async function main(): Promise<void> {
  const binary = findBinary();
  console.log(`heddle: ${binary}`);
  const fixture = await seed(binary);
  console.log(`HEDDLE_HOME: ${fixture.home}`);
  console.log(`Fixture: ${fixture.ticketIds.join(", ")}`);

  const suiteDir = path.join(repoRoot, ".vscode-test");
  fs.mkdirSync(suiteDir, { recursive: true });
  const suitePath = path.join(suiteDir, "suite.cjs");
  await build({
    entryPoints: [path.join(repoRoot, "test", "integration", "suite.ts")],
    outfile: suitePath,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
    sourcemap: "inline",
    logLevel: "warning",
  });

  try {
    await runTests({
      version: vscodeVersion,
      extensionDevelopmentPath: repoRoot,
      extensionTestsPath: suitePath,
      launchArgs: [fixture.workspace, "--disable-extensions"],
      extensionTestsEnv: {
        HEDDLE_HOME: fixture.home,
        HEDDLE_CONFIG: fixture.config,
        HEDDLE_TEST_GUARD: "1",
        HEDDLE_TEST_BINARY: binary,
        HEDDLE_TEST_REPO: fixture.repo,
      },
    });
  } finally {
    if (process.env.HEDDLE_TEST_KEEP) {
      console.log(`Fixture bleibt liegen: ${fixture.root}`);
    } else {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
