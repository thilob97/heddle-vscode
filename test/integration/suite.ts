// Integrationstests im echten VS Code Extension Host. Der Runner
// (run.ts) hat bereits ein Wegwerf-HEDDLE_HOME geseedet und die Einstellungen
// im Test-Workspace geschrieben.

import * as assert from "node:assert/strict";
import * as fs from "node:fs";

import * as vscode from "vscode";

import { heddleJson, runHeddle } from "./heddle";

interface SnapshotTicket {
  id: string;
  title: string;
  status: string;
  repo?: string | null;
  comment_count?: number;
  last_comment?: { text: string } | null;
}

interface Snapshot {
  tickets: SnapshotTicket[];
  inbox: { kind: string; ticket?: string; proposal?: string }[];
  home: string;
  version: string;
}

interface LoadedTicket {
  ticket: SnapshotTicket & { comments?: { text: string }[] };
}

interface TestState {
  snapshot: Snapshot | null;
  error: string | null;
  home: string;
  version: string;
  loadTicket(id: string): Promise<LoadedTicket>;
}

interface Provider {
  getChildren(element?: vscode.TreeItem): vscode.TreeItem[];
  onDidChangeTreeData: vscode.Event<unknown>;
}

interface TestApi {
  state(): TestState | undefined;
  inbox(): Provider | null;
  tickets(): Provider | null;
  outputLines(): readonly string[];
  ticketPanel(): { id: string; review: boolean; loaded: boolean } | null;
  boardOpen(): boolean;
  newTicketOpen(): boolean;
  dispatchTicket(message: unknown): Promise<void>;
  dispatchBoard(message: unknown): Promise<void>;
  dispatchNewTicket(message: unknown): Promise<void>;
}

const tests: { name: string; fn: () => Promise<void> }[] = [];
function test(name: string, fn: () => Promise<void>): void {
  tests.push({ name, fn });
}

let api: TestApi;
let binary = "";
let repo = "";
let env: NodeJS.ProcessEnv = process.env;
const notifications: string[] = [];
let notificationsSpied = false;
let restoreNotifications: (() => void) | undefined;

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function waitFor<T>(
  what: string,
  check: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs = 20_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  const suffix = lastError ? ` (${String(lastError)})` : "";
  throw new Error(`Zeitüberschreitung: ${what}${suffix}`);
}

function labelOf(item: vscode.TreeItem): string {
  return typeof item.label === "string" ? item.label : item.label?.label ?? "";
}

function webviewTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview);
}

function tabViewType(tab: vscode.Tab): string {
  return tab.input instanceof vscode.TabInputWebview ? tab.input.viewType : "";
}

function hasPanel(viewType: string): boolean {
  return webviewTabs().some((tab) => tabViewType(tab).includes(viewType));
}

function errorLogLines(): string[] {
  return api
    .outputLines()
    .filter(
      (line) =>
        !line.startsWith("$ ") &&
        line !== "exit 0" &&
        /(?:fehl|Fehler|error|nicht gefunden|Zeitlimit|exit [1-9])/i.test(line),
    );
}

function assertClean(): void {
  assert.deepEqual(errorLogLines(), [], `Fehlerzeilen im Heddle-Ausgabekanal`);
  assert.deepEqual(notifications, [], `Fehlermeldungen im Fenster`);
}

function snapshot(): TestState {
  const state = api.state();
  assert.ok(state, "HeddleState fehlt");
  return state;
}

function ticketById(id: string): SnapshotTicket {
  const ticket = snapshot().snapshot?.tickets.find((entry) => entry.id === id);
  assert.ok(ticket, `Ticket ${id} fehlt im Snapshot`);
  return ticket;
}

function group(provider: Provider, startsWith: string): vscode.TreeItem {
  const item = provider.getChildren().find((entry) => labelOf(entry).startsWith(startsWith));
  assert.ok(item, `Gruppe „${startsWith}“ fehlt`);
  return item;
}

