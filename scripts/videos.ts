// Erzeugt die README-Videos der Erweiterung in einem echten VS Code.
//
// Ablauf:
//   1. Demo-HEDDLE_HOME und Demo-Repo seeden (scripts/demoSeed.ts).
//   2. Erweiterung und Video-Suite bauen.
//   3. VS Code über @vscode/test-electron mit Remote-Debugging starten.
//   4. Drei Flows in den Webviews durchspielen (Karte öffnen, Kommentar
//      tippen, Änderungen ansehen und Abnahme freigeben, neues Ticket
//      anlegen) und die Ansicht per CDP als Screencast aufnehmen.
//   5. Die Einzelbilder in Docker mit ffmpeg zu animiertem WebP und MP4
//      (H.264) wandeln und unter docs/videos ablegen.
//
// Die Aufnahme über CDP braucht keine Bildschirmaufnahme-Berechtigung (macOS)
// und funktioniert auch ohne sichtbaren Bildschirm, etwa unter xvfb. Die
// Fenstergröße wird per Emulation auf 1440 × 900 gesetzt.
//
// Aufruf: npm run videos
// Voraussetzung: heddle-Binary wie bei den Integrationstests und Docker mit
// dem Image jrottenberg/ffmpeg:6.0-alpine.
// HEDDLE_VIDEO_KEEP=1 behält Fixture und Einzelbilder.

import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { connect, delay, freePort, listTargets, recordOf, waitForPageTarget } from "./cdp";
import type { Connection, Target } from "./cdp";
import { findHeddleBinary, seedDemo } from "./demoSeed";

const repoRoot = process.cwd();
const vscodeVersion = process.env.HEDDLE_VSCODE_VERSION ?? "1.96.4";
const outputDir = path.join(repoRoot, "docs", "videos");
const workRoot = path.join(repoRoot, ".videos-work");
const windowSize = { width: 1440, height: 900 };
const ffmpegImage = "jrottenberg/ffmpeg:6.0-alpine";
const maxWebpBytes = 3 * 1024 * 1024;
const maxMp4Bytes = 8 * 1024 * 1024;
const minSeconds = 10.5;
const maxSeconds = 25;

interface RecordedFrame {
  file: string;
  at: number;
}

const COMMENT = "Danke, der Diff ist schlüssig. Ich nehme das Ticket ab.";
const NEW_TITLE = "Karten im Board zeigen das Alter des Tickets an";

// ---------- Zustandsdateien ----------

function signal(dir: string, name: string): void {
  fs.writeFileSync(path.join(dir, name), "1");
}

async function waitForPath(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await delay(100);
  }
  throw new Error(`Datei nicht erschienen: ${file}`);
}

// ---------- Webview-Zugriff ----------

function frameExpr(kind: "board" | "ticket" | "newticket"): string {
  switch (kind) {
    case "board":
      return "!!document.querySelector('.board') && !!document.querySelector('.card')";
    case "ticket":
      return "!!document.querySelector('#tk-comment')";
    case "newticket":
      return "!!document.querySelector('.nt-textarea')";
  }
}

class FrameHub {
  private readonly frames = new Map<string, { targetId: string; conn: Connection }>();

  constructor(private readonly port: number) {}

