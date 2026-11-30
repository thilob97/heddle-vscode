// Seedet ein Wegwerf-HEDDLE_HOME mit einer kleinen, realistischen Demo:
// Team „aurora“, sieben Tickets über alle Spalten, Kommentare mit Erwähnungen,
// ein Prüf-Ticket mit Branch, Diff, Checks und Urteil sowie ein Posteingang mit
// Prüfung, Frage und Entscheidung.
//
// Das Demo-Repo liegt fest unter /tmp/heddle-demo/aurora-web, damit die Pfade
// in den Screenshots stabil und offensichtlich synthetisch sind. Geschrieben
// wird ausschließlich dorthin und in ein temporäres Home; das echte
// ~/.local/share/heddle bleibt unberührt.

import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const EXE = process.platform === "win32" ? "heddle.exe" : "heddle";

export interface DemoFixture {
  root: string;
  home: string;
  config: string;
  workspace: string;
  repo: string;
  env: NodeJS.ProcessEnv;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  binary: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  const { promise, resolve, reject } = Promise.withResolvers<RunResult>();
  const child = spawn(binary, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: false,
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  child.on("error", reject);
  child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  return promise;
}

/** Sucht die heddle-CLI wie der Integrationstest, mit ~/.local/bin als Notnagel. */
export function findHeddleBinary(): string {
  const repoRoot = process.cwd();
  const candidates = [
    String(process.env.HEDDLE_TEST_BINARY ?? "").trim(),
    path.join(repoRoot, "..", "heddle", "bin", EXE),
    path.join(repoRoot, "..", "heddle", EXE),
    path.join(os.homedir(), ".local", "bin", EXE),
    path.join(os.tmpdir(), EXE === "heddle.exe" ? "heddle-dev.exe" : "heddle-dev"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return path.resolve(candidate);
    } catch {
      // Kandidat fehlt oder ist nicht ausführbar.
    }
  }
  throw new Error(
    "heddle-Binary nicht gefunden. HEDDLE_TEST_BINARY setzen oder " +
      "`go build -o ../heddle/bin/heddle ./cmd/heddle` im heddle-Repo ausführen.",
  );
}

function git(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr || result.stdout}`);
  }
}

function commit(repo: string, message: string, minutesAgo: number): void {
  const date = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", message], repo, {
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

function writeFile(repo: string, file: string, content: string): void {
  const target = path.join(repo, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}

function editFile(repo: string, file: string, transform: (text: string) => string): void {
  const target = path.join(repo, file);
  fs.writeFileSync(target, transform(fs.readFileSync(target, "utf8")), "utf8");
}

async function heddleOk(
  binary: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<string> {
  const result = await run(binary, args, options);
  if (result.code !== 0) {
    throw new Error(
      `heddle ${args.join(" ")} endete mit ${result.code}: ` +
        (result.stderr.trim() || result.stdout.trim() || "(keine Ausgabe)"),
    );
  }
  return result.stdout;
}

async function heddleJson<T>(
  binary: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<T> {
  const stdout = await heddleOk(binary, args, options);
  return JSON.parse(stdout) as T;
}

async function nodeSqlite(script: string, args: string[]): Promise<void> {
  const result = await run(process.execPath, ["--experimental-sqlite", "-e", script, ...args]);
  if (result.code !== 0) {
    throw new Error(`Seed-SQLite: ${result.stderr.trim() || result.stdout.trim()}`);
  }
}

function demoRepoPath(): string {
  if (process.platform === "win32") {
    return path.join(os.tmpdir(), "heddle-demo", "aurora-web");
  }
  return "/tmp/heddle-demo/aurora-web";
}

/** Legt Repo, Home und Workspace an und gibt die Pfade für den VS-Code-Lauf zurück. */
export async function seedDemo(binary: string): Promise<DemoFixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heddle-screenshots-"));
  const home = path.join(root, "home");
  const config = path.join(root, "config.toml");
  const repo = demoRepoPath();
  const workspace = repo;
  fs.mkdirSync(home, { recursive: true });
  fs.rmSync(repo, { recursive: true, force: true });
  fs.mkdirSync(path.join(workspace, ".vscode"), { recursive: true });

  git(["init", "-q"], repo);
  git(["config", "user.name", "Lena Berger"], repo);
  git(["config", "user.email", "lena@aurora.example"], repo);
  git(["config", "commit.gpgsign", "false"], repo);

  writeFile(repo, "README.md", "# Aurora Web\n\nDashboard und Berichte für das Aurora-Team.\n");
  writeFile(
    repo,
    "src/dashboard.ts",
    `import { fetchOverview } from "./api";

export interface Overview {
  active: number;
  waiting: number;
  failed: number;
}

export async function loadOverview(): Promise<Overview> {
  const response = await fetchOverview();
  return {
    active: response.active,
    waiting: response.waiting,
    failed: response.failed,
  };
}
`,
  );
  writeFile(
    repo,
    "src/components/Dashboard.tsx",
    `import { useEffect, useState } from "react";
import { loadOverview, type Overview } from "../dashboard";

export function Dashboard() {
  const [overview, setOverview] = useState<Overview | null>(null);

  useEffect(() => {
    void loadOverview().then(setOverview);
  }, []);

  return (
    <main className="dashboard">
      <h1>Übersicht</h1>
      <p>{overview ? \`\${overview.active} aktiv\` : "Noch keine Daten"}</p>
    </main>
  );
}
`,
  );
  writeFile(
    repo,
    "src/styles/dashboard.css",
    `.dashboard {
  display: grid;
  gap: 16px;
  padding: 24px;
}

.dashboard h1 {
  font-size: 24px;
}
`,
  );
  writeFile(
    repo,
    "src/export.ts",
    `export function toCsv(rows: Record<string, unknown>[]): string {
  const columns = Object.keys(rows[0] ?? {});
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((column) => String(row[column] ?? "")).join(","));
  return lines.join("\\n");
}
`,
  );
  commit(repo, "Grundgerüst für Dashboard und Export", 3 * 24 * 60);

  git(["checkout", "-q", "-b", "t-1-ladezustand"], repo);
  editFile(repo, "src/dashboard.ts", (text) =>
    text.replace(
      "export async function loadOverview(): Promise<Overview> {\n  const response = await fetchOverview();",
      "export async function loadOverview(): Promise<Overview> {\n  await new Promise((resolve) => setTimeout(resolve, 120));\n  const response = await fetchOverview();",
    ),
  );
  editFile(repo, "src/components/Dashboard.tsx", (text) =>
    text.replace(
      `  return (
    <main className="dashboard">
      <h1>Übersicht</h1>
      <p>{overview ? \`\${overview.active} aktiv\` : "Noch keine Daten"}</p>
    </main>
  );`,
      `  if (!overview) {
    return (
      <main className="dashboard" aria-busy="true">
        <h1>Übersicht</h1>
        <div className="skeleton" />
        <div className="skeleton skeleton-wide" />
      </main>
    );
  }

  return (
    <main className="dashboard">
      <h1>Übersicht</h1>
      <p>{overview.active} aktiv · {overview.waiting} wartend</p>
    </main>
  );`,
    ),
  );
  editFile(
    repo,
    "src/styles/dashboard.css",
    (text) =>
      text +
      `
.skeleton {
  height: 18px;
  width: 140px;
  border-radius: 6px;
  background: linear-gradient(90deg, #eceff3, #f7f8fa, #eceff3);
}

.skeleton-wide {
  width: 220px;
}
`,
  );
  commit(repo, "Dashboard: ruhiger Ladezustand statt leerer Fläche", 95);

  writeFile(
    repo,
    "src/components/Dashboard.test.tsx",
    `import { render, screen } from "@testing-library/react";
import { Dashboard } from "./Dashboard";

it("zeigt beim Laden ein Skeleton", () => {
  render(<Dashboard />);
  expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "true");
});
`,
  );
  editFile(repo, "src/components/Dashboard.tsx", (text) =>
    text
      .replace(
        'import { loadOverview, type Overview } from "../dashboard";',
        'import { loadOverview, type Overview } from "../dashboard";\nimport { ErrorBanner } from "./ErrorBanner";',
      )
      .replace(
        "  const [overview, setOverview] = useState<Overview | null>(null);\n\n  useEffect(() => {\n    void loadOverview().then(setOverview);\n  }, []);",
        "  const [overview, setOverview] = useState<Overview | null>(null);\n  const [failed, setFailed] = useState(false);\n\n  useEffect(() => {\n    loadOverview().then(setOverview).catch(() => setFailed(true));\n  }, []);",
      )
      .replace(
        '  return (\n    <main className="dashboard">',
        '  return (\n    <main className="dashboard">\n      {failed && <ErrorBanner text="Die Übersicht ist gerade nicht erreichbar." />}',
      ),
  );
  writeFile(
    repo,
    "src/components/ErrorBanner.tsx",
    `export function ErrorBanner({ text }: { text: string }) {
  return <p className="error-banner">{text}</p>;
}
`,
  );
  commit(repo, "Dashboard: Fehlerzustand mit Hinweis", 30);

  const head = spawnSync("git", ["rev-parse", "t-1-ladezustand"], { cwd: repo, encoding: "utf8" })
    .stdout.trim();
  const headMain = spawnSync("git", ["rev-parse", "main"], { cwd: repo, encoding: "utf8" })
    .stdout.trim();
  git(["checkout", "-q", "main"], repo);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HEDDLE_HOME: home,
    HEDDLE_CONFIG: config,
    HEDDLE_TEST_GUARD: "1",
  };
  const options = { cwd: repo, env };

  await heddleJson<unknown>(binary, ["list", "--json"], options);

  const rosterScript = [
    'const { DatabaseSync } = require("node:sqlite");',
    "const db = new DatabaseSync(process.argv[1]);",
    'db.prepare("INSERT OR REPLACE INTO config(key,value,updated_at) VALUES(?,?,?)")',
    '  .run("roster", process.argv[2], Date.now());',
    "db.close();",
  ].join("\n");
  const roster = {
    max_sessions: 4,
    reviewer: "mira",
    orchestrator: { argv: [], prompt: "prompts/orchestrator.md" },
    agents: [
      { name: "lena", role: "umsetzerin", color: "c1", prompt: "prompts/lena.md", argv: [] },
      { name: "mira", role: "prueferin", color: "c2", prompt: "prompts/mira.md", argv: [] },
      { name: "jonas", role: "umsetzer", color: "c3", prompt: "prompts/jonas.md", argv: [] },
    ],
    blueprints: [
      { name: "lena", role: "umsetzerin", color: "c1", prompt: "prompts/lena.md", argv: [] },
      { name: "mira", role: "prueferin", color: "c2", prompt: "prompts/mira.md", argv: [] },
      { name: "jonas", role: "umsetzer", color: "c3", prompt: "prompts/jonas.md", argv: [] },
    ],
    teams: [
      {
        name: "aurora",
        fabric: "aurora",
        repos: [repo],
        members: [{ blueprint: "lena" }, { blueprint: "mira" }, { blueprint: "jonas" }],
        reviewer: "mira",
        max_sessions: 4,
      },
    ],
    fabrics: [{ name: "aurora" }],
  };
  await nodeSqlite(rosterScript, [path.join(home, "heddle.db"), JSON.stringify(roster)]);

  const ids: Record<string, string> = {};
  const create = async (key: string, title: string, from: string): Promise<void> => {
    const stdout = await heddleOk(
      binary,
      ["new", title, `--repo=${repo}`, "--no-wake", `--from=${from}`],
      options,
    );
    const id = stdout.trim().split(/\s+/)[0] ?? "";
    if (!/^T-\d+$/.test(id)) throw new Error(`Ticket-ID fehlt für ${title}: ${stdout}`);
    ids[key] = id;
  };
  const body = async (id: string, text: string, from: string): Promise<void> => {
    await heddleOk(binary, ["edit", id, `--body=${text}`, `--from=${from}`], options);
  };
  const assign = async (id: string, name: string): Promise<void> => {
    await heddleOk(binary, ["assign", id, name, `--from=${name}`], options);
  };
  const status = async (id: string, next: string, from: string): Promise<void> => {
    await heddleOk(binary, ["status", id, next, `--from=${from}`], options);
  };
  const comment = async (
    id: string,
    text: string,
    from: string,
    noWake = true,
  ): Promise<void> => {
    const args = ["comment", id, `--from=${from}`];
    if (noWake) args.push("--no-wake");
    args.push("--", text);
    await heddleOk(binary, args, options);
  };

  // T-1: Prüfung mit Branch, Diff, Checks, Urteil und einer offenen Entscheidung.
  await create("review", "Ladezustand im Dashboard", "lena");
  const t1 = ids.review;
  await body(
    t1,
    [
      "## Ziel",
      "Beim Laden zeigt das Dashboard einen ruhigen Platzhalter statt einer leeren Fläche.",
      "",
      "## Abnahmekriterien",
      "- Skeleton erscheint in unter 100 ms",
      "- Kein Layoutsprung beim Nachladen",
      "- Ein Test deckt den Fehlerfall ab",
    ].join("\n"),
    "lena",
  );
  await assign(t1, "lena");
  await status(t1, "doing", "lena");
  await comment(t1, "Skeleton und Fehlerzustand stehen. @mira bitte kurz drüberschauen.", "lena");
  await status(t1, "review", "lena");
  await comment(
    t1,
    "Sieht gut aus. @mensch der Diff ist klein, Abnahme kann kommen.",
    "mira",
  );
  await heddleOk(
    binary,
    [
      "decide",
      "propose",
      t1,
      "Wir behalten die 120-ms-Verzögerung bei",
      "--reason=verhindert Flackern beim Nachladen",
      "--from=mira",
    ],
    options,
  );

  // T-2: Frage an den Menschen; der Kommentar ohne --no-wake setzt „wartet auf dich“.
  await create("question", "Zeitüberschreitung beim Export", "jonas");
  const t2 = ids.question;
  await body(
    t2,
    [
      "## Ziel",
      "Große Berichte sollen auch bei langsamer Datenbank vollständig exportiert werden.",
      "",
      "## Abnahmekriterien",
      "- Export über 10.000 Zeilen bricht nicht ab",
      "- Fortschritt ist sichtbar",
      "- Abbruch lässt keine temporäre Datei zurück",
    ].join("\n"),
    "jonas",
  );
  await assign(t2, "jonas");
  await status(t2, "doing", "jonas");
  await comment(
    t2,
    "Der Export läuft in den 30-Sekunden-Timeout. @mensch soll ich das Limit anheben oder auf Streaming umstellen?",
    "jonas",
    false,
  );

  await create("roles", "Rollenfilter im Team-Board", "lena");
  await body(
    ids.roles,
    [
      "## Ziel",
      "Das Board soll nach Rolle filtern können, nicht nur nach Person.",
      "",
      "## Abnahmekriterien",
      "- Filter „Rolle“ in der Werkzeugleiste",
      "- Auswahl bleibt beim Wechsel des Teams erhalten",
      "- Leere Auswahl zeigt wieder alle Karten",
    ].join("\n"),
    "lena",
  );
  await assign(ids.roles, "lena");
  await status(ids.roles, "todo", "lena");

  await create("empty", "Leerer Zustand im Board", "mensch");
  await body(
    ids.empty,
    [
      "## Ziel",
      "Ein Board ohne Treffer erklärt den Filter und bietet einen Ausweg.",
      "",
      "## Abnahmekriterien",
      "- Hinweistext nennt den aktiven Filter",
      "- Knopf „Filter zurücksetzen“",
      "- Keine leeren Spalten",
    ].join("\n"),
    "mensch",
  );

  await create("csv", "CSV-Export für Berichte", "mira");
  await body(
    ids.csv,
    [
      "## Ziel",
      "Berichte lassen sich als CSV herunterladen.",
      "",
      "## Abnahmekriterien",
      "- Semikolon als Trennzeichen",
      "- UTF-8 mit BOM",
      "- Dateiname enthält das Datum",
    ].join("\n"),
    "mira",
  );
  await assign(ids.csv, "mira");
  await status(ids.csv, "doing", "mira");
  await comment(ids.csv, "Läuft auf main, Abnahme war unauffällig.", "mira");

  await create("keys", "Tastaturkürzel für Filter", "mira");
  await body(
    ids.keys,
    [
      "## Ziel",
      "Filter lassen sich ohne Maus setzen.",
      "",
      "## Abnahmekriterien",
      "- Strg/Cmd+K öffnet die Suche",
      "- Escape leert den Filter",
      "- Kürzel stehen im Kontextmenü",
    ].join("\n"),
    "mira",
  );
  await assign(ids.keys, "mira");
  await status(ids.keys, "todo", "mira");

  await create("notfound", "Fehlerseite bei 404", "jonas");
  await body(
    ids.notfound,
    [
      "## Ziel",
      "Unbekannte Adressen zeigen eine hilfreiche Seite statt einer leeren Ansicht.",
      "",
      "## Abnahmekriterien",
      "- Titel „Nicht gefunden“",
      "- Link zurück zum Dashboard",
      "- Statuscode 404",
    ].join("\n"),
    "jonas",
  );
  await assign(ids.notfound, "jonas");
  await status(ids.notfound, "doing", "jonas");
  await comment(ids.notfound, "Seite ist auf main, Statuscode stimmt.", "jonas");

  // Status „done“ gibt es nur über accept; für die Demo setzen wir die beiden
  // abgeschlossenen Tickets direkt und ergänzen Prüfungen und Urteil.
  const patchScript = [
    'const { DatabaseSync } = require("node:sqlite");',
    "const [dbPath, repo, head, headMain] = process.argv.slice(1);",
    "const now = Date.now();",
    "const ago = (minutes) => now - minutes * 60000;",
    "const spec = {",
    `  "${t1}": { age: 0, base: "main", branch: "t-1-ladezustand", status: "review",`,
    "    checks: { state: \"pass\", head, at: ago(14), tail: \"pnpm test — 42 Tests grün\" },",
    "    verdict: { state: \"pass\", by: \"mira\", head, at: ago(11), summary: \"Ladezustand und Fehlerfall geprüft; der Diff bleibt klein und nachvollziehbar.\" } },",
    `  "${t2}": { age: 45 },`,
    `  "${ids.roles}": { age: 180 },`,
    `  "${ids.empty}": { age: 1440 },`,
    `  "${ids.csv}": { age: 2880, status: "done",`,
    "    checks: { state: \"pass\", head: headMain, at: ago(2900), tail: \"pnpm test — 42 Tests grün\" },",
    "    verdict: { state: \"pass\", by: \"mira\", head: headMain, at: ago(2890), summary: \"Export auf main geprüft.\" } },",
    `  "${ids.keys}": { age: 300 },`,
    `  "${ids.notfound}": { age: 4320, status: "done",`,
    "    checks: { state: \"pass\", head: headMain, at: ago(4340), tail: \"pnpm test — 40 Tests grün\" },",
    "    verdict: { state: \"pass\", by: \"mira\", head: headMain, at: ago(4330), summary: \"Fehlerseite und Statuscode stimmen.\" } },",
    "};",
    'const db = new DatabaseSync(dbPath);',
    "const select = db.prepare(\"SELECT id, data FROM tickets\");",
    "const update = db.prepare(\"UPDATE tickets SET data=?, repo=?, status=?, branch=?, updated_at=?, created_at=? WHERE id=?\");",
    "for (const row of select.all()) {",
    "  const entry = spec[row.id];",
    "  if (!entry) continue;",
    "  const data = JSON.parse(row.data);",
    "  data.repo = repo;",
    "  const updated = entry.age === 0 ? now : ago(entry.age);",
    "  data.updated_at = updated;",
    "  data.created_at = updated - 3 * 3600000;",
    "  if (entry.base) data.base = entry.base;",
    "  if (entry.branch) data.branch = entry.branch;",
    "  if (entry.status) data.status = entry.status;",
    "  if (entry.checks) data.checks = entry.checks;",
    "  if (entry.verdict) data.verdict = entry.verdict;",
    "  update.run(JSON.stringify(data), repo, data.status, data.branch ?? null, updated, data.created_at, row.id);",
    "}",
    "db.close();",
  ].join("\n");
  await nodeSqlite(patchScript, [
    path.join(home, "heddle.db"),
    repo,
    head,
    headMain,
  ]);
  await heddleOk(binary, ["index"], options);

  const list = await heddleJson<{ id: string; status: string; waiting?: string[] }[]>(
    binary,
    ["list", "--json"],
    options,
  );
  if (list.length !== 7) throw new Error(`Seed lieferte ${list.length} Tickets statt 7`);
  const inbox = await heddleJson<{ kind: string }[]>(binary, ["inbox", "--json"], options);
  for (const kind of ["review", "question", "decision"]) {
    if (!inbox.some((entry) => entry.kind === kind)) {
      throw new Error(`Seed ohne Posteingang-Eintrag ${kind}: ${JSON.stringify(inbox)}`);
    }
  }
  const diff = await heddleJson<{ files: unknown[] }>(binary, ["diff", t1, "--json"], options);
  if (!diff.files.length) throw new Error("Seed lieferte keinen Diff für das Prüf-Ticket");

  fs.writeFileSync(
    path.join(workspace, ".vscode", "settings.json"),
    JSON.stringify(
      {
        "heddle.binary": binary,
        "heddle.actor": "mensch",
        "heddle.pollInterval": 1000,
        "heddle.doneLimit": 20,
      },
      null,
      2,
    ),
    "utf8",
  );

  return { root, home, config, workspace, repo, env };
}