function childLabels(provider: Provider, parent: vscode.TreeItem): string[] {
  return provider.getChildren(parent).map(labelOf);
}

async function cliJson<T>(args: string[]): Promise<T> {
  return heddleJson<T>(binary, args, { env, cwd: repo });
}

// ---------- Tests ----------

test("Aktivierung lädt das geseedete Home fehlerfrei", async () => {
  const state = await waitFor("Snapshot mit drei Tickets", () => {
    const candidate = api.state();
    return candidate?.snapshot?.tickets.length === 3 ? candidate : undefined;
  });
  assert.equal(state.error, null);
  assert.match(state.version, /^heddle /);
  assert.equal(fs.realpathSync(state.home), fs.realpathSync(process.env.HEDDLE_HOME ?? ""));
  const ids = state.snapshot?.tickets.map((ticket) => ticket.id).sort();
  assert.deepEqual(ids, ["T-1", "T-2", "T-3"]);
  assert.equal(ticketById("T-1").status, "review");
  assert.equal(ticketById("T-2").status, "doing");
  assert.equal(ticketById("T-3").status, "draft");
  assert.equal(state.snapshot?.inbox.length, 3);
  assert.ok(
    api.outputLines().some((line) => line.startsWith("$ heddle list --json")),
    "CLI-Aufruf fehlt im Ausgabekanal",
  );
});

test("Posteingang und Tickets zeigen die erwarteten Gruppen und Einträge", async () => {
  const inbox = api.inbox();
  const tickets = api.tickets();
  assert.ok(inbox && tickets);

  assert.deepEqual(
    inbox.getChildren().map(labelOf),
    ["Prüfung (1)", "Frage (1)", "Entscheidung (1)"],
  );
  const reviewItems = inbox.getChildren(group(inbox, "Prüfung"));
  assert.equal(reviewItems.length, 1);
  assert.equal(reviewItems[0]?.contextValue, "heddle.inbox.review");
  assert.match(labelOf(reviewItems[0]!), /^T-1 · /);

  const questionItems = inbox.getChildren(group(inbox, "Frage"));
  assert.equal(questionItems[0]?.contextValue, "heddle.inbox.question");
  assert.match(labelOf(questionItems[0]!), /^T-2 · /);

  const decisionItems = inbox.getChildren(group(inbox, "Entscheidung"));
  assert.equal(decisionItems[0]?.contextValue, "heddle.inbox.decision");
  assert.equal(decisionItems[0]?.id, "inbox.decision:T-1:D1");

  assert.deepEqual(
    tickets.getChildren().map((item) => item.id),
    [
      "tickets.group.draft",
      "tickets.group.todo",
      "tickets.group.doing",
      "tickets.group.review",
      "tickets.group.done",
    ],
  );
  assert.deepEqual(childLabels(tickets, group(tickets, "Entwurf")), ["T-3 · Entwurf-Test"]);
  assert.deepEqual(childLabels(tickets, group(tickets, "In Arbeit")), ["T-2 · Frage-Test"]);
  assert.deepEqual(childLabels(tickets, group(tickets, "Prüfung")), ["T-1 · Review-Test"]);

  const reviewTickets = tickets.getChildren(group(tickets, "Prüfung"));
  assert.equal(reviewTickets[0]?.contextValue, "heddle.ticket.review");
  assert.match(String(reviewTickets[0]?.tooltip), /Review-Test/);
  assertClean();
});

test("Board, Ticket und Neues Ticket öffnen als Webview-Panels", async () => {
  await vscode.commands.executeCommand("heddle.openBoard");
  await waitFor("Board-Panel", () => hasPanel("heddle.board"));
  assert.equal(api.boardOpen(), true);

  await vscode.commands.executeCommand("heddle.openTicket", "T-1");
  await waitFor("Ticket-Panel T-1", () => {
    const panel = api.ticketPanel();
    return panel?.id === "T-1" && panel.loaded;
  });
  const ticketPanel = await waitFor("Ticket-Titel T-1", () =>
    webviewTabs().find(
      (tab) => tabViewType(tab).includes("heddle.ticket") && tab.label.includes("T-1"),
    ),
  );
  assert.match(ticketPanel.label, /T-1/);

  await vscode.commands.executeCommand("heddle.newTicket");
  await waitFor("Neues-Ticket-Panel", () => hasPanel("heddle.newTicket") && api.newTicketOpen());
  assertClean();
});

