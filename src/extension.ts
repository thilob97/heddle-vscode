// Aktivierung: Ausgabekanal, Statusleiste, Binary-Suche, Zustand, TreeViews
// und alle Befehle. Die Panels liegen in eigenen Modulen.

import * as vscode from "vscode";

import * as actions from "./actions";
import { resolveBinary } from "./binary";
import { BoardPanel, showBoard } from "./boardPanel";
import { Heddle } from "./cli";
import type { HeddleDeps } from "./deps";
import { filtersDescription } from "./filters";
import { InboxProvider } from "./inboxView";
import { NewTicketPanel, showNewTicket } from "./newTicketPanel";
import { HeddleState } from "./state";
import { TicketPanel, disposeTicketPanel, showTicket } from "./ticketPanel";
import { TicketsProvider } from "./ticketsView";
import type { InboxEntry } from "./types";

const INSTALL_URL = "https://github.com/thilob97/heddle#installation";
const LOG_LIMIT = 2000;

let state: HeddleState | undefined;
let status: vscode.StatusBarItem | undefined;
let warnedMissingBinary = false;
let lastTicketId = "";
let testApi: HeddleTestApi | undefined;

/**
 * Nur im Testmodus (`ExtensionMode.Test`) von `activate` zurückgegeben.
 * Die Integrationstests brauchen Einblick in Zustand, Anbieter und Panels,
 * weil die VS-Code-API keine TreeView-Inhalte oder Webview-Nachrichten von
 * außen zugänglich macht.
 */
export interface HeddleTestApi {
  readonly state: () => HeddleState | undefined;
  readonly inbox: () => InboxProvider | null;
  readonly tickets: () => TicketsProvider | null;
  readonly outputLines: () => readonly string[];
  readonly ticketPanel: () => { id: string; review: boolean; loaded: boolean } | null;
  readonly boardOpen: () => boolean;
  readonly newTicketOpen: () => boolean;
  readonly dispatchTicket: (message: unknown) => Promise<void>;
  readonly dispatchBoard: (message: unknown) => Promise<void>;
  readonly dispatchNewTicket: (message: unknown) => Promise<void>;
}


function updateStatus(): void {
  if (!status) return;
  if (!state || state.error) {
    status.text = "$(warning) Heddle";
    status.command = "heddle.showOutput";
    status.tooltip = state?.error ? `heddle: ${state.error}` : "heddle wurde nicht gefunden.";
    return;
  }
  const snapshot = state.snapshot;
  status.text = "$(checklist) Heddle";
  status.command = "heddle.openBoard";
  status.tooltip = snapshot ? `heddle ${snapshot.version} · ${snapshot.home}` : "Heddle";
}

async function selectBinary(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: "heddle wählen",
  });
  if (!picked?.length) return;
  await vscode.workspace
    .getConfiguration("heddle")
    .update("binary", picked[0].fsPath, vscode.ConfigurationTarget.Global);
  const reload = await vscode.window.showInformationMessage(
    "Fenster neu laden, damit der neue Pfad gilt.",
    "Neu laden",
  );
  if (reload === "Neu laden") {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

async function warnMissingBinary(): Promise<void> {
  if (warnedMissingBinary) return;
  warnedMissingBinary = true;
  const choice = await vscode.window.showWarningMessage(
    "heddle wurde nicht gefunden. Ohne die CLI kann die Erweiterung keine Tickets lesen.",
    "Pfad wählen",
    "Installation",
  );
  if (choice === "Pfad wählen") {
    await selectBinary();
  } else if (choice === "Installation") {
    await vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL));
  }
}

function registerBaseCommands(output: vscode.OutputChannel, context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("heddle.showOutput", () => output.show(true)),
    vscode.commands.registerCommand("heddle.selectBinary", () => selectBinary()),
    vscode.commands.registerCommand("heddle.refresh", async () => {
      if (state) {
        await state.reloadHome();
        return;
      }
      await warnMissingBinary();
    }),
  );
}

/** TreeItem aus dem Kontextmenü, ein String oder ein Befehlsargument. */
function ticketIdOf(arg: unknown): string {
  if (typeof arg === "string") return arg.trim();
  if (arg && typeof arg === "object") {
    const record = arg as Record<string, unknown>;
    if (typeof record.ticketId === "string") return record.ticketId;
    const entry = record.entry as { ticket?: unknown } | undefined;
    if (entry && typeof entry.ticket === "string") return entry.ticket;
  }
  return "";
}

