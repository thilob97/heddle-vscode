// Reine Logik der Erweiterung: Wörter, Übergänge, Board, Filter, Flags,
// Erwähnungen, Zeitformat, Karten, Verlauf und die Argumente der CLI.
// Kein `vscode`-Import; Vorlage ist `mods/fabric/model.js` aus heddle-herdr.

import type {
  Diff,
  EventRow,
  Evidence,
  EvidenceBlock,
  EvidenceCriterion,
  InboxEntry,
  Roster,
  Ticket,
  TicketEntry,
} from "./types";

// ---------- Stufen und Statuswörter ----------

export const STATUS_WORDS: Record<string, string> = {
  draft: "Entwurf",
  todo: "Geplant",
  doing: "In Arbeit",
  review: "Prüfung",
  done: "Fertig",
  dropped: "Verworfen",
};

export const STATUS_KEYS = ["draft", "todo", "doing", "review", "done", "dropped"];

/** Die Stufen des Boards und der Liste, in dieser Reihenfolge. */
export const STAGES: { key: string; label: string }[] = [
  "draft",
  "todo",
  "doing",
  "review",
  "done",
].map((key) => ({ key, label: STATUS_WORDS[key] }));

export const statusWord = (status: string | null | undefined): string =>
  STATUS_WORDS[status ?? ""] ?? status ?? "";

export const CHECK_WORDS: Record<string, string> = { pass: "grün", fail: "rot" };
export const VERDICT_WORDS: Record<string, string> = { pass: "bestanden", fail: "abgelehnt" };

export const INBOX_WORDS: Record<string, string> = {
  review: "Prüfung",
  question: "Frage",
  attention: "Aufmerksamkeit",
  decision: "Entscheidung",
  lesson: "Lehre",
  approval: "Freigabe",
};

// Erlaubte Wechsel. `done` gibt es nur über `heddle accept`; `dropped` lässt sich
// wieder öffnen. Die Oberfläche bietet nur diese Wege an.
const TRANSITIONS: Record<string, string[]> = {
  draft: ["todo", "dropped"],
  todo: ["draft", "doing", "dropped"],
  doing: ["todo", "review", "dropped"],
  review: ["doing", "dropped"],
  done: [],
  dropped: ["draft"],
};

export interface StatusOption {
  key: string;
  label: string;
  disabled: boolean;
  reason: string;
  drop?: boolean;
}

/** Status, die das Select im Detail anbietet, mit `disabled` und Grund.
 *  „Verworfen“ trägt `drop: true`: es öffnet immer den Verwerfen-Dialog
 *  (`heddle drop`), nie einen direkten Statuswechsel. */
export function statusOptions(current: string): StatusOption[] {
  const allowed = TRANSITIONS[current] ?? [];
  const options: StatusOption[] = [
    { key: current, label: statusWord(current), disabled: false, reason: "" },
  ];
  for (const key of allowed) {
    options.push({
      key,
      label: statusWord(key),
      disabled: false,
      reason: "",
      drop: key === "dropped",
    });
  }
  if (current === "done") {
    return [{ key: "done", label: statusWord("done"), disabled: true, reason: "Fertig ist abgeschlossen." }];
  }
  return options;
}

/** Ist der Wechsel erlaubt? */
export function canTransition(from: string, to: string): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

// ---------- Aktionsleiste ----------

export const FORMULATE_COMMENT = "@orchestrator bitte ausformulieren und verteilen";

export function hasCriteriaSection(body: string | null | undefined): boolean {
  return /^##\s+Abnahmekriterien\s*$/m.test(String(body ?? ""));
}

export interface BlockerEntry {
  id: string;
  status: string | null;
  open: boolean;
}

/** Blocker-Zeilen eines Tickets in Eintragsreihenfolge.
 *  Unbekannte IDs gelten wie in `openBlockers` als offen. */
export function blockerEntries(
  ticket: Pick<Ticket, "blocked_by"> | null | undefined,
  tickets: TicketEntry[] | null | undefined,
): BlockerEntry[] {
  const byId = new Map((tickets ?? []).map((row) => [row?.id, row]));
  return (ticket?.blocked_by ?? []).map((id) => {
    const blocker = byId.get(id);
    const status = blocker?.status ?? null;
    return {
      id,
      status,
      open: !blocker || (status !== "done" && status !== "dropped"),
    };
  });
}

/** Offene Abhängigkeiten eines Tickets (nicht done/dropped). */
export function openBlockers(
  ticket: Pick<Ticket, "blocked_by"> | null | undefined,
  tickets: TicketEntry[] | null | undefined,
): string[] {
  return blockerEntries(ticket, tickets)
    .filter((entry) => entry.open)
    .map((entry) => entry.id);
}