test("Kommentar und Status über das Ticket-Panel schreiben in die Datenbank", async () => {
  await vscode.commands.executeCommand("heddle.openTicket", "T-2");
  await waitFor("Ticket-Panel T-2", () => {
    const panel = api.ticketPanel();
    return panel?.id === "T-2" && panel.loaded;
  });

  const comment = "Kommentar aus dem Integrationstest";
  await api.dispatchTicket({ type: "comment", text: comment, noWake: true });
  const shown = await waitFor("Kommentar in heddle show", async () => {
    const ticket = await cliJson<{ comments: { text: string }[] }>(["show", "T-2", "--json"]);
    return ticket.comments.at(-1)?.text === comment ? ticket : undefined;
  });
  assert.equal(shown.comments.at(-1)?.text, comment);

  const updated = await waitFor("Kommentar im Snapshot", () => {
    const ticket = snapshot().snapshot?.tickets.find((entry) => entry.id === "T-2");
    return ticket?.last_comment?.text === comment ? ticket : undefined;
  });
  assert.ok((updated.comment_count ?? 0) >= 2);

  const tickets = api.tickets();
  assert.ok(tickets);
  assert.ok(
    String(tickets.getChildren(group(tickets, "In Arbeit"))[0]?.tooltip).includes(comment),
    "Aktualisierter Kommentar fehlt im TreeView-Tooltip",
  );

  await api.dispatchTicket({ type: "setStatus", status: "review" });
  const list = await waitFor("Status review in heddle list", async () => {
    const rows = await cliJson<{ id: string; status: string }[]>(["list", "--json"]);
    return rows.find((row) => row.id === "T-2")?.status === "review" ? rows : undefined;
  });
  assert.equal(list.find((row) => row.id === "T-2")?.status, "review");

  await waitFor("T-2 unter Prüfung", () =>
    childLabels(tickets, group(tickets, "Prüfung")).includes("T-2 · Frage-Test"),
  );
  assertClean();
});

test("Neues Ticket aus dem Panel legt ein Ticket an und öffnet es", async () => {
  if (!api.newTicketOpen()) {
    await vscode.commands.executeCommand("heddle.newTicket");
    await waitFor("Neues-Ticket-Panel", () => hasPanel("heddle.newTicket") && api.newTicketOpen());
  }
  const sentence = "Drittes Ticket aus dem Panel";
  await api.dispatchNewTicket({
    type: "create",
    repo,
    sentence,
    template: "",
    issue: null,
    wake: false,
  });

  const created = await waitFor("neues Ticket in der Datenbank", async () => {
    const rows = await cliJson<{ id: string; title: string; status: string }[]>(["list", "--json"]);
    return rows.find((row) => row.title === sentence);
  });
  assert.equal(created.status, "draft");
  await waitFor("Wachstum im Snapshot", () =>
    snapshot().snapshot?.tickets.length === 4,
  );

  const tickets = api.tickets();
  assert.ok(tickets);
  await waitFor("neues Ticket im Entwurf", async () => {
    const labels = childLabels(tickets, group(tickets, "Entwurf"));
    return labels.some((label) => label.startsWith(`${created.id} · `));
  });
  await waitFor("Panel des neuen Tickets", () => {
    const panel = api.ticketPanel();
    return panel?.id === created.id && panel.loaded;
  });
  assertClean();
});