  async get(kind: "board" | "ticket" | "newticket", timeoutMs = 30_000): Promise<Connection> {
    const cached = this.frames.get(kind);
    if (cached) {
      // Versteckte Webviews beantworten Runtime.evaluate erst spät; für die
      // Wiederverwendung genügt, dass das CDP-Ziel noch existiert.
      try {
        const targets = await listTargets(this.port);
        if (targets.some((target) => target.id === cached.targetId)) return cached.conn;
      } catch {
        // Liste nicht lesbar; unten neu suchen.
      }
      cached.conn.close();
      this.frames.delete(kind);
    }

    const deadline = Date.now() + timeoutMs;
    let lastError = "";
    while (Date.now() < deadline) {
      let targets: Target[] = [];
      try {
        targets = (await listTargets(this.port)).filter(
          (target) => target.type === "iframe" && target.webSocketDebuggerUrl,
        );
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      const known = new Set([...this.frames.values()].map((entry) => entry.targetId));
      for (const target of targets) {
        if (target.webSocketDebuggerUrl === undefined || known.has(target.id)) continue;
        let conn: Connection | undefined;
        try {
          conn = await connect(target.webSocketDebuggerUrl, 2_000);
          // Ein verstecktes Ziel antwortet erst spät; nach kurzer Frist ist es
          // für diesen Durchlauf kein Kandidat mehr.
          const matched = await Promise.race([
            evaluate<boolean>(conn, frameExpr(kind)).catch(() => false),
            delay(1_500).then(() => false),
          ]);
          if (matched) {
            this.frames.set(kind, { targetId: target.id, conn });
            return conn;
          }
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
        conn?.close();
      }
      await delay(200);
    }
    throw new Error(`Webview ${kind} nicht gefunden (${lastError || "Zeitüberschreitung"})`);
  }

  close(): void {
    for (const entry of this.frames.values()) entry.conn.close();
    this.frames.clear();
  }
}

async function evaluate<T>(conn: Connection, expression: string): Promise<T> {
  // Das CDP-Ziel einer Webview ist eine Hülle; der eigentliche Inhalt steckt
  // in einem gleichursprünglichen iframe. `document`/`window` werden für die
  // Ausdrücke auf dieses Dokument umgebogen.
  const wrapped = `(() => {
    const frame = globalThis.document.querySelector('iframe');
    const document = frame?.contentDocument ?? globalThis.document;
    const window = document.defaultView ?? globalThis.window;
    return (${expression});
  })()`;
  const result = recordOf(
    await conn.send("Runtime.evaluate", { expression: wrapped, returnByValue: true, awaitPromise: true }, 10_000),
  );
  if (result?.exceptionDetails) {
    const details = recordOf(result.exceptionDetails);
    const exception = recordOf(details?.exception);
    throw new Error(`Webview-Auswertung fehlgeschlagen: ${String(exception?.description ?? expression)}`);
  }
  return recordOf(result?.result)?.value as T;
}

async function waitUntil(
  check: () => Promise<boolean>,
  timeoutMs: number,
  what: string,
  intervalMs = 150,
): Promise<void> {
  if (!(await poll(check, timeoutMs, intervalMs))) throw new Error(`Zeitüberschreitung: ${what}`);
}

async function poll(
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 150,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(intervalMs);
  }
  return false;
}

function rectExpr(node: string): string {
  return `(() => {
    const node = ${node};
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`;
}

async function scrollIntoView(conn: Connection, node: string, behavior = "smooth"): Promise<void> {
  await evaluate<unknown>(
    conn,
    `(() => { const node = ${node}; if (node) node.scrollIntoView({ block: 'center', behavior: ${JSON.stringify(behavior)} }); })()`,
  );
  await delay(behavior === "smooth" ? 650 : 120);
}

async function pointOf(conn: Connection, node: string): Promise<{ x: number; y: number }> {
  let point = await evaluate<{ x: number; y: number } | null>(conn, rectExpr(node));
  if (point === null) {
    await scrollIntoView(conn, node);
    point = await evaluate<{ x: number; y: number } | null>(conn, rectExpr(node));
  }
  if (point === null) throw new Error(`Element nicht sichtbar: ${node}`);
  const offset = await evaluate<{ x: number; y: number }>(
    conn,
    `(() => {
      const frame = globalThis.document.querySelector('iframe');
      const rect = frame?.getBoundingClientRect();
      return { x: rect?.left ?? 0, y: rect?.top ?? 0 };
    })()`,
  );
  const x = point.x + offset.x;
  const y = point.y + offset.y;
  const width = await evaluate<number>(conn, "window.innerWidth");
  const height = await evaluate<number>(conn, "window.innerHeight");
  if (x < 0 || y < 0 || x > width + offset.x || y > height + offset.y) {
    throw new Error(`Element außerhalb des Fensters: ${node}`);
  }
  return { x, y };
}

async function moveMouse(conn: Connection, x: number, y: number): Promise<void> {
  await conn.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
}

async function click(conn: Connection, node: string): Promise<void> {
  const point = await pointOf(conn, node);
  await moveMouse(conn, point.x, point.y);
  await delay(90);
  await conn.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: point.x,
    y: point.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await delay(70);
  await conn.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: point.x,
    y: point.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await delay(160);
}

async function hover(conn: Connection, node: string): Promise<void> {
  const point = await pointOf(conn, node);
  await moveMouse(conn, point.x, point.y);
}

/** Klickt per Mausereignis und wiederholt als DOM-Klick, wenn das erwartete
 *  Ergebnis ausbleibt (etwa wenn der Zeiger in einer Webview daneben lag). */
async function clickWithFallback(
  conn: Connection,
  node: string,
  check: () => Promise<boolean>,
  timeoutMs = 4_000,
): Promise<boolean> {
  try {
    await click(conn, node);
  } catch {
    // Der DOM-Klick unten übernimmt.
  }
  if (await poll(check, timeoutMs)) return true;
  await evaluate<unknown>(
    conn,
    `(() => { const node = ${node}; if (node) node.click(); return !!node; })()`,
  );
  return poll(check, timeoutMs);
}

async function typeText(conn: Connection, text: string): Promise<void> {
  const chunks = text.match(/\S+\s*/g) ?? [text];
  for (const chunk of chunks) {
    await conn.send("Input.insertText", { text: chunk });
    await delay(45 + Math.floor(Math.random() * 60));
  }
}

function cardExpr(id: string): string {
  return `[...document.querySelectorAll('.card')].find((card) => card.querySelector('.card-id')?.textContent?.trim() === ${JSON.stringify(id)})`;
}

function buttonByTextExpr(root: string, text: string): string {
  return `[...document.querySelectorAll(${JSON.stringify(root)})].find((node) => node.textContent?.trim() === ${JSON.stringify(text)})`;
}

// ---------- Aufnahme ----------

const frameIntervalMs = 90;

interface Recorder {
  stop(): Promise<RecordedFrame[]>;
}

/** Nimmt den sichtbaren Workbench-Inhalt als JPEG-Einzelbilder auf. Die
 *  Bildrate liegt bei rund 11/s; die Wanduhr-Zeitstempel landen im
 *  Concat-Index, damit Pausen im Video erhalten bleiben. */
async function startRecording(page: Connection, dir: string): Promise<Recorder> {
  const frameDir = path.join(dir, "frames");
  fs.mkdirSync(frameDir, { recursive: true });
  const frames: RecordedFrame[] = [];
  let stopped = false;
  let counter = 0;

  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        const result = recordOf(
          await page.send(
            "Page.captureScreenshot",
            { format: "jpeg", quality: 84, fromSurface: true },
            10_000,
          ),
        );
        const data = result?.data;
        if (typeof data === "string" && !stopped) {
          const file = `f${String(++counter).padStart(5, "0")}.jpg`;
          fs.writeFileSync(path.join(frameDir, file), Buffer.from(data, "base64"));
          frames.push({ file, at: started });
        }
      } catch {
        // Einzelbild verpasst; die nächste Runde versucht es erneut.
      }
      await delay(Math.max(0, frameIntervalMs - (Date.now() - started)));
    }
  })();

  return {
    async stop(): Promise<RecordedFrame[]> {
      stopped = true;
      await loop;
      if (frames.length < 2) throw new Error(`Aufnahme lieferte nur ${frames.length} Einzelbild(er)`);
      return frames;
    },
  };
}