/** Was fehlt für `heddle dispatch`? Leer heißt: bereit. */
export function dispatchBlockers(
  ticket: Pick<Ticket, "repo" | "body" | "assignee" | "blocked_by"> | null | undefined,
  tickets: TicketEntry[] = [],
): string[] {
  const missing: string[] = [];
  if (!ticket?.repo) missing.push("Repo fehlt");
  if (!hasCriteriaSection(ticket?.body)) missing.push("Abschnitt „Abnahmekriterien“ fehlt");
  if (!ticket?.assignee) missing.push("Kein Zuständiger");
  const blockers = openBlockers(ticket, tickets);
  if (blockers.length) missing.push(`Blockiert durch ${blockers.join(", ")}`);
  return missing;
}

// ---------- Änderungen und Abnahme ----------

export interface ChangesGate {
  enabled: boolean;
  reason: string;
}

/** Darf abgenommen werden? Nur wenn die Änderungen geladen sind und zum
 *  zuletzt gesehenen HEAD passen – ein neuer HEAD sperrt wieder. */
export function changesGate(
  changes: Pick<Diff, "head"> | null | undefined,
  seenHead: string | null | undefined,
): ChangesGate {
  const head = changes?.head ?? "";
  if (!head) return { enabled: false, reason: "Änderungen sind nicht geladen" };
  if (String(seenHead ?? "") !== head) {
    return { enabled: false, reason: `Änderungen für HEAD ${head.slice(0, 7)} ansehen` };
  }
  return { enabled: true, reason: "" };
}

/** `heddle diff <id> --json`; mit `file` zusätzlich `--file=<pfad>`. */
export function diffArgs(id: string, { file = null }: { file?: string | null } = {}): string[] {
  return ["diff", id, "--json", ...(file ? [`--file=${file}`] : [])];
}

/** `heddle diff <id> --file=<pfad>` für den Sprung in eine einzelne Datei. */
export function diffFileArgs(id: string, file: string): string[] {
  return ["diff", id, `--file=${file}`];
}

export interface Action {
  id: string;
  label: string;
  kind: "primary" | "normal" | "danger";
  icon: string;
  command: string;
  disabled: boolean;
  reason: string;
  hint?: string;
  confirm?: string;
}

/** Aktionen je Status. `kind` steuert die Darstellung: primary, normal, danger.
 *  Jede deaktivierte Aktion trägt ihren Grund im `reason` (Tooltip). */
export function actionBar(
  ticket: Pick<Ticket, "status" | "repo" | "body" | "assignee" | "blocked_by" | "worktree"> | null | undefined,
  tickets: TicketEntry[] = [],
  changes: Pick<Diff, "head"> | null = null,
  seenHead = "",
): Action[] {
  const status = ticket?.status;
  const actions: Action[] = [];
  const add = (action: Partial<Action> & Pick<Action, "id" | "label" | "icon" | "command">): void => {
    actions.push({
      disabled: false,
      reason: "",
      kind: "normal",
      ...action,
    });
  };

  if (status === "draft") {
    add({
      id: "formulate",
      label: "Ausformulieren lassen",
      kind: "primary",
      icon: "sparkle",
      command: "heddle comment",
      hint: FORMULATE_COMMENT,
    });
  }
  if (status === "todo") {
    const missing = dispatchBlockers(ticket, tickets);
    add({
      id: "dispatch",
      label: "Verteilen",
      kind: "primary",
      icon: "send",
      command: "heddle dispatch",
      disabled: missing.length > 0,
      reason: missing.join(" · "),
    });
  }
  if (status === "doing") {
    add({
      id: "verify",
      label: "Prüfen",
      icon: "check",
      command: "heddle verify",
      disabled: !ticket?.worktree,
      reason: ticket?.worktree ? "" : "Kein Worktree – erst verteilen",
    });
    add({
      id: "wake",
      label: "Agent wecken…",
      icon: "bell",
      command: "heddle wake",
      disabled: !ticket?.assignee,
      reason: ticket?.assignee ? "" : "Kein Zuständiger",
    });
  }
  if (status === "review") {
    const gate = changesGate(changes, seenHead);
    add({
      id: "accept",
      label: "Abnehmen",
      kind: "primary",
      icon: "check",
      command: "heddle accept",
      confirm: "accept",
      disabled: !gate.enabled,
      reason: gate.reason,
    });
    add({
      id: "reject",
      label: "Zurück mit Feedback",
      icon: "undo",
      command: "heddle reject",
      hint: "Der Text aus dem Kommentarfeld wird das Feedback.",
    });
  }
  if (status !== "done" && status !== "dropped") {
    add({
      id: "drop",
      label: "Verwerfen…",
      kind: "danger",
      icon: "trash",
      command: "heddle drop",
      confirm: "drop",
    });
  }
  if (status === "dropped") {
    add({
      id: "reopen",
      label: "Wieder öffnen",
      icon: "undo",
      command: "heddle status",
    });
  }
  return actions;
}

