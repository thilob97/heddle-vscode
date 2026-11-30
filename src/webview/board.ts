// Board-Webview: filtert die Tickets clientseitig, damit die Suche ohne
// Roundtrip bleibt. Alle Ticketdaten werden nur mit `textContent` gesetzt.

import {
  CHECK_WORDS,
  EMPTY_FILTERS,
  VERDICT_WORDS,
  assigneeInitials,
  boardColumns,
  durationText,
  filterTickets,
  relativeTime,
  stallLabel,
  stallReason,
  type BoardColumn,
  type Filters,
} from "../model";
import { formatCost, normalizeFilters, normalizeRoster, roleClass } from "../boardData";
import type { Roster, Stall, TicketEntry } from "../types";

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

interface HostStateMessage {
  type: "state";
  tickets: TicketEntry[];
  roster: Roster;
  filters: Filters;
  doneLimit: number;
  error: string | null;
}

interface HostBusyMessage {
  type: "busy";
  action: string;
  on: boolean;
}

type HostMessage = HostStateMessage | HostBusyMessage;

const EMPTY_ROSTER: Roster = { team: "", agents: [], blueprints: [], teams: [], fabrics: [] };

const vscode = acquireVsCodeApi();
const app = document.getElementById("app");
if (!app) throw new Error("Board: #app fehlt");