function writeConcatFile(dir: string, frames: RecordedFrame[]): void {
  const lines = ["ffconcat version 1.0"];
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    const next = frames[index + 1];
    let duration = next ? (next.at - frame.at) / 1000 : 0.1;
    duration = Math.min(0.5, Math.max(0.02, duration));
    if (index === frames.length - 1) {
      const span = (frame.at - frames[0].at) / 1000;
      duration = Math.max(0.05, minSeconds - span);
    }
    lines.push(`file 'frames/${frame.file}'`, `duration ${duration.toFixed(4)}`);
  }
  lines.push(`file 'frames/${frames[frames.length - 1].file}'`);
  fs.writeFileSync(path.join(dir, "frames.txt"), `${lines.join("\n")}\n`, "utf8");
}

// ---------- ffmpeg in Docker ----------

function ensureFfmpegImage(): void {
  const inspect = spawnSync("docker", ["image", "inspect", ffmpegImage], { encoding: "utf8" });
  if (inspect.status === 0) return;
  console.log(`Docker-Image ${ffmpegImage} wird geladen…`);
  const pull = spawnSync("docker", ["pull", ffmpegImage], { encoding: "utf8", stdio: "inherit" });
  if (pull.status !== 0) {
    throw new Error(`Docker-Image ${ffmpegImage} konnte nicht geladen werden`);
  }
}

