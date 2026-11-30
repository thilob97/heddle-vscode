// Treibt VS Code für die README-Videos: Board zeigen, dann die Aufnahme des
// Runners abwarten und zwischen den Flows die nötigen Panels wechseln. Die
// eigentlichen Klicks und Eingaben macht der Runner über CDP in den Webviews;
// diese Suite kennt nur Befehle, die sich nicht aus einer Webview heraus
// auslösen lassen. Jeder Schritt wird über Dateien im Zustandsordner
// abgestimmt, damit das Fenster nicht vor der Aufnahme schließt.

import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

interface Snapshot {
  tickets: { id: string }[];
}

interface TestApi {
  state(): { snapshot: Snapshot | null; error: string | null } | undefined;
  boardOpen(): boolean;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function stateDir(): string {
  const dir = process.env.HEDDLE_VIDEO_STATE;
  if (!dir) throw new Error("HEDDLE_VIDEO_STATE fehlt");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function signal(name: string): void {
  fs.writeFileSync(path.join(stateDir(), name), "1");
}

async function waitFor(
  what: string,
  check: () => boolean,
  timeoutMs = 30_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(intervalMs);
  }
  throw new Error(`Zeitüberschreitung: ${what}`);
}

async function waitForSignal(name: string, timeoutMs = 180_000): Promise<void> {
  const file = path.join(stateDir(), name);
  const abort = path.join(stateDir(), "abort");
  await waitFor(
    `Signal ${name}`,
    () => fs.existsSync(file) || fs.existsSync(abort),
    timeoutMs,
    150,
  );
  if (!fs.existsSync(file)) throw new Error(`Aufnahme abgebrochen (${name})`);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("thilob97.heddle-vscode");
  if (!extension) throw new Error("Erweiterung thilob97.heddle-vscode nicht gefunden");
  const api = (await extension.activate()) as TestApi | undefined;
  if (!api) throw new Error("activate lieferte keine Test-API");

  await waitFor("sieben Demo-Tickets", () => api.state()?.snapshot?.tickets.length === 7, 45_000);
  const state = api.state();
  if (!state || state.error) throw new Error(`Zustand fehlerhaft: ${state?.error ?? "leer"}`);

  signal("boot");
  await delay(600);

  // Board im Vordergrund; die Seitenleiste bleibt für die Aufnahme zu.
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await vscode.commands.executeCommand("heddle.openBoard");
  await waitFor("Board-Panel", () => api.boardOpen());
  await delay(1_200);
  signal("ready-board");

  await waitForSignal("v1-done");
  await waitForSignal("v2-done");

  // Für das neue Ticket wieder das Board nach vorn holen.
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await vscode.commands.executeCommand("heddle.openBoard");
  await delay(800);
  signal("ready-v3-board");

  await waitForSignal("v3-created");
  // Ticket-Panel des neuen Tickets schließen und Board plus Seitenleiste
  // zeigen, damit das Ticket in beiden Ansichten sichtbar wird.
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await vscode.commands.executeCommand("heddle.openBoard");
  await vscode.commands.executeCommand("workbench.view.extension.heddle");
  await delay(1_200);
  signal("ready-v3-board-again");

  await waitForSignal("v3-done");
}
