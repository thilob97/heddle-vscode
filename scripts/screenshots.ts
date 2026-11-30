// Erzeugt die README-Screenshots der Erweiterung in einem echten VS Code.
//
// Ablauf:
//   1. Demo-HEDDLE_HOME und Demo-Repo seeden (scripts/demoSeed.ts).
//   2. Erweiterung und Screenshot-Suite bauen.
//   3. VS Code über @vscode/test-electron mit Remote-Debugging starten.
//   4. Die Suite öffnet Seitenleiste, Board, Prüf-Ticket und „Neues Ticket“;
//      dieses Skript nimmt die Ansicht per CDP auf und legt sie unter
//      docs/screenshots ab.
//
// Die Aufnahme über CDP braucht keine Bildschirmaufnahme-Berechtigung (macOS)
// und funktioniert auch ohne sichtbaren Bildschirm, etwa unter xvfb. Die
// Fenstergröße wird per Emulation auf 1440 × 900 gesetzt; der Titelbalken mit
// „Extension Development Host“ wird abgeschnitten.
//
// Aufruf: npm run screenshots
// Voraussetzung: heddle-Binary wie bei den Integrationstests
// (HEDDLE_TEST_BINARY oder ../heddle/bin/heddle).

import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { build } from "esbuild";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { findHeddleBinary, seedDemo } from "./demoSeed";

const repoRoot = process.cwd();
const vscodeVersion = process.env.HEDDLE_VSCODE_VERSION ?? "1.96.4";
const outputDir = path.join(repoRoot, "docs", "screenshots");
const windowSize = { width: 1440, height: 900 };
const contentClip = { x: 0, y: 30, width: 1440, height: 870 };

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

interface Stage {
  name: string;
  file: string;
  clip: Clip;
  settleMs: number;
  viewportHeight?: number;
  frameTerms?: string[];
}

const stages: Stage[] = [
  {
    name: "sidebar",
    file: "seitenleiste.png",
    clip: { x: 0, y: 30, width: 352, height: 670, scale: 1 },
    settleMs: 1_200,
    viewportHeight: 700,
  },
  {
    name: "board",
    file: "board.png",
    clip: { ...contentClip, scale: 0.75 },
    settleMs: 1_600,
    frameTerms: ["Entwurf", "Fertig", "Ladezustand im Dashboard"],
  },
  {
    name: "ticket-review",
    file: "ticket-pruefung.png",
    clip: { x: 0, y: 30, width: 1440, height: 1220, scale: 0.65 },
    settleMs: 1_800,
    viewportHeight: 1250,
    frameTerms: ["Änderungen", "HEAD"],
  },
  {
    name: "new-ticket",
    file: "neues-ticket.png",
    clip: { ...contentClip, scale: 0.75 },
    settleMs: 1_400,
    frameTerms: ["Neues Ticket", "Anlegen", "aurora-web"],
  },
];

interface Connection {
  send(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  close(): void;
}

interface Target {
  id: string;
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl?: string;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function targetOf(value: unknown): Target | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  const { id, type, url, title, webSocketDebuggerUrl } = record;
  if (typeof id !== "string" || typeof type !== "string" || typeof url !== "string") return undefined;
  if (typeof title !== "string") return undefined;
  return {
    id,
    type,
    url,
    title,
    webSocketDebuggerUrl:
      typeof webSocketDebuggerUrl === "string" ? webSocketDebuggerUrl : undefined,
  };
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function freePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    server.close(() => (port ? resolve(port) : reject(new Error("kein freier Port"))));
  });
  return promise;
}