function encode(workName: string, filter: string, args: string[]): void {
  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--platform",
      "linux/amd64",
      "-v",
      `${repoRoot}:/work`,
      "-w",
      `/work/.videos-work/${workName}`,
      ffmpegImage,
      "-hide_banner",
      "-loglevel",
      "warning",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "frames.txt",
      "-vf",
      filter,
      ...args,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `ffmpeg fehlgeschlagen (${workName}): ${result.stderr?.trim() || result.stdout?.trim() || "unbekannt"}`,
    );
  }
}

function encodeFlow(name: string, frames: RecordedFrame[]): void {
  const workDir = path.join(workRoot, name);
  writeConcatFile(workDir, frames);
  const outputBase = `/work/docs/videos/${name}`;

  encode(name, "fps=12,scale=1200:-2:flags=lanczos", [
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "25",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    `${outputBase}.mp4`,
  ]);
  // Das WebP bleibt zeitvariabel: Einzelbilder nur bei Änderungen, dafür mit
  // ihrer echten Anzeigedauer. Das hält die Datei klein und die Bewegung flüssig.
  encode(name, "scale=1200:-2:flags=lanczos", [
    "-c:v",
    "libwebp",
    "-lossless",
    "0",
    "-q:v",
    "45",
    "-compression_level",
    "6",
    "-loop",
    "0",
    "-an",
    "-f",
    "webp",
    `${outputBase}.webp`,
  ]);

  const webp = fs.statSync(path.join(outputDir, `${name}.webp`)).size;
  const mp4 = fs.statSync(path.join(outputDir, `${name}.mp4`)).size;
  const seconds = (frames[frames.length - 1].at - frames[0].at) / 1000;
  console.log(
    `${name}: ${frames.length} Bilder, ${seconds.toFixed(1)} s, ` +
      `WebP ${(webp / 1024).toFixed(0)} KB, MP4 ${(mp4 / 1024).toFixed(0)} KB`,
  );
  if (webp > maxWebpBytes) throw new Error(`${name}.webp ist größer als 3 MB (${webp} Bytes)`);
  if (mp4 > maxMp4Bytes) throw new Error(`${name}.mp4 ist größer als 8 MB (${mp4} Bytes)`);
  if (seconds > maxSeconds + 1) throw new Error(`${name} ist länger als 25 s (${seconds.toFixed(1)} s)`);
}

// ---------- Flows ----------

async function prepareBoardTicket(hub: FrameHub): Promise<void> {
  const board = await hub.get("board");
  const card = cardExpr("T-1");
  await waitUntil(async () => (await evaluate<unknown>(board, card)) !== null, 25_000, "T-1 im Board");
  await delay(900);
}

const T1_TITLE = "Ladezustand im Dashboard";

async function flowBoardTicket(hub: FrameHub): Promise<void> {
  const board = await hub.get("board");
  await delay(350);
  await click(board, cardExpr("T-1"));

  const ticket = await hub.get("ticket");
  const ticketShown = (): Promise<boolean> =>
    evaluate<boolean>(
      ticket,
      `document.querySelector('#tk-title')?.value === ${JSON.stringify(T1_TITLE)}`,
    );
  if (!(await poll(ticketShown, 4_000))) {
    await evaluate<unknown>(
      board,
      `(() => { const node = ${cardExpr("T-1")}; if (node) node.click(); return !!node; })()`,
    );
    await waitUntil(ticketShown, 8_000, "Ticket T-1 im Panel");
  }
  await waitUntil(
    async () =>
      evaluate<boolean>(
        ticket,
        "(() => { const box = document.querySelector('#tk-changes'); return !!box && !box.hidden && box.textContent.includes('Änderungen'); })()",
      ),
    15_000,
    "Änderungsbereich",
  );
  await delay(1_000);
  await scrollIntoView(ticket, "document.querySelector('#tk-changes')");
  await delay(500);

  const see = buttonByTextExpr("#tk-changes button", "Änderungen ansehen");
  if ((await evaluate<unknown>(ticket, see)) !== null) {
    const enabled = await clickWithFallback(
      ticket,
      see,
      () =>
        evaluate<boolean>(
          ticket,
          "(() => { const button = document.querySelector('.tk-action-accept'); return !!button && !button.disabled; })()",
        ),
      900,
    );
    if (!enabled) throw new Error("Abnahme wurde nicht freigeschaltet");
  }
  await delay(600);
  await scrollIntoView(ticket, "document.querySelector('.tk-action-accept')", "auto");
  await hover(ticket, "document.querySelector('.tk-action-accept')");
  await delay(1_800);
}

async function prepareComment(hub: FrameHub): Promise<void> {
  await hub.get("ticket");
  await delay(300);
}