// ---------- Entscheidungen und Kontext ----------

/** Ein Kommentar als Satz: Leerraum wird zu einem Leerzeichen, außen bleibt nichts. */
export function decisionSentence(text: string | null | undefined): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export const PROPOSAL_WORDS: Record<string, string> = Object.freeze({
  decision: "Entscheidung",
  lesson: "Lehre",
});

/** Vorschlagstext als Frage: ein vorhandener Fragesatz bleibt, sonst wird
 *  „Soll „…“ gelten?“ daraus. Abschließende Satzzeichen fallen dabei weg. */
export function proposalQuestion(text: string | null | undefined): string {
  const sentence = decisionSentence(text);
  if (!sentence) return "";
  if (sentence.endsWith("?")) return sentence;
  return `Soll „${sentence.replace(/[.!]+$/, "")}“ gelten?`;
}

export interface ProposalConsequences {
  accept: string;
  reject: string;
}

/** Was Übernehmen und Ablehnen je Vorschlagsart bewirken. */
export function proposalConsequences(kind: string): ProposalConsequences {
  const target =
    kind === "lesson"
      ? "Die Lehre landet in .fabric/lessons.md."
      : "Die Entscheidung landet in .fabric/decisions.md.";
  const discard =
    kind === "lesson"
      ? "Die Lehre wird verworfen und nicht festgehalten."
      : "Die Entscheidung wird verworfen und nicht festgehalten.";
  return { accept: target, reject: discard };
}

/** Anzeigewort eines Kartenstatus. */
export function proposalStatusWord(status: string): string {
  switch (status) {
    case "open":
      return "offen";
    case "accepted":
      return "übernommen";
    case "rejected":
      return "abgelehnt";
    default:
      return "";
  }
}

/** `heddle decide`; der Satz steht hinter `--`, damit auch ein führendes `-` Text bleibt. */
export function decideConfirmArgs(id: string, proposal: string, from = "mensch"): string[] {
  return ["decide", "confirm", id, proposal, `--from=${from}`];
}

export function decideRejectArgs(id: string, proposal: string, from = "mensch"): string[] {
  return ["decide", "reject", id, proposal, `--from=${from}`];
}

/** `heddle lesson`-Argumente für „Bestätigen“ und „Verwerfen“. */
export function lessonArgs(id: string, action: string, value: string, from = "mensch"): string[] {
  return ["lesson", action, id, value, `--from=${from}`];
}

export interface ProposalContext {
  by: string;
  reason: string;
  ticket: string;
  text: string;
}

/** Gemeinsamer Kontexttext für offene und entschiedene Karten. */
function proposalContext(
  by: string | null | undefined,
  reason: string | null | undefined,
  ticket: string | null | undefined,
  fallbackAuthor = "",
): ProposalContext {
  const author = String(by ?? "").trim() || fallbackAuthor;
  const why = String(reason ?? "").trim();
  const ticketId = String(ticket ?? "").trim();
  const text = author
    ? `Vorschlag von ${author}${why ? ` · Begründung: ${why}` : ""} · Ticket ${ticketId}`
    : `Ticket ${ticketId}`;
  return { by: author, reason: why, ticket: ticketId, text };
}

/** Argumente einer offenen Karte; ohne Ticket-ID oder Vorschlags-ID gibt es keine. */
function proposalArgs(
  kind: string,
  ticket: string,
  id: string,
): { accept: string[] | null; reject: string[] | null } {
  if (!ticket || !id) return { accept: null, reject: null };
  if (kind === "lesson") {
    return { accept: lessonArgs(ticket, "confirm", id), reject: lessonArgs(ticket, "discard", id) };
  }
  return { accept: decideConfirmArgs(ticket, id), reject: decideRejectArgs(ticket, id) };
}

export interface ProposalCard {
  key: string;
  kind: "decision" | "lesson";
  kindWord: string;
  id: string;
  ticket: string;
  sentence: string;
  question: string;
  context: ProposalContext;
  consequences: ProposalConsequences;
  status: "open" | "accepted" | "rejected";
  statusWord: string;
  decidedBy: string;
  decidedAt: number | null;
  acceptArgs: string[] | null;
  rejectArgs: string[] | null;
}

