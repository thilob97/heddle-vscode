// Treibt VS Code für die Screenshots: Seitenleiste, Board, Prüf-Ticket mit
// Änderungen und „Neues Ticket“. Nach jeder Ansicht wartet die Suite auf die
// Aufnahme des Runners (Datei-Handshake), damit das Fenster nicht vorher
// schließt. Der Runner steuert die eigentliche Aufnahme über CDP.

import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

interface Snapshot {
  tickets: { id: string }[];
}

interface TestApi {
  state(): { snapshot: Snapshot | null; error: string | null } | undefined;
  ticketPanel(): { id: string; loaded: boolean } | null;
  boardOpen(): boolean;
  newTicketOpen(): boolean;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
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

async function stage(name: string): Promise<void> {
  const dir = process.env.HEDDLE_SHOT_STATE;
  if (!dir) throw new Error("HEDDLE_SHOT_STATE fehlt");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `ready-${name}`), "1");
  const done = path.join(dir, `done-${name}`);
  const abort = path.join(dir, "abort");
  await waitFor(`Aufnahme ${name}`, () => fs.existsSync(done) || fs.existsSync(abort), 90_000);
  if (!fs.existsSync(done)) throw new Error(`Aufnahme ${name} abgebrochen`);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("thilob97.heddle-vscode");
  if (!extension) throw new Error("Erweiterung thilob97.heddle-vscode nicht gefunden");
  const api = (await extension.activate()) as TestApi | undefined;
  if (!api) throw new Error("activate lieferte keine Test-API");

  await waitFor(
    "sieben Demo-Tickets",
    () => api.state()?.snapshot?.tickets.length === 7,
    45_000,
  );
  const state = api.state();
  if (!state || state.error) throw new Error(`Zustand fehlerhaft: ${state?.error ?? "leer"}`);

  const stateDir = process.env.HEDDLE_SHOT_STATE;
  if (!stateDir) throw new Error("HEDDLE_SHOT_STATE fehlt");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "boot"), "1");
  await delay(600);

  await vscode.commands.executeCommand("workbench.view.extension.heddle");
  await vscode.commands.executeCommand("heddle.inbox.focus");
  await waitFor(
    "Layout für die Seitenleiste",
    () => fs.existsSync(path.join(stateDir, "layout")),
    30_000,
  );
  for (let i = 0; i < 4; i += 1) {
    await vscode.commands.executeCommand("workbench.action.increaseViewSize");
  }
  await vscode.commands.executeCommand("heddle.refresh");
  await delay(1_200);
  await stage("sidebar");

  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await vscode.commands.executeCommand("heddle.openBoard");
  await waitFor("Board-Panel", () => api.boardOpen());
  await delay(1600);
  await stage("board");

  await vscode.commands.executeCommand("heddle.openTicket", "T-1");
  await waitFor("Ticket-Panel T-1", () => {
    const panel = api.ticketPanel();
    return panel?.id === "T-1" && panel.loaded;
  });
  await delay(2600);
  await stage("ticket-review");

  await vscode.commands.executeCommand("heddle.newTicket");
  await waitFor("Neues-Ticket-Panel", () => api.newTicketOpen());
  await delay(1200);
  await stage("new-ticket");
}