function inboxEntryOf(arg: unknown): InboxEntry | null {
  if (!arg || typeof arg !== "object") return null;
  const entry = (arg as Record<string, unknown>).entry;
  if (entry && typeof entry === "object") return entry as InboxEntry;
  return null;
}

interface OpenOptions {
  review?: boolean;
  focusCard?: string;
}

function openOptionsOf(arg: unknown): OpenOptions {
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return {};
  const record = arg as Record<string, unknown>;
  const focus = typeof record.focusCard === "string" ? record.focusCard : "";
  return { review: record.review === true, focusCard: focus || undefined };
}

function openSelected(deps: HeddleDeps, id: string, opts: OpenOptions): void {
  lastTicketId = id;
  showTicket(deps, id, opts);
}

async function pickTicket(
  rows: { id: string; title: string; description: string }[],
): Promise<string | null> {
  const picked = await vscode.window.showQuickPick(
    rows.map((row) => ({ label: `${row.id} · ${row.title}`, description: row.description, id: row.id })),
    { title: "Ticket öffnen", placeHolder: "Ticket wählen", matchOnDescription: true },
  );
  return picked?.id ?? null;
}

function registerCommands(
  deps: HeddleDeps,
  views: { inbox: vscode.TreeView<vscode.TreeItem>; tickets: vscode.TreeView<vscode.TreeItem> },
  inbox: InboxProvider,
  tickets: TicketsProvider,
): void {
  const { context } = deps;
  const register = (command: string, handler: (...args: unknown[]) => unknown): void => {
    context.subscriptions.push(vscode.commands.registerCommand(command, handler));
  };

  const refreshViews = (): void => {
    inbox.refresh();
    tickets.refresh();
    const snapshot = deps.state.snapshot;
    const count = inbox.count;
    views.inbox.badge = count > 0 ? { value: count, tooltip: `${count} im Posteingang` } : undefined;
    views.inbox.message = inbox.message;
    views.tickets.description = filtersDescription(deps.state.filters);
    views.tickets.message =
      deps.state.error && !snapshot ? deps.state.error : undefined;
    updateStatus();
  };
  refreshViews();
  context.subscriptions.push(deps.state.onDidChange(refreshViews));

  register("heddle.openBoard", () => showBoard(deps));

  register("heddle.newTicket", () => showNewTicket(deps));

  register("heddle.openTicket", (arg?: unknown, opts?: unknown) => {
    let id = ticketIdOf(arg);
    const options = openOptionsOf(opts);
    const run = async (): Promise<void> => {
      if (!id) {
        const rows = (deps.state.snapshot?.tickets ?? [])
          .filter((ticket) => ticket.status !== "done" && ticket.status !== "dropped")
          .map((ticket) => ({
            id: ticket.id,
            title: ticket.title,
            description: [ticket.status, ticket.assignee ?? "", ticket.repo ?? ""]
              .filter(Boolean)
              .join(" · "),
          }));
        const picked = await pickTicket(rows);
        if (!picked) return;
        id = picked;
      }
      openSelected(deps, id, options);
    };
    void run();
  });

  register("heddle.reviewTicket", (arg?: unknown) => {
    const run = async (): Promise<void> => {
      const entry = inboxEntryOf(arg);
      const id = entry ? String(entry.ticket ?? "") : ticketIdOf(arg);
      if (id) {
        const focusCard = entry ? String(entry.proposal ?? "") : "";
        openSelected(deps, id, { review: true, focusCard: focusCard || undefined });
        return;
      }
      const rows = (deps.state.snapshot?.tickets ?? [])
        .filter((ticket) => ticket.status === "review")
        .map((ticket) => ({
          id: ticket.id,
          title: ticket.title,
          description: [ticket.assignee ?? "", ticket.repo ?? ""].filter(Boolean).join(" · "),
        }));
      const picked = await pickTicket(rows);
      if (picked) openSelected(deps, picked, { review: true });
    };
    void run();
  });

  register("heddle.filterTickets", () => actions.pickFilters(deps));
  register("heddle.clearFilters", () => actions.clearFilters(deps));

  const withId =
    (run: (id: string) => Promise<void>) =>
    (arg?: unknown): void => {
      const id = ticketIdOf(arg) || lastTicketId;
      if (!id) return;
      void run(id);
    };

  register("heddle.acceptTicket", withId((id) => actions.acceptTicket(deps, id)));
  register("heddle.rejectTicket", withId((id) => actions.rejectTicket(deps, id)));
  register("heddle.dropTicket", withId((id) => actions.dropTicket(deps, id)));
  register("heddle.verifyTicket", withId((id) => actions.verifyTicket(deps, id)));
  register("heddle.dispatchTicket", withId((id) => actions.dispatchTicket(deps, id)));
  register("heddle.wakeAgent", withId((id) => actions.wakeTicket(deps, id)));
  register("heddle.openWorktree", withId((id) => actions.openWorktree(deps, id)));
  register("heddle.openRepo", withId((id) => actions.openRepo(deps, id)));

  register("heddle.inboxDecideAccept", (arg?: unknown) =>
    actions.inboxDecision(deps, inboxEntryOf(arg), true),
  );
  register("heddle.inboxDecideReject", (arg?: unknown) =>
    actions.inboxDecision(deps, inboxEntryOf(arg), false),
  );
  register("heddle.inboxLessonAccept", (arg?: unknown) =>
    actions.inboxLesson(deps, inboxEntryOf(arg), true),
  );
  register("heddle.inboxLessonReject", (arg?: unknown) =>
    actions.inboxLesson(deps, inboxEntryOf(arg), false),
  );
  register("heddle.inboxRetry", (arg?: unknown) => actions.inboxRetry(deps, inboxEntryOf(arg)));
}