async function flowComment(hub: FrameHub): Promise<void> {
  const ticket = await hub.get("ticket");
  const comment = "document.querySelector('#tk-comment')";
  await scrollIntoView(ticket, comment);
  await delay(500);
  await click(ticket, comment);
  await typeText(ticket, COMMENT);
  await delay(400);
  if (await evaluate<boolean>(ticket, "!document.querySelector('#tk-no-wake').checked")) {
    await click(ticket, "document.querySelector('#tk-no-wake')");
  }
  await delay(350);
  const sent = (): Promise<boolean> =>
    evaluate<boolean>(
      ticket,
      `(() => {
        const input = document.querySelector('#tk-comment');
        const history = document.querySelector('#tk-history');
        return !!input && input.value === '' &&
          (history?.textContent ?? '').includes(${JSON.stringify(COMMENT)});
      })()`,
    );
  const delivered = await clickWithFallback(
    ticket,
    buttonByTextExpr("#tk-actions button, .tk-comment-actions button", "Senden"),
    sent,
    6_000,
  );
  if (!delivered) throw new Error("Kommentar wurde nicht übernommen");
  await delay(1_600);
}

async function prepareNewTicket(hub: FrameHub, stateDir: string): Promise<void> {
  await waitForPath(path.join(stateDir, "ready-v3-board"), 60_000);
  await hub.get("board");
  await delay(400);
}

async function flowNewTicket(hub: FrameHub, stateDir: string): Promise<void> {
  const board = await hub.get("board");
  await delay(250);
  await click(board, buttonByTextExpr(".toolbar button", "Neues Ticket"));

  const form = await hub.get("newticket");
  await waitUntil(
    async () => evaluate<boolean>(form, "!!document.querySelector('.nt-textarea')"),
    25_000,
    "Neues-Ticket-Panel",
  );
  await delay(600);
  await click(form, "document.querySelector('.nt-textarea')");
  await typeText(form, NEW_TITLE);
  await delay(350);
  if (await evaluate<boolean>(form, "document.querySelector('.nt-check input').checked")) {
    await click(form, "document.querySelector('.nt-check input')");
  }
  await delay(300);
  await waitUntil(
    async () => evaluate<boolean>(form, "!document.querySelector('.nt-primary').disabled"),
    10_000,
    "Anlegen-Schaltfläche aktiv",
  );
  await click(form, "document.querySelector('.nt-primary')");

  const ticket = await hub.get("ticket");
  await waitUntil(
    async () =>
      evaluate<boolean>(
        ticket,
        `document.querySelector('#tk-title')?.value === ${JSON.stringify(NEW_TITLE)}`,
      ),
    25_000,
    "Ticket-Panel des neuen Tickets",
  );
  await delay(1_200);
  signal(stateDir, "v3-created");

  await waitForPath(path.join(stateDir, "ready-v3-board-again"), 60_000);
  const shown = await hub.get("board");
  await waitUntil(
    async () =>
      (
        await evaluate<string[]>(
          shown,
          "[...document.querySelectorAll('.card-title')].map((node) => node.textContent?.trim() ?? '')",
        )
      ).includes(NEW_TITLE),
    20_000,
    "neues Ticket im Board",
    300,
  );
  await delay(2_200);
}