function openProposalCard(
  kind: "decision" | "lesson",
  ticket: string | null | undefined,
  proposal: { id?: string | null; text?: string | null; reason?: string | null; by?: string | null },
  index: number,
): ProposalCard {
  const ticketId = String(ticket ?? "").trim();
  const id = String(proposal?.id ?? "").trim();
  const text = String(proposal?.text ?? "");
  const args = proposalArgs(kind, ticketId, id);
  return {
    key: `open-${kind}-${ticketId || "ohne-ticket"}-${id || "ohne-id"}-${index}`,
    kind,
    kindWord: PROPOSAL_WORDS[kind],
    id,
    ticket: ticketId,
    sentence: decisionSentence(text),
    question: proposalQuestion(text),
    context: proposalContext(proposal?.by, proposal?.reason, ticketId, "heddle"),
    consequences: proposalConsequences(kind),
    status: "open",
    statusWord: proposalStatusWord("open"),
    decidedBy: "",
    decidedAt: null,
    acceptArgs: args.accept,
    rejectArgs: args.reject,
  };
}

const DECIDED_EVENT = /^(bestätigt|verworfen):\s*(.+)$/;

/** Entschiedene Karten aus Verlaufsereignissen; `ticketFilter === null` nimmt alle. */
export function decidedProposalCards(
  events: EventRow[] | null | undefined,
  ticketFilter: string | null,
): ProposalCard[] {
  if (!Array.isArray(events)) return [];
  const cards: ProposalCard[] = [];
  events.forEach((event, index) => {
    if (!event || typeof event !== "object") return;
    if (event.kind !== "decision" && event.kind !== "lesson") return;
    const kind = event.kind;
    const ticket = String(event.ticket ?? "").trim();
    if (ticketFilter !== null && ticket !== ticketFilter) return;
    const match = DECIDED_EVENT.exec(String(event.text ?? ""));
    if (!match) return;
    const status = match[1] === "bestätigt" ? "accepted" : "rejected";
    const sentence = decisionSentence(match[2]);
    cards.push({
      key: `decided-${kind}-${ticket || "ohne-ticket"}-${event.at ?? "ohne-zeit"}-${index}`,
      kind,
      kindWord: PROPOSAL_WORDS[kind],
      id: "",
      ticket,
      sentence,
      question: proposalQuestion(sentence),
      context: proposalContext("", "", ticket),
      consequences: proposalConsequences(kind),
      status,
      statusWord: proposalStatusWord(status),
      decidedBy: event.actor || "",
      decidedAt: event.at ?? null,
      acceptArgs: null,
      rejectArgs: null,
    });
  });
  return cards;
}

/** Offene vor entschiedenen Karten, offene Entscheidungen vor Lehren,
 *  entschiedene nach Zeitpunkt absteigend. Eine entschiedene Karte entfällt,
 *  wenn derselbe Satz noch als offene Karte dasteht. */
export function mergeProposalCards(open: ProposalCard[], decided: ProposalCard[]): ProposalCard[] {
  const openKeys = new Set(open.map((card) => `${card.kind}\u0000${card.ticket}\u0000${card.sentence}`));
  const kept = decided.filter(
    (card) => !openKeys.has(`${card.kind}\u0000${card.ticket}\u0000${card.sentence}`),
  );
  const rank = (card: ProposalCard): number => {
    if (card.status === "open") return card.kind === "decision" ? 0 : 1;
    return 2;
  };
  return [...open, ...kept].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    if (a.status !== "open" && b.status !== "open") return (b.decidedAt ?? 0) - (a.decidedAt ?? 0);
    return 0;
  });
}

/** Karten eines Tickets: offene Vorschläge und bereits entschiedene Sätze. */
export function ticketCards(ticket: Ticket | null | undefined, events: EventRow[] = []): ProposalCard[] {
  const ticketId = String(ticket?.id ?? "").trim();
  const open: ProposalCard[] = [];
  for (const kind of ["decision", "lesson"] as const) {
    const list = kind === "decision" ? ticket?.decision_proposals : ticket?.lesson_proposals;
    if (!Array.isArray(list)) continue;
    list.forEach((proposal, index) => {
      if (!proposal || typeof proposal !== "object") return;
      open.push(openProposalCard(kind, ticketId, proposal, index));
    });
  }
  return mergeProposalCards(open, decidedProposalCards(events, ticketId));
}