export function activate(context: vscode.ExtensionContext): HeddleTestApi | undefined {
  const output = vscode.window.createOutputChannel("Heddle");
  context.subscriptions.push(output);
  const lines: string[] = [];
  const log = {
    appendLine(line: string): void {
      lines.push(line);
      if (lines.length > LOG_LIMIT) lines.shift();
      output.appendLine(line);
    },
  };
  let activeInbox: InboxProvider | null = null;
  let activeTickets: TicketsProvider | null = null;
  const bridge = (): HeddleTestApi => ({
    state: () => state,
    inbox: () => activeInbox,
    tickets: () => activeTickets,
    outputLines: () => lines,
    ticketPanel: () => TicketPanel.openTicket,
    boardOpen: () => BoardPanel.isOpen,
    newTicketOpen: () => NewTicketPanel.isOpen,
    dispatchTicket: (message) => TicketPanel.dispatch(message),
    dispatchBoard: (message) => BoardPanel.dispatch(message),
    dispatchNewTicket: (message) => NewTicketPanel.dispatch(message),
  });

  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = "$(checklist) Heddle";
  status.tooltip = "Heddle";
  status.command = "heddle.openBoard";
  status.show();
  context.subscriptions.push(status);

  registerBaseCommands(output, context);

  const binary = resolveBinary(vscode.workspace.getConfiguration("heddle").get<string>("binary", ""));
  if (!binary) {
    const inbox = new InboxProvider(null);
    const tickets = new TicketsProvider(null);
    const inboxView = vscode.window.createTreeView("heddle.inbox", {
      treeDataProvider: inbox,
      showCollapseAll: true,
    });
    const ticketsView = vscode.window.createTreeView("heddle.tickets", {
      treeDataProvider: tickets,
      showCollapseAll: true,
    });
    context.subscriptions.push(inboxView, ticketsView);
    activeInbox = inbox;
    activeTickets = tickets;
    updateStatus();
    void warnMissingBinary();
    testApi = bridge();
    return context.extensionMode === vscode.ExtensionMode.Test ? testApi : undefined;
  }

  const cli = new Heddle(binary, log);
  state = new HeddleState(cli, context);
  context.subscriptions.push(state);
  const deps: HeddleDeps = { context, state, heddle: cli };

  const inbox = new InboxProvider(state);
  const tickets = new TicketsProvider(state);
  const inboxView = vscode.window.createTreeView("heddle.inbox", {
    treeDataProvider: inbox,
    showCollapseAll: true,
  });
  const ticketsView = vscode.window.createTreeView("heddle.tickets", {
    treeDataProvider: tickets,
    showCollapseAll: true,
  });
  context.subscriptions.push(inboxView, ticketsView);
  activeInbox = inbox;
  activeTickets = tickets;

  registerCommands(deps, { inbox: inboxView, tickets: ticketsView }, inbox, tickets);
  updateStatus();

  void state.start().catch((error: unknown) => {
    log.appendLine(error instanceof Error ? error.message : String(error));
    updateStatus();
  });

  testApi = bridge();
  return context.extensionMode === vscode.ExtensionMode.Test ? testApi : undefined;
}

export function deactivate(): void {
  disposeTicketPanel();
  state?.dispose();
  state = undefined;
  status = undefined;
  testApi = undefined;
}