let tickets: TicketEntry[] = [];
let roster: Roster = EMPTY_ROSTER;
let filters: Filters = { ...EMPTY_FILTERS };
let errorText: string | null = null;
let limit = 20;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function textNode(tag: string, className: string, value: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

function post(message: unknown): void {
  vscode.postMessage(message);
}

function dot(kind: string, state: string | null, label: string, words: Record<string, string>): HTMLElement {
  const tone = state === "pass" || state === "fail" ? state : "unknown";
  const word = (state && words[state]) || state || "unbekannt";
  const node = textNode("span", `dot ${kind} ${tone}`, "");
  node.title = `${label}: ${word}`;
  node.setAttribute("aria-label", `${label}: ${word}`);
  return node;
}

// ---------- Gerüst ----------

const toolbar = el("div", "toolbar");

const searchInput = el("input", "search");
searchInput.type = "search";
searchInput.placeholder = "Suchen (ID, Titel, Person, Repo)";
searchInput.setAttribute("aria-label", "Tickets durchsuchen");

const fabricSelect = el("select", "filter");
fabricSelect.setAttribute("aria-label", "Fabric");
const teamSelect = el("select", "filter");
teamSelect.setAttribute("aria-label", "Team");
const repoSelect = el("select", "filter");
repoSelect.setAttribute("aria-label", "Repo");

const droppedLabel = el("label", "toggle");
const droppedToggle = el("input", "");
droppedToggle.type = "checkbox";
droppedLabel.append(droppedToggle, document.createTextNode("Verworfen"));

const newButton = el("button", "btn");
newButton.type = "button";
newButton.textContent = "Neues Ticket";

const refreshButton = el("button", "btn secondary");
refreshButton.type = "button";
refreshButton.textContent = "Aktualisieren";

const countLabel = textNode("span", "count", "");

toolbar.append(
  searchInput,
  fabricSelect,
  teamSelect,
  repoSelect,
  droppedLabel,
  newButton,
  refreshButton,
  countLabel,
);

const errorBanner = el("div", "error-banner");
errorBanner.hidden = true;

const columnsEl = el("div", "board");
app.append(toolbar, errorBanner, columnsEl);

// ---------- Auswahlfelder ----------

function setOptions(
  select: HTMLSelectElement,
  entries: { value: string; label: string }[],
  value: string,
): void {
  const signature = entries.map((entry) => `${entry.value}\u0000${entry.label}`).join("\u0001");
  if (select.dataset.signature !== signature) {
    select.dataset.signature = signature;
    select.textContent = "";
    for (const entry of entries) {
      const option = document.createElement("option");
      option.value = entry.value;
      option.textContent = entry.label;
      select.append(option);
    }
  }
  if (select.value !== value) select.value = value;
}

function fabricNames(): string[] {
  const names = new Set<string>();
  for (const fabric of roster.fabrics) if (fabric?.name) names.add(fabric.name);
  for (const team of roster.teams) if (team?.fabric) names.add(team.fabric);
  return [...names].sort((a, b) => a.localeCompare(b));
}

function teamNames(): string[] {
  const names = new Set<string>();
  for (const team of roster.teams) {
    if (!team?.name) continue;
    if (filters.fabric && team.fabric !== filters.fabric) continue;
    names.add(team.name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function repoNames(): string[] {
  const names = new Set<string>();
  for (const team of roster.teams) {
    if (filters.fabric && team?.fabric !== filters.fabric) continue;
    if (filters.team && team?.name !== filters.team) continue;
    for (const repo of team?.repos ?? []) if (repo) names.add(repo);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function syncToolbar(): void {
  if (document.activeElement !== searchInput) searchInput.value = filters.search;

  setOptions(
    fabricSelect,
    [{ value: "", label: "Alle Fabrics" }, ...fabricNames().map((name) => ({ value: name, label: name }))],
    filters.fabric,
  );
  setOptions(
    teamSelect,
    [{ value: "", label: "Alle Teams" }, ...teamNames().map((name) => ({ value: name, label: name }))],
    filters.team,
  );
  setOptions(
    repoSelect,
    [{ value: "", label: "Alle Repos" }, ...repoNames().map((repo) => ({ value: repo, label: repo }))],
    filters.repo,
  );

  droppedToggle.checked = filters.includeDropped;
  errorBanner.hidden = !errorText;
  errorBanner.textContent = errorText ?? "";
}

// ---------- Karten ----------

function metaPart(label: string, value: string): HTMLElement {
  const span = textNode("span", "meta", value);
  span.title = label;
  return span;
}

function stallLine(stall: Stall): HTMLElement {
  const line = textNode("div", "stall", stallLabel(stall));
  const reason = stallReason(stall);
  if (reason) line.title = reason;
  return line;
}

function cardOf(ticket: TicketEntry): HTMLElement {
  const card = el("article", "card");
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.title = ticket.title ?? "";
  const open = (): void => post({ type: "openTicket", id: ticket.id });
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });

  const head = el("div", "card-head");
  head.append(textNode("span", "card-id", ticket.id));
  const name = ticket.assignee ?? "";
  const avatar = textNode("span", `avatar ${roleClass(roster, name)}`, assigneeInitials(name) || "–");
  avatar.title = name ? `zuständig: ${name}` : "niemand zuständig";
  head.append(avatar);
  card.append(head);

  card.append(textNode("div", "card-title", ticket.title ?? ""));

  const badges = el("div", "card-badges");
  const comments = Number(ticket.comment_count) || 0;
  if (comments > 0) {
    const badge = textNode("span", "badge", String(comments));
    badge.title = comments === 1 ? "1 Kommentar" : `${comments} Kommentare`;
    badges.append(badge);
  }
  if (Array.isArray(ticket.waiting) && ticket.waiting.includes("mensch")) {
    badges.append(textNode("span", "badge waiting", "wartet auf dich"));
  }
  badges.append(dot("check", ticket.checks, "Checks", CHECK_WORDS));
  badges.append(dot("verdict", ticket.verdict, "Urteil", VERDICT_WORDS));
  const age = relativeTime(ticket.updated_at);
  if (age) {
    const span = textNode("span", "card-age", age);
    span.title = "zuletzt geändert";
    badges.append(span);
  }
  card.append(badges);

  if (ticket.stall?.attention && ticket.stall.since != null) card.append(stallLine(ticket.stall));

  const meta = el("div", "card-meta");
  meta.append(metaPart("Branch", ticket.branch || "—"));
  meta.append(textNode("span", "meta-sep", "·"));
  meta.append(metaPart("Kosten", formatCost(ticket.cost?.total)));
  meta.append(textNode("span", "meta-sep", "·"));
  meta.append(metaPart("Liegezeit", durationText(ticket.waits?.total_ms)));
  card.append(meta);

  return card;
}

function columnOf(column: BoardColumn): HTMLElement {
  const section = el("section", `column column-${column.key}`);
  const head = el("header", "column-head");
  head.append(textNode("span", "column-label", column.label));
  const shortened = column.key === "done" && column.total > column.tickets.length;
  head.append(
    textNode("span", "column-count", shortened ? `${column.tickets.length} von ${column.total}` : String(column.total)),
  );
  section.append(head);
  const list = el("div", "column-cards");
  for (const ticket of column.tickets) list.append(cardOf(ticket));
  section.append(list);
  return section;
}

function emptyBox(): HTMLElement {
  const box = el("div", "empty");
  box.append(textNode("p", "empty-text", "Keine Tickets für diesen Filter."));
  const button = el("button", "btn");
  button.type = "button";
  button.textContent = "Neues Ticket";
  button.addEventListener("click", () => post({ type: "newTicket" }));
  box.append(button);
  return box;
}

function renderBoard(): void {
  const visible = filterTickets(tickets, filters, roster);
  countLabel.textContent = visible.length === 1 ? "1 Ticket" : `${visible.length} Tickets`;
  columnsEl.textContent = "";
  if (!visible.length) {
    if (!errorText) columnsEl.append(emptyBox());
    return;
  }
  for (const column of boardColumns(visible, limit)) columnsEl.append(columnOf(column));
}

function render(): void {
  syncToolbar();
  renderBoard();
}

// ---------- Ereignisse ----------

let filterTimer: number | undefined;

function sendFilters(delay: number): void {
  window.clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    filterTimer = undefined;
    post({ type: "filters", filters });
  }, delay);
}

searchInput.addEventListener("input", () => {
  filters.search = searchInput.value;
  renderBoard();
  sendFilters(200);
});

fabricSelect.addEventListener("change", () => {
  filters.fabric = fabricSelect.value;
  if (filters.team && !teamNames().includes(filters.team)) filters.team = "";
  if (filters.repo && !repoNames().includes(filters.repo)) filters.repo = "";
  render();
  sendFilters(0);
});

teamSelect.addEventListener("change", () => {
  filters.team = teamSelect.value;
  if (filters.repo && !repoNames().includes(filters.repo)) filters.repo = "";
  render();
  sendFilters(0);
});

repoSelect.addEventListener("change", () => {
  filters.repo = repoSelect.value;
  render();
  sendFilters(0);
});

droppedToggle.addEventListener("change", () => {
  filters.includeDropped = droppedToggle.checked;
  render();
  sendFilters(0);
});

newButton.addEventListener("click", () => post({ type: "newTicket" }));

refreshButton.addEventListener("click", () => {
  refreshButton.disabled = true;
  post({ type: "refresh" });
});

window.addEventListener("message", (event: MessageEvent) => {
  const message = event.data as HostMessage | undefined;
  if (!message || typeof message !== "object") return;
  if (message.type === "state") {
    tickets = Array.isArray(message.tickets) ? message.tickets : [];
    roster = normalizeRoster(message.roster);
    filters = normalizeFilters(message.filters);
    limit = Number.isFinite(message.doneLimit) && message.doneLimit >= 1 ? Math.floor(message.doneLimit) : 20;
    errorText = typeof message.error === "string" ? message.error : null;
    render();
    return;
  }
  if (message.type === "busy") {
    const on = message.action === "refresh" && message.on === true;
    refreshButton.disabled = on;
    refreshButton.classList.toggle("busy", on);
  }
});

render();
post({ type: "ready" });