/** Karten aus dem Posteingang: offene Vorschläge und entschiedene Ereignisse. */
export function inboxCards(entries: InboxEntry[] | null | undefined, events: EventRow[] = []): ProposalCard[] {
  const open: ProposalCard[] = [];
  if (Array.isArray(entries)) {
    entries.forEach((entry, index) => {
      if (!entry || typeof entry !== "object") return;
      if (entry.kind !== "decision" && entry.kind !== "lesson") return;
      const ticket = String(entry.ticket ?? "").trim();
      const id = String(entry.proposal ?? "").trim();
      if (!ticket || !id) return;
      open.push(
        openProposalCard(
          entry.kind,
          ticket,
          {
            id,
            text: entry.text,
            reason: entry.reason,
            by: entry.from,
          },
          index,
        ),
      );
    });
  }
  return mergeProposalCards(open, decidedProposalCards(events, null));
}

// ---------- Verlauf ----------

/** `wake`-Zeilen zwischen den Kommentaren, z. B. `→ ada geweckt`. */
export function wakeLine(event: Pick<EventRow, "target" | "text"> | null | undefined): string {
  const target = event?.target ?? "";
  const text = event?.text ?? "geweckt";
  if (text === "an orchestrator") return "→ an den Orchestrator";
  if (text.startsWith("unterdrückt")) return target ? `→ ${target}: ${text}` : `→ ${text}`;
  return target ? `→ ${target} ${text}` : `→ ${text}`;
}

export type HistoryRow =
  | { kind: "comment"; at: number; comment: Ticket["comments"][number] }
  | { kind: "wake"; at: number; event: EventRow };

/** Kommentare und `wake`-Ereignisse eines Tickets, zeitlich einsortiert. */
export function history(ticket: Ticket | null | undefined, events: EventRow[] | null | undefined): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const comment of ticket?.comments ?? []) {
    rows.push({ kind: "comment", at: comment.at ?? 0, comment });
  }
  for (const event of events ?? []) {
    if (event?.kind !== "wake" || event.ticket !== ticket?.id) continue;
    rows.push({ kind: "wake", at: event.at ?? 0, event });
  }
  return rows.sort((a, b) => a.at - b.at);
}

/** Ende des Verlaufs im Scrollbereich: Index 0 ist der Text, danach folgen
 *  `history()`s Kopfzeile und Zeilen. Ohne Zeilen steht dort die Leerzeile. */
export function historyEndIndex(ticket: Ticket | null | undefined, events: EventRow[] | null | undefined): number {
  const rows = history(ticket, events);
  return rows.length ? 1 + rows.length : 2;
}

// ---------- Zeit ----------

/** Relative Zeit auf Deutsch; leer ohne brauchbaren Zeitstempel. */
export function relativeTime(at: number | null | undefined, now: number = Date.now()): string {
  if (typeof at !== "number" || !Number.isFinite(at)) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return "gerade eben";
  if (minutes < 60) return `vor ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `vor ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "vor 1 Tag";
  if (days < 7) return `vor ${days} Tagen`;
  const date = new Date(at);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}`;
}

export function stallAge(at: number | null | undefined, now: number = Date.now()): string {
  if (typeof at !== "number" || !Number.isFinite(at)) return "";
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return "gerade eben";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} Tagen`;
}

/** „stockt seit 5 min“; leer ohne Zeitstempel. Gleiche Dauer wie im Lesemodell. */
export function stallLabel(stall: { since?: number | null } | null | undefined, now: number = Date.now()): string {
  if (typeof stall?.since !== "number" || !Number.isFinite(stall.since)) return "";
  return `stockt seit ${stallAge(stall.since, now)}`;
}

/** Grund des Stillstands für Tooltips; leer, wenn keiner bekannt ist. */
export function stallReason(stall: { reason?: string | null } | null | undefined): string {
  return String(stall?.reason ?? "");
}

/** Dauer auf Deutsch: „0 min“, „< 1 min“, „12 min“, „1 h 05 min“. */
export function durationText(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  const value = Math.max(0, ms);
  if (value === 0) return "0 min";
  if (value < 60000) return "< 1 min";
  if (value < 3600000) return `${Math.floor(value / 60000)} min`;
  const hours = Math.floor(value / 3600000);
  const minutes = Math.floor((value % 3600000) / 60000);
  return `${hours} h ${String(minutes).padStart(2, "0")} min`;
}

// ---------- Roster: Team, Fabric, Filter ----------

export interface TeamOfRepo {
  team: string;
  fabric: string;
}

