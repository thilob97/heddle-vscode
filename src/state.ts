// Zustand der Erweiterung: Snapshot, Filter, gesehener HEAD, Schreibschlange,
// Watcher und Rückfall-Prüfung. Alle Daten kommen über die CLI.

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

import { Heddle, HeddleError } from "./cli";
import type { Filters } from "./model";
import type {
  ConfigValue,
  EventRow,
  InboxEntry,
  Roster,
  Ticket,
  TicketEntry,
} from "./types";

export interface Snapshot {
  tickets: TicketEntry[];
  inbox: InboxEntry[];
  roster: Roster;
  events: EventRow[];
  home: string;
  version: string;
  loadedAt: number;
}

export interface TicketLoad {
  ticket: Ticket;
  events: EventRow[];
  loadedAt: number;
}

export const EMPTY_ROSTER: Roster = Object.freeze({
  team: "",
  agents: [],
  blueprints: [],
  teams: [],
  fabrics: [],
});

const FILTERS_KEY = "heddle.filters";
const SEEN_KEY = "heddle.seenHead";
const DEBOUNCE_MS = 400;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

function normalizeFilters(raw: Partial<Filters> | undefined): Filters {
  return {
    fabric: typeof raw?.fabric === "string" ? raw.fabric : "",
    team: typeof raw?.team === "string" ? raw.team : "",
    repo: typeof raw?.repo === "string" ? raw.repo : "",
    search: typeof raw?.search === "string" ? raw.search : "",
    includeDropped: raw?.includeDropped === true,
  };
}