async function recordFlow(
  page: Connection,
  name: string,
  prepare: () => Promise<void>,
  run: () => Promise<void>,
): Promise<void> {
  const dir = path.join(workRoot, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  await prepare();
  const recorder = await startRecording(page, dir);
  try {
    await run();
  } finally {
    const frames = await recorder.stop();
    encodeFlow(name, frames);
  }
}

// ---------- Start ----------

async function main(): Promise<void> {
  const binary = findHeddleBinary();
  console.log(`heddle: ${binary}`);
  const fixture = await seedDemo(binary);
  console.log(`Demo-Home: ${fixture.home}`);
  console.log(`Demo-Repo: ${fixture.repo}`);
  ensureFfmpegImage();
  fs.mkdirSync(outputDir, { recursive: true });
  fs.rmSync(workRoot, { recursive: true, force: true });

  const suitePath = path.join(repoRoot, ".vscode-test", "video-suite.cjs");
  fs.mkdirSync(path.dirname(suitePath), { recursive: true });
  await build({
    entryPoints: [path.join(repoRoot, "test", "integration", "videoSuite.ts")],
    outfile: suitePath,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
    sourcemap: "inline",
    logLevel: "warning",
  });

  const stateDir = path.join(fixture.root, "video-state");
  const profile = path.join(fixture.root, "profile");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(profile, "User"), { recursive: true });
  fs.writeFileSync(
    path.join(profile, "User", "settings.json"),
    JSON.stringify(
      {
        "workbench.startupEditor": "none",
        "workbench.colorTheme": "Default Dark Modern",
        "workbench.tips.enabled": false,
        "workbench.welcomePage.walkthroughs.openOnInstall": false,
        "window.restoreWindows": "none",
        "window.titleBarStyle": "custom",
        "telemetry.telemetryLevel": "off",
        "extensions.ignoreRecommendations": true,
        "update.showReleaseNotes": false,
        "git.autofetch": false,
        "git.enabled": false,
        "editor.minimap.enabled": false,
      },
      null,
      2,
    ),
    "utf8",
  );

  const executable = await downloadAndUnzipVSCode(vscodeVersion);
  const port = await freePort();
  console.log(`CDP-Port: ${port}`);
  const abortFile = path.join(stateDir, "abort");
  const errors: unknown[] = [];
  let running: Promise<unknown> = Promise.resolve();

  const options = {
    vscodeExecutablePath: executable,
    extensionDevelopmentPath: repoRoot,
    extensionTestsPath: suitePath,
    launchArgs: [
      fixture.workspace,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--disable-workspace-trust",
      "--disable-crash-reporter",
      "--skip-welcome",
      "--skip-release-notes",
    ],
    extensionTestsEnv: {
      HEDDLE_HOME: fixture.home,
      HEDDLE_CONFIG: fixture.config,
      HEDDLE_TEST_GUARD: "1",
      HEDDLE_TEST_BINARY: binary,
      HEDDLE_VIDEO_STATE: stateDir,
    },
    silent: true,
  };
  running = runTests(options).catch((error: unknown) => {
    errors.push(error);
  });

  let page: Connection | undefined;
  const hub = new FrameHub(port);
  try {
    await waitForPath(path.join(stateDir, "boot"), 120_000);
    await delay(3_500);

    const deadline = Date.now() + 60_000;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        const target = await waitForPageTarget(port, 5_000);
        if (!target.webSocketDebuggerUrl) throw new Error("CDP-Ziel ohne WebSocket-Adresse");
        page = await connect(target.webSocketDebuggerUrl);
        await page.send("Page.enable", {}, 10_000);
        await page.send("Runtime.enable", {}, 10_000);
        await page.send(
          "Emulation.setDeviceMetricsOverride",
          {
            width: windowSize.width,
            height: windowSize.height,
            deviceScaleFactor: 1,
            mobile: false,
          },
          30_000,
        );
        console.log(`CDP verbunden nach ${attempt} Versuch(en)`);
        break;
      } catch (error) {
        console.log(
          `CDP-Versuch ${attempt}: ${error instanceof Error ? error.message : String(error)}`,
        );
        page?.close();
        page = undefined;
      }
      if (Date.now() > deadline) throw new Error("VS-Code-Seite wurde nicht bereit");
      await delay(500);
    }

    await waitForPath(path.join(stateDir, "ready-board"), 90_000);
    await recordFlow(page, "board-ticket", () => prepareBoardTicket(hub), () =>
      flowBoardTicket(hub),
    );
    signal(stateDir, "v1-done");

    await recordFlow(page, "kommentar", () => prepareComment(hub), () => flowComment(hub));
    signal(stateDir, "v2-done");

    await recordFlow(
      page,
      "neues-ticket",
      () => prepareNewTicket(hub, stateDir),
      () => flowNewTicket(hub, stateDir),
    );
    signal(stateDir, "v3-done");
  } catch (error) {
    errors.push(error);
    signal(stateDir, "abort");
  } finally {
    signal(stateDir, "abort");
    hub.close();
    page?.close();
    await Promise.race([running, delay(30_000)]);
    if (!process.env.HEDDLE_VIDEO_KEEP) {
      fs.rmSync(workRoot, { recursive: true, force: true });
      fs.rmSync(fixture.root, { recursive: true, force: true });
    } else {
      console.log(`Fixture bleibt liegen: ${fixture.root}`);
      console.log(`Einzelbilder bleiben liegen: ${workRoot}`);
    }
  }

  if (errors.length) throw errors[0];
  console.log(`Videos liegen in ${outputDir}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