/** Team und Fabric eines Repos über exakten Pfadvergleich; `null` bei unbekanntem Repo. */
export function teamOfRepo(roster: Roster | null | undefined, repo: string | null | undefined): TeamOfRepo | null {
  const target = String(repo ?? "");
  if (!target) return null;
  for (const team of roster?.teams ?? []) {
    if ((team.repos ?? []).includes(target)) {
      return { team: team.name, fabric: team.fabric ?? "" };
    }
  }
  return null;
}

/** Blueprint-Namen der Teammitglieder in Roster-Reihenfolge. */
export function teamMembers(roster: Roster | null | undefined, team: string): string[] {
  const found = (roster?.teams ?? []).find((item) => item.name === team);
  return (found?.members ?? [])
    .map((member) => member.blueprint)
    .filter((name): name is string => typeof name === "string" && Boolean(name));
}

/** Vereinigung aller Team-Repos, sortiert. */
export function knownRepos(roster: Roster | null | undefined): string[] {
  const repos = new Set<string>();
  for (const team of roster?.teams ?? []) {
    for (const repo of team.repos ?? []) {
      if (repo) repos.add(repo);
    }
  }
  return [...repos].sort((a, b) => a.localeCompare(b));
}

export interface Filters {
  fabric: string;
  team: string;
  repo: string;
  search: string;
  includeDropped: boolean;
}

export const EMPTY_FILTERS: Filters = Object.freeze({
  fabric: "",
  team: "",
  repo: "",
  search: "",
  includeDropped: false,
});

/** Filtert Tickets; Team und Fabric kommen aus dem Roster (die CLI lässt sie leer).
 *  Ohne Teamzugehörigkeit ist ein Ticket nur bei `fabric === ""` sichtbar. */