export class HeddleState implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange: vscode.Event<void> = this.changed.event;

  private snapshotValue: Snapshot | null = null;
  private errorValue: string | null = null;
  private homeValue = "";
  private versionValue = "";
  private eventsSupportedValue = false;
  private eventsProbed = false;
  private warnedEventsFailure = false;
  private filtersValue: Filters;
  private seenValue: Record<string, string>;
  private readonly ticketCache = new Map<string, TicketLoad>();

  private started = false;
  private starting: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private dirty = false;
  private disposed = false;

  private writing = 0;
  private writeIdle: Promise<void> = Promise.resolve();
  private writeIdleRelease: (() => void) | null = null;
  private writeTail: Promise<void> = Promise.resolve();

  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private lastStat = "";

  constructor(
    private readonly cli: Heddle,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.filtersValue = normalizeFilters(context.workspaceState.get<Partial<Filters>>(FILTERS_KEY));
    this.seenValue = context.workspaceState.get<Record<string, string>>(SEEN_KEY) ?? {};
  }

  get snapshot(): Snapshot | null {
    return this.snapshotValue;
  }

  get error(): string | null {
    return this.errorValue;
  }

  get filters(): Filters {
    return this.filtersValue;
  }

  get home(): string {
    return this.homeValue;
  }

  get version(): string {
    return this.versionValue;
  }

  get eventsSupported(): boolean {
    return this.eventsSupportedValue;
  }

  start(): Promise<void> {
    if (this.started) return Promise.resolve();
    if (!this.starting) {
      this.starting = this.doStart().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  private async doStart(): Promise<void> {
    this.started = true;
    try {
      await this.readIdentity();
      await this.probeEvents();
      await this.refresh();
      this.armWatch();
    } catch (error) {
      this.started = false;
      throw error;
    }
  }

  /** `heddle.refresh`: Einstellungen neu lesen, Heimat neu setzen, Watcher neu armen. */
  async reloadHome(): Promise<void> {
    await this.readIdentity();
    if (!this.homeValue) {
      this.started = false;
      await this.start();
      return;
    }
    await this.refresh();
    this.armWatch();
  }

  private async readIdentity(): Promise<void> {
    try {
      const payload = await this.cli.json<{ values?: ConfigValue[] }>(["config", "show", "--json"]);
      const values = Array.isArray(payload?.values) ? payload.values : [];
      const home = values.find((value) => value?.key === "home")?.value;
      this.homeValue = typeof home === "string" ? home : "";
    } catch (error) {
      this.cli.log.appendLine(`config show: ${errorText(error)}`);
    }
    try {
      const result = await this.cli.run(["version"]);
      this.versionValue = result.stdout.trim();
    } catch (error) {
      this.cli.log.appendLine(`version: ${errorText(error)}`);
    }
  }

  private async probeEvents(): Promise<void> {
    if (this.eventsProbed) return;
    this.eventsProbed = true;
    try {
      await this.cli.json<EventRow[]>(["events", "--json", "--limit", "1"]);
      this.eventsSupportedValue = true;
    } catch (error) {
      this.eventsSupportedValue = true;
      if (
        error instanceof HeddleError &&
        error.code === 2 &&
        /unbekannter Befehl|ungültige Auswahl/.test(error.stderr)
      ) {
        this.eventsSupportedValue = false;
        void this.warnOldCli();
      }
    }
  }

  private async warnOldCli(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      "heddle ist zu alt für Verlauf und entschiedene Karten (`events` fehlt). Bitte heddle aktualisieren.",
      "Installation",
      "Ausgabe",
    );
    if (choice === "Installation") {
      await vscode.env.openExternal(vscode.Uri.parse("https://github.com/thilob97/heddle#installation"));
    } else if (choice === "Ausgabe") {
      await vscode.commands.executeCommand("heddle.showOutput");
    }
  }

  /** Liest den Snapshot; parallele Aufrufe setzen `dirty` und wiederholen einmal. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.refreshing) {
      this.dirty = true;
      return this.refreshing;
    }
    this.refreshing = this.runRefreshLoop().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async runRefreshLoop(): Promise<void> {
    do {
      this.dirty = false;
      await this.runRefresh();
    } while (this.dirty && !this.disposed);
  }

  private async runRefresh(): Promise<void> {
    while (this.writing > 0) await this.writeIdle;

    const list = this.cli.json<TicketEntry[]>(["list", "--json"]);
    const inbox = this.cli.json<InboxEntry[]>(["inbox", "--json"]);
    const roster = this.cli.json<Roster>(["roster", "--json"]);
    const events = this.eventsSupportedValue
      ? this.cli.json<EventRow[]>(["events", "--json", "--limit", "300"])
      : Promise.resolve<EventRow[]>([]);

    const [listResult, inboxResult, rosterResult, eventsResult] = await Promise.allSettled([
      list,
      inbox,
      roster,
      events,
    ]);

    if (listResult.status === "rejected" || inboxResult.status === "rejected") {
      const failure =
        listResult.status === "rejected"
          ? listResult.reason
          : inboxResult.status === "rejected"
            ? inboxResult.reason
            : null;
      this.errorValue = errorText(failure);
      this.cli.log.appendLine(`refresh: ${this.errorValue}`);
      this.changed.fire();
      return;
    }

    let rosterValue = EMPTY_ROSTER;
    if (rosterResult.status === "fulfilled") {
      rosterValue = this.rosterOf(rosterResult.value);
    } else {
      this.cli.log.appendLine(`roster: ${errorText(rosterResult.reason)}`);
    }

    let eventsValue: EventRow[] = [];
    if (eventsResult.status === "fulfilled" && Array.isArray(eventsResult.value)) {
      eventsValue = eventsResult.value;
    } else if (eventsResult.status === "rejected") {
      const message = errorText(eventsResult.reason);
      this.cli.log.appendLine(`events: ${message}`);
      if (!this.warnedEventsFailure) {
        this.warnedEventsFailure = true;
        void this.warnEventsFailure(message);
      }
    }

    this.snapshotValue = {
      tickets: Array.isArray(listResult.value) ? listResult.value : [],
      inbox: Array.isArray(inboxResult.value) ? inboxResult.value : [],
      roster: rosterValue,
      events: eventsValue,
      home: this.homeValue,
      version: this.versionValue,
      loadedAt: Date.now(),
    };
    this.errorValue = null;
    this.invalidateTickets();
    this.changed.fire();
  }

  private rosterOf(value: Roster | null | undefined): Roster {
    if (!value || typeof value !== "object") return EMPTY_ROSTER;
    return {
      team: typeof value.team === "string" ? value.team : "",
      agents: Array.isArray(value.agents) ? value.agents : [],
      blueprints: Array.isArray(value.blueprints) ? value.blueprints : [],
      teams: Array.isArray(value.teams) ? value.teams : [],
      fabrics: Array.isArray(value.fabrics) ? value.fabrics : [],
    };
  }

  private async warnEventsFailure(message: string): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      `Ereignisse konnten nicht gelesen werden: ${message}`,
      "Ausgabe",
    );
    if (choice === "Ausgabe") {
      await vscode.commands.executeCommand("heddle.showOutput");
    }
  }

  /** `show` plus `events` eines Tickets; Ergebnis bis zum nächsten Snapshot gecacht. */
  async loadTicket(id: string): Promise<TicketLoad> {
    const cached = this.ticketCache.get(id);
    if (cached) return cached;

    const ticketPromise = this.cli.json<Ticket>(["show", id, "--json"]);
    const eventsPromise = this.eventsSupportedValue
      ? this.cli.json<EventRow[]>(["events", id, "--json", "--limit", "300"])
      : Promise.resolve<EventRow[]>([]);
    const [ticketResult, eventsResult] = await Promise.allSettled([ticketPromise, eventsPromise]);
    if (ticketResult.status === "rejected") throw ticketResult.reason;

    let events: EventRow[] = [];
    if (eventsResult.status === "fulfilled" && Array.isArray(eventsResult.value)) {
      events = eventsResult.value;
    } else if (eventsResult.status === "rejected") {
      this.cli.log.appendLine(`events ${id}: ${errorText(eventsResult.reason)}`);
    }

    const loaded: TicketLoad = { ticket: ticketResult.value, events, loadedAt: Date.now() };
    this.ticketCache.set(id, loaded);
    return loaded;
  }

  invalidateTickets(): void {
    this.ticketCache.clear();
  }

  async setFilters(patch: Partial<Filters>): Promise<void> {
    this.filtersValue = normalizeFilters({ ...this.filtersValue, ...patch });
    await this.context.workspaceState.update(FILTERS_KEY, this.filtersValue);
    this.changed.fire();
  }

  getSeenHead(id: string): string {
    return this.seenValue[id] ?? "";
  }

  async markSeen(id: string, head: string): Promise<void> {
    if (!id || !head || this.seenValue[id] === head) return;
    this.seenValue = { ...this.seenValue, [id]: head };
    await this.context.workspaceState.update(SEEN_KEY, this.seenValue);
    this.changed.fire();
  }

  async clearSeen(id: string): Promise<void> {
    if (!(id in this.seenValue)) return;
    const next = { ...this.seenValue };
    delete next[id];
    this.seenValue = next;
    await this.context.workspaceState.update(SEEN_KEY, next);
    this.changed.fire();
  }

  /** Serialisiert Schreibaufrufe; nach Erfolg wird der Snapshot neu gelesen. */
  async enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.writeTail;
    const gate = deferred();
    this.writeTail = gate.promise;
    this.enterWrite();
    await previous;
    let value!: T;
    try {
      value = await fn();
    } finally {
      this.exitWrite();
      gate.resolve();
    }
    await this.refresh();
    return value;
  }

  private enterWrite(): void {
    if (this.writing === 0) {
      const idle = deferred();
      this.writeIdle = idle.promise;
      this.writeIdleRelease = idle.resolve;
    }
    this.writing += 1;
  }

  private exitWrite(): void {
    this.writing = Math.max(0, this.writing - 1);
    if (this.writing === 0) {
      this.writeIdleRelease?.();
      this.writeIdleRelease = null;
    }
  }

  private armWatch(): void {
    this.disarmWatch();
    if (this.disposed || !this.homeValue) return;

    try {
      this.watcher = fs.watch(this.homeValue, { persistent: false }, (_event, name) => {
        const file = name == null ? "" : String(name);
        if (
          !file ||
          file === "heddle.db" ||
          file === "heddle.db-wal" ||
          file === "heddle.db-shm"
        ) {
          this.scheduleRefresh();
        }
      });
      this.watcher.on("error", (error) => {
        this.cli.log.appendLine(`Watcher: ${errorText(error)}`);
      });
    } catch (error) {
      this.cli.log.appendLine(`Watcher: ${errorText(error)}`);
    }

    const configured = vscode.workspace.getConfiguration("heddle").get<number>("pollInterval", 5000);
    const interval = Math.max(1000, Number.isFinite(configured) ? configured : 5000);
    this.lastStat = this.statSignature();
    this.pollTimer = setInterval(() => {
      const next = this.statSignature();
      if (next !== this.lastStat) {
        this.lastStat = next;
        this.scheduleRefresh();
      }
    }, interval);
    this.pollTimer.unref?.();
  }

  private disarmWatch(): void {
    try {
      this.watcher?.close();
    } catch {
      // Ein bereits geschlossener Watcher ist kein Fehler.
    }
    this.watcher = null;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private scheduleRefresh(): void {
    if (this.disposed) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.refresh();
    }, DEBOUNCE_MS);
    this.debounceTimer.unref?.();
  }

  private statSignature(): string {
    if (!this.homeValue) return "-";
    const parts: string[] = [];
    for (const name of ["heddle.db", "heddle.db-wal"]) {
      try {
        const stat = fs.statSync(path.join(this.homeValue, name));
        parts.push(`${stat.mtimeMs}:${stat.size}`);
      } catch {
        parts.push("-");
      }
    }
    return parts.join("|");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disarmWatch();
    this.changed.dispose();
    this.ticketCache.clear();
  }
}