async function connect(webSocketDebuggerUrl: string, timeoutMs = 8_000): Promise<Connection> {
  const ws = new WebSocket(webSocketDebuggerUrl);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const openTimer = setTimeout(() => {
    try {
      ws.close();
    } catch {
      // Verbindung war noch nicht offen.
    }
    reject(new Error("CDP-Verbindung: Zeitüberschreitung"));
  }, timeoutMs);
  ws.onopen = () => {
    clearTimeout(openTimer);
    resolve();
  };
  ws.onerror = (event) => {
    clearTimeout(openTimer);
    reject(new Error(`CDP-Verbindung fehlgeschlagen: ${String(event)}`));
  };
  await promise;

  let nextId = 0;
  const pending = new Map<number, (message: unknown) => void>();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (!message.id) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    waiter(message);
  });
  ws.addEventListener("close", () => {
    for (const [id, waiter] of pending) {
      pending.delete(id);
      waiter({ error: { message: "CDP-Verbindung geschlossen" } });
    }
  });

  const send = (method: string, params: unknown = {}, timeoutMs = 15_000): Promise<unknown> => {
    const id = ++nextId;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    pending.set(id, (message) => {
      const typed = message as { result?: unknown; error?: { message?: string } };
      if (typed.error) reject(new Error(typed.error.message ?? "CDP-Fehler"));
      else resolve(typed.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP ${method}: Zeitüberschreitung`));
    }, timeoutMs);
    return promise.finally(() => clearTimeout(timer));
  };

  return {
    send(method: string, params: unknown = {}, timeoutMs?: number): Promise<unknown> {
      return send(method, params, timeoutMs);
    },
    close(): void {
      ws.close();
    },
  };
}

async function listTargets(port: number): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error(`CDP-Liste: HTTP ${response.status}`);
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("CDP-Liste ist kein Array");
  return payload.map(targetOf).filter((target): target is Target => target !== undefined);
}

async function waitForPageTarget(port: number, timeoutMs = 60_000): Promise<Target> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const target = (await listTargets(port)).find(
        (entry) => entry.type === "page" && entry.url.includes("workbench"),
      );
      if (target?.webSocketDebuggerUrl) return target;
    } catch {
      // Der Debug-Port ist noch nicht bereit.
    }
    await delay(250);
  }
  throw new Error("VS-Code-Seite am CDP-Port nicht gefunden");
}

async function waitForFile(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await delay(100);
  }
  throw new Error(`Datei nicht erschienen: ${file}`);
}

async function webviewTexts(port: number): Promise<string[]> {
  const targets = (await listTargets(port)).filter(
    (target) => target.type === "iframe" && target.webSocketDebuggerUrl,
  );
  const texts: string[] = [];
  for (const target of targets) {
    let frame: Connection | undefined;
    try {
      frame = await connect(target.webSocketDebuggerUrl!, 4_000);
      const result = recordOf(
        await frame.send(
          "Runtime.evaluate",
          {
            expression:
              "(() => { const d = document.querySelector('iframe')?.contentDocument; return d?.body?.innerText ?? ''; })()",
            returnByValue: true,
          },
          3_000,
        ),
      );
      const remote = recordOf(result?.result);
      if (typeof remote?.value === "string") texts.push(remote.value);
    } catch {
      // Webview wurde gerade ersetzt.
    } finally {
      frame?.close();
    }
  }
  return texts;
}

async function evaluateNumber(page: Connection, expression: string): Promise<number> {
  const result = recordOf(
    await page.send(
      "Runtime.evaluate",
      { expression, returnByValue: true },
      5_000,
    ),
  );
  const remote = recordOf(result?.result);
  return typeof remote?.value === "number" ? remote.value : 0;
}

async function waitForFrameTerms(
  port: number,
  terms: string[],
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    last = (await webviewTexts(port)).join("\n---\n");
    if (terms.every((term) => last.includes(term))) return;
    await delay(400);
  }
  console.warn(
    `Warnung: Webview-Inhalt nicht vollständig (${terms.join(", ")}): ` +
      last.replace(/\s+/g, " ").slice(0, 200),
  );
}

async function captureStable(page: Connection, clip: Clip, minBytes: number): Promise<Buffer> {
  let png: Buffer = Buffer.alloc(0);
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    png = await capture(page, clip);
    if (png.length >= minBytes) return png;
    console.warn(`Aufnahme leer (${png.length} Bytes), Versuch ${attempt}`);
    await delay(800);
  }
  return png;
}

async function capture(page: Connection, clip: Clip): Promise<Buffer> {
  const result = recordOf(
    await page.send("Page.captureScreenshot", {
      format: "png",
      clip,
      captureBeyondViewport: true,
      fromSurface: true,
    }),
  );
  const data = result?.data;
  if (typeof data !== "string") throw new Error("Page.captureScreenshot lieferte keine Daten");
  return Buffer.from(data, "base64");
}

async function main(): Promise<void> {
  const binary = findHeddleBinary();
  console.log(`heddle: ${binary}`);
  const fixture = await seedDemo(binary);
  console.log(`Demo-Home: ${fixture.home}`);
  console.log(`Demo-Repo: ${fixture.repo}`);

  const suitePath = path.join(repoRoot, ".vscode-test", "screenshot-suite.cjs");
  fs.mkdirSync(path.dirname(suitePath), { recursive: true });
  await build({
    entryPoints: [path.join(repoRoot, "test", "integration", "screenshotSuite.ts")],
    outfile: suitePath,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
    sourcemap: "inline",
    logLevel: "warning",
  });

  const stateDir = path.join(fixture.root, "state");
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
      HEDDLE_SHOT_STATE: stateDir,
    },
    silent: true,
  };
  running = runTests(options).catch((error: unknown) => {
    errors.push(error);
  });

  let page: Connection | undefined;
  try {
    // Das Debug-Ziel erscheint, bevor der Workbench Befehle annimmt. Die Suite
    // meldet mit „boot“, dass Zustand und Fenster stehen; erst dann verbinden.
    await waitForFile(path.join(stateDir, "boot"), 120_000);
    // Dem Workbench Zeit geben, die Ansicht aufzubauen; direkt nach „boot“
    // nimmt der Renderer DevTools-Befehle noch nicht zuverlässig an.
    await delay(3_500);
    const deadline = Date.now() + 60_000;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        const target = await waitForPageTarget(port, 5_000);
        if (!target.webSocketDebuggerUrl) throw new Error("CDP-Ziel ohne WebSocket-Adresse");
        console.log(`CDP-Ziel: ${target.url.slice(0, 60)} → ${target.webSocketDebuggerUrl}`);
        page = await connect(target.webSocketDebuggerUrl);
        await page.send("Page.enable", {}, 10_000);
        await page.send("Runtime.enable", {}, 10_000);
        await page.send(
          "Emulation.setDeviceMetricsOverride",
          {
            width: windowSize.width,
            height: windowSize.height,
            deviceScaleFactor: 2,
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

    const sidebarStage = stages.find((stage) => stage.name === "sidebar");
    let viewportHeight = windowSize.height;
    if (sidebarStage?.viewportHeight) {
      await page.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: windowSize.width,
          height: sidebarStage.viewportHeight,
          deviceScaleFactor: 2,
          mobile: false,
        },
        30_000,
      );
      viewportHeight = sidebarStage.viewportHeight;
      fs.writeFileSync(path.join(stateDir, "layout"), "1");
    }

    fs.mkdirSync(outputDir, { recursive: true });
    for (const stage of stages) {
      await waitForFile(path.join(stateDir, `ready-${stage.name}`), 120_000);
      const wantedHeight = stage.viewportHeight ?? windowSize.height;
      if (wantedHeight !== viewportHeight) {
        await page.send(
          "Emulation.setDeviceMetricsOverride",
          {
            width: windowSize.width,
            height: wantedHeight,
            deviceScaleFactor: 2,
            mobile: false,
          },
          30_000,
        );
        viewportHeight = wantedHeight;
        await delay(600);
      }
      await delay(stage.settleMs);
      if (stage.frameTerms) await waitForFrameTerms(port, stage.frameTerms);
      await delay(900);
      let clip = stage.clip;
      if (stage.name === "sidebar") {
        const right = await evaluateNumber(
          page,
          "document.querySelector('.part.sidebar')?.getBoundingClientRect().right ?? 0",
        );
        if (right > 0) {
          clip = { ...clip, width: Math.min(640, Math.ceil(right) + 8) };
        }
      }
      const png = await captureStable(page, clip, 70_000);
      const file = path.join(outputDir, stage.file);
      fs.writeFileSync(file, png);
      const size = fs.statSync(file).size;
      console.log(`${stage.file}: ${size} Bytes`);
      if (size > 400 * 1024) {
        console.warn(`Warnung: ${stage.file} ist größer als 400 KB (${size} Bytes)`);
      }
      fs.writeFileSync(path.join(stateDir, `done-${stage.name}`), "1");
    }
  } catch (error) {
    errors.push(error);
    fs.writeFileSync(abortFile, "1");
  } finally {
    fs.writeFileSync(abortFile, "1");
    page?.close();
    await Promise.race([running, delay(30_000)]);
    if (!process.env.HEDDLE_SCREENSHOT_KEEP) {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    } else {
      console.log(`Fixture bleibt liegen: ${fixture.root}`);
    }
  }

  if (errors.length) throw errors[0];
  console.log(`Screenshots liegen in ${outputDir}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