export function filterTickets(
  tickets: TicketEntry[] | null | undefined,
  filters: Filters,
  roster: Roster | null | undefined,
): TicketEntry[] {
  const search = filters.search.trim().toLowerCase();
  return (tickets ?? []).filter((ticket) => {
    if (!ticket) return false;
    if (!filters.includeDropped && ticket.status === "dropped") return false;
    const membership = teamOfRepo(roster, ticket.repo);
    if (filters.fabric) {
      if (!membership || membership.fabric !== filters.fabric) return false;
    }
    if (filters.team) {
      if (!membership || membership.team !== filters.team) return false;
    }
    if (filters.repo && ticket.repo !== filters.repo) return false;
    if (search) {
      const haystack = [ticket.id, ticket.title, ticket.assignee ?? "", ticket.repo ?? ""]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

export interface BoardColumn {
  key: string;
  label: string;
  tickets: TicketEntry[];
  total: number;
}

/** Fünf Spalten (Entwurf, Geplant, In Arbeit, Prüfung, Fertig); „Fertig“ nach
 *  `updated_at` absteigend auf `doneLimit` gekürzt. Sind verworfene Tickets
 *  enthalten, kommt eine sechste Spalte „Verworfen“ dazu. */
export function boardColumns(tickets: TicketEntry[] | null | undefined, doneLimit: number): BoardColumn[] {
  const known = new Set(Object.keys(STATUS_WORDS));
  const sorted = [...(tickets ?? [])]
    .filter((ticket) => ticket && known.has(ticket.status))
    .sort((a, b) => (b?.updated_at ?? 0) - (a?.updated_at ?? 0));
  const columns: BoardColumn[] = STAGES.map((stage) => {
    const matching = sorted.filter((ticket) => ticket.status === stage.key);
    const limited = stage.key === "done" ? matching.slice(0, Math.max(0, doneLimit)) : matching;
    return { key: stage.key, label: stage.label, tickets: limited, total: matching.length };
  });
  const dropped = sorted.filter((ticket) => ticket.status === "dropped");
  if (dropped.length) {
    columns.push({
      key: "dropped",
      label: STATUS_WORDS.dropped,
      tickets: dropped,
      total: dropped.length,
    });
  }
  return columns;
}

/** Erste Buchstaben eines Namens, höchstens zwei, Großbuchstaben. */
export function assigneeInitials(name: string | null | undefined): string {
  const parts = String(name ?? "")
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (!parts.length) return "";
  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

// ---------- Inbox ----------

export interface InboxGroup {
  key: string;
  label: string;
  count: number;
  entries: InboxEntry[];
}

/** Gruppen in `INBOX_WORDS`-Reihenfolge, nur nichtleere; Einträge in Eingabereihenfolge. */
export function inboxGroups(entries: InboxEntry[] | null | undefined): InboxGroup[] {
  const groups: InboxGroup[] = [];
  for (const [key, label] of Object.entries(INBOX_WORDS)) {
    const matching = (entries ?? []).filter((entry) => entry && entry.kind === key);
    if (!matching.length) continue;
    groups.push({ key, label, count: matching.length, entries: matching });
  }
  return groups;
}

// ---------- Argumente ----------

/** Freitexte stehen hinter `--` und Optionen tragen `=`, damit argparse
 *  auch `-wichtig` und `---` als Text annimmt. */
export function editArgs(
  id: string,
  fields: { title?: string | null; repo?: string | null; base?: string | null } = {},
  from = "mensch",
): string[] {
  const args = ["edit", id];
  if (fields.title != null) args.push(`--title=${fields.title}`);
  if (fields.repo != null) args.push(`--repo=${fields.repo}`);
  if (fields.base != null) args.push(`--base=${fields.base}`);
  args.push(`--from=${from}`);
  return args;
}

export function newArgs(
  sentence: string,
  {
    repo = null,
    wake = true,
    from = "mensch",
    template = null,
    issue = null,
  }: {
    repo?: string | null;
    wake?: boolean;
    from?: string;
    template?: string | null;
    issue?: number | string | null;
  } = {},
): string[] {
  const args = ["new"];
  if (repo) args.push(`--repo=${repo}`);
  if (!wake) args.push("--no-wake");
  if (template) args.push(`--template=${template}`);
  if (issue != null && issue !== "") args.push(`--issue=${issue}`);
  args.push(`--from=${from}`);
  const text = String(sentence ?? "");
  if (text) args.push("--", text);
  return args;
}

export function commentArgs(
  id: string,
  text: string,
  from = "mensch",
  { noWake = false }: { noWake?: boolean } = {},
): string[] {
  const args = ["comment", id, `--from=${from}`];
  if (noWake) args.push("--no-wake");
  args.push("--", text);
  return args;
}

/** `heddle accept`; mit `prOnly` entsteht nur der PR, der Merge bleibt aus. */
export function acceptArgs(
  id: string,
  { prOnly = false, force = false, reason = "" }: { prOnly?: boolean; force?: boolean; reason?: string } = {},
): string[] {
  const args = ["accept", id, ...(prOnly ? ["--pr-only"] : [])];
  const why = String(reason ?? "").trim();
  if (force && why) args.push("--force", `--reason=${why}`);
  return args;
}

/** Erste PR-Adresse aus der Ausgabe von `heddle accept`; leer, wenn keine. */
export function prUrl(text: string | null | undefined): string {
  const match = String(text ?? "").match(/https:\/\/\S+\/pull\/\d+/);
  return match ? match[0] : "";
}

export function rejectArgs(id: string, feedback: string): string[] {
  // `heddle reject` schreibt immer als `mensch` und kennt kein `--from`.
  return ["reject", id, "--", feedback];
}

export function dropArgs(id: string, reason: string, from = "mensch"): string[] {
  return ["drop", id, `--from=${from}`, "--", reason];
}

export function wakeArgs(id: string, name: string, from = "mensch", text = ""): string[] {
  const args = ["wake", id, name, `--from=${from}`];
  if (text) args.push("--", text);
  return args;
}

// ---------- Abnahmekriterien (heddle criterion, heddle.evidence/1) ----------

export const CRITERION_WORDS: Record<string, string> = {
  met: "erfüllt",
  open: "offen",
  missed: "verfehlt",
  stale: "veraltet",
};

export interface CriterionRow {
  id: string;
  text: string;
  manual: boolean;
  step: string | null;
  state: string;
  word: string;
  tone: "pass" | "stale" | "fail";
  proof: string;
  reason: string;
  canConfirm: boolean;
}

export interface EvidenceView {
  rows: CriterionRow[];
  met: number;
  total: number;
  acceptable: boolean;
  closed: boolean;
  noWorktree: boolean;
  dirty: boolean;
  head: string;
  blocked: string[];
  summary: string;
}

/** Kriterien dürfen ohne `--unlock` nur in Entwurf und Geplant entstehen. */
export function criteriaEditable(status: string | null | undefined): boolean {
  return status === "draft" || status === "todo";
}

/** `heddle criterion add`; ohne Schritt entsteht ein manuelles Kriterium. */
export function criterionAddArgs(id: string, text: string, step = "", from = "mensch"): string[] {
  return ["criterion", "add", id, `--from=${from}`, step ? `--step=${step}` : "--manual", "--", text.trim()];
}

/** `heddle criterion confirm` für ein manuelles Kriterium. */
export function criterionConfirmArgs(id: string, criterion: string, note: string, from = "mensch"): string[] {
  return ["criterion", "confirm", id, criterion, `--note=${note.trim()}`, `--from=${from}`];
}

/** Schrittnamen aus `.fabric/pipeline.json`; ungültiges JSON ergibt []. */
export function pipelineStepNames(text: string | null | undefined): string[] {
  let data: unknown;
  try {
    data = JSON.parse(String(text ?? ""));
  } catch {
    return [];
  }
  const steps = (data as { steps?: unknown })?.steps;
  if (!Array.isArray(steps)) return [];
  const names: string[] = [];
  for (const step of steps) {
    const name = String((step as { name?: unknown })?.name ?? "").trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Kurzform langer Gründe; der Tooltip zeigt den vollen Text. */
export function shortCriterionReason(reason: string | null | undefined): string {
  const text = String(reason ?? "");
  if (text === "Prüfkommando weicht vom festgelegten ab") return "Kommando geändert";
  if (/^Schritt .+ fehlt im Lauf$/.test(text)) return "fehlt im Lauf";
  if (text === "Schritt übersprungen") return "übersprungen";
  return text;
}

function criterionProof(item: EvidenceCriterion): string {
  const proof = item.evidence;
  if (item.kind === "manual") {
    if (!proof?.confirmed_by) return "noch nicht bestätigt";
    const at = item.state === "stale" ? ` @ ${String(proof.head ?? "").slice(0, 7)}` : "";
    return `bestätigt von ${proof.confirmed_by}${at}`;
  }
  if (!proof?.run) return item.reason || "noch kein Prüflauf";
  const parts = [`Lauf #${proof.run}`];
  if (proof.exit !== null && proof.exit !== undefined) parts.push(`exit ${proof.exit}`);
  if (item.state === "stale") parts.push(`@ ${String(proof.head ?? "").slice(0, 7)}`);
  if (item.state === "missed" || item.state === "open") parts.push(shortCriterionReason(item.reason));
  return parts.filter(Boolean).join(" · ");
}

/** Blockadegrund als Kurzform wie in der CLI: „AC-2 offen“. */
export function evidenceBlockText(block: EvidenceBlock): string {
  if (block?.reason === "criterion") {
    return `${block.criterion} ${CRITERION_WORDS[block.state ?? ""] ?? block.state}`;
  }
  return String(block?.text ?? block?.reason ?? "");
}

/** Ansicht der Karte; `null` bei fehlender oder fremder Karte. */
export function evidenceView(data: Evidence | null | undefined, status = ""): EvidenceView | null {
  if (!data || data.schema !== "heddle.evidence/1") return null;
  const closed = Boolean(data.closed) || status === "done" || status === "dropped";
  const blocks = Array.isArray(data.blocked_by) ? data.blocked_by : [];
  const noWorktree = blocks.some((block) => block?.reason === "no_worktree");
  const rows: CriterionRow[] = (Array.isArray(data.criteria) ? data.criteria : []).map((item) => {
    const state = String(item?.state ?? "open");
    const manual = item?.kind === "manual";
    return {
      id: String(item?.id ?? ""),
      text: String(item?.text ?? ""),
      manual,
      step: item?.step ?? null,
      state,
      word: CRITERION_WORDS[state] ?? state,
      tone: state === "met" ? "pass" : state === "stale" ? "stale" : "fail",
      proof: closed ? (manual ? "manuell" : `Schritt ${item?.step ?? "—"}`) : criterionProof(item),
      reason: String(item?.reason ?? ""),
      canConfirm: !closed && manual && state !== "met" && !noWorktree,
    };
  });
  const acceptable = closed || Boolean(data.acceptable);
  const blocked = closed ? [] : blocks.map(evidenceBlockText).filter(Boolean);
  return {
    rows,
    met: rows.filter((row) => row.state === "met").length,
    total: rows.length,
    acceptable,
    closed,
    noWorktree,
    dirty: Boolean(data.tree_dirty),
    head: String(data.head ?? "").slice(0, 7),
    blocked,
    summary: closed
      ? "Ticket abgeschlossen; Belege werden nicht mehr ausgewertet."
      : acceptable
        ? "Alle Kriterien belegt."
        : `Abnahme blockiert: ${blocked.join(", ")}.`,
  };
}

/** Abnahme-Sperre aus den Kriterien; ohne Karte ist sie offen. */
export function evidenceGate(view: EvidenceView | null): { blocked: boolean; reasons: string[] } {
  if (!view || view.closed || view.acceptable) return { blocked: false, reasons: [] };
  return { blocked: true, reasons: view.blocked };
}