test("Externer heddle comment aktualisiert die Ansichten über den Watcher", async () => {
  assert.ok(api.tickets());
  let changes = 0;
  const subscription = api.tickets()!.onDidChangeTreeData(() => {
    changes += 1;
  });
  try {
    const before = ticketById("T-3").comment_count ?? 0;
    const comment = "Externer Watcher-Kommentar";
    const result = await runHeddle(binary, ["comment", "T-3", "--from=ada", "--", comment], {
      env,
      cwd: repo,
    });
    assert.equal(result.code, 0, result.stderr);

    await waitFor(
      "Watcher-Refresh im Snapshot",
      () => (ticketById("T-3").comment_count ?? 0) > before,
      20_000,
    );
    assert.ok(changes > 0, "onDidChangeTreeData blieb aus");

    const tickets = api.tickets()!;
    const item = tickets
      .getChildren(group(tickets, "Entwurf"))
      .find((entry) => entry.id === "ticket.T-3");
    assert.ok(item, "T-3 fehlt im Entwurf");
    assert.ok(String(item.tooltip).includes(comment), "Watcher-Kommentar fehlt im Tooltip");
  } finally {
    subscription.dispose();
  }
  assertClean();
});

// ---------- Harness ----------

function spyNotifications(): void {
  const target = vscode.window as unknown as Record<string, unknown>;
  const originalError = target.showErrorMessage;
  const originalWarning = target.showWarningMessage;
  try {
    target.showErrorMessage = (message: string) => {
      notifications.push(`error: ${String(message)}`);
      return Promise.resolve(undefined);
    };
    target.showWarningMessage = (message: string) => {
      notifications.push(`warning: ${String(message)}`);
      return Promise.resolve(undefined);
    };
    notificationsSpied = target.showErrorMessage !== originalError;
    restoreNotifications = () => {
      target.showErrorMessage = originalError;
      target.showWarningMessage = originalWarning;
    };
  } catch {
    notificationsSpied = false;
  }
}

async function closeEditors(): Promise<void> {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      try {
        await vscode.window.tabGroups.close(tab);
      } catch {
        // Ein bereits geschlossener Tab ist kein Testfehler.
      }
    }
  }
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("thilob97.heddle-vscode");
  assert.ok(extension, "Erweiterung thilob97.heddle-vscode nicht gefunden");
  const exports = await extension.activate();
  assert.ok(exports, "activate lieferte keine Test-API (ExtensionMode.Test?)");
  api = exports as TestApi;

  binary = process.env.HEDDLE_TEST_BINARY ?? "";
  repo = process.env.HEDDLE_TEST_REPO ?? "";
  assert.ok(fs.existsSync(binary), `HEDDLE_TEST_BINARY fehlt: ${binary}`);
  assert.ok(fs.existsSync(repo), `HEDDLE_TEST_REPO fehlt: ${repo}`);
  env = {
    ...process.env,
    HEDDLE_HOME: process.env.HEDDLE_HOME ?? "",
    HEDDLE_CONFIG: process.env.HEDDLE_CONFIG ?? "",
    HEDDLE_TEST_GUARD: "1",
  };

  spyNotifications();
  assert.ok(notificationsSpied, "Benachrichtigungen ließen sich nicht abfangen");

  const failures: { name: string; error: unknown }[] = [];
  for (const item of tests) {
    try {
      await item.fn();
      console.log(`ok - ${item.name}`);
    } catch (error) {
      failures.push({ name: item.name, error });
      console.error(`not ok - ${item.name}`);
      console.error(error instanceof Error ? (error.stack ?? error.message) : error);
      console.error(`Heddle-Ausgabe:\n${api.outputLines().slice(-25).join("\n")}`);
      console.error(`Benachrichtigungen: ${JSON.stringify(notifications)}`);
    }
  }

  restoreNotifications?.();
  await closeEditors();

  if (failures.length) {
    throw new Error(
      `${failures.length} Integrationstest(s) fehlgeschlagen: ` +
        failures.map((failure) => failure.name).join("; "),
    );
  }
  console.log(`\n${tests.length} Integrationstests grün`);
}
