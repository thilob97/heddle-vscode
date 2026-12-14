// Reine Logik des Ticket-Panels: Webview-Nachrichten prüfen, Anhangs- und
// Nachweispfade auflösen. Kein `vscode`, damit es testbar bleibt.

import * as path from "node:path";

import type { Diff, DiffProof, Ticket, TicketEntry } from "./types";

/** Bekannte Nachrichten der Webview; unbekannte Typen werden verworfen. */
export type TicketMessage =
  | { type: "ready" }
  | { type: "refresh" }
  | { type: "saveTitle"; title: string }
  | { type: "saveBody"; body: string }
  | { type: "setStatus"; status: string }
  | { type: "setAssignee"; name: string }
  | { type: "setBase"; base: string }
  | { type: "chooseRepo" }
  | { type: "addBlocker" }
  | { type: "removeBlocker"; id: string }
  | { type: "comment"; text: string; noWake: boolean }
  | { type: "formulate" }
  | { type: "dispatch" }
  | { type: "verify" }
  | { type: "accept"; prOnly: boolean }
  | { type: "reject"; feedback: string }
  | { type: "drop" }
  | { type: "wake"; text: string }
  | { type: "attach" }
  | { type: "loadDiff" }
  | { type: "loadDiffFile"; path: string }
  | { type: "markSeen"; head: string }
  | { type: "openWorktree" }
  | { type: "openRepo" }
  | { type: "copy"; text: string }
  | { type: "openExternal"; url: string }
  | { type: "openFile"; path: string }
  | { type: "decide"; kind: "decision" | "lesson"; proposal: string; accept: boolean }
  | { type: "addCriterion"; text: string; step: string }
  | { type: "confirmCriterion"; criterion: string; note: string }
  | { type: "dirty"; body: string }
  | { type: "draft"; requestId: number; body: string; title: string };

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Prüft eine rohe Webview-Nachricht; `null` heißt ignorieren. */
export function parseTicketMessage(raw: unknown): TicketMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const message = raw as Record<string, unknown>;
  const type = message.type;
  if (typeof type !== "string") return null;
  switch (type) {
    case "ready":
    case "refresh":
    case "chooseRepo":
    case "addBlocker":
    case "formulate":
    case "dispatch":
    case "verify":
    case "drop":
    case "attach":
    case "loadDiff":
    case "openWorktree":
    case "openRepo":
      return { type };
    case "saveTitle": {
      const title = text(message.title);
      return title === null ? null : { type, title };
    }
    case "saveBody": {
      const body = text(message.body);
      return body === null ? null : { type, body };
    }
    case "setStatus": {
      const status = text(message.status);
      return status === null ? null : { type, status };
    }
    case "setAssignee": {
      const name = text(message.name);
      return name === null ? null : { type, name };
    }
    case "setBase": {
      const base = text(message.base);
      return base === null ? null : { type, base };
    }
    case "removeBlocker": {
      const id = text(message.id);
      return id === null ? null : { type, id };
    }
    case "comment": {
      const value = text(message.text);
      return value === null ? null : { type, text: value, noWake: message.noWake === true };
    }
    case "accept":
      return { type, prOnly: message.prOnly === true };
    case "addCriterion": {
      const value = text(message.text);
      const step = text(message.step) ?? "";
      if (value === null || !value.trim() || !/^[^\s-][^\s]*$|^$/.test(step)) return null;
      return { type, text: value, step };
    }
    case "confirmCriterion": {
      const criterion = text(message.criterion);
      const note = text(message.note);
      if (criterion === null || note === null || !/^AC-\d+$/.test(criterion) || !note.trim()) return null;
      return { type, criterion, note };
    }
    case "reject": {
      const feedback = text(message.feedback);
      return feedback === null ? null : { type, feedback };
    }
    case "wake": {
      const value = text(message.text);
      return value === null ? null : { type, text: value };
    }
    case "loadDiffFile": {
      const file = text(message.path);
      return file === null ? null : { type, path: file };
    }
    case "markSeen": {
      const head = text(message.head);
      return head === null ? null : { type, head };
    }
    case "copy": {
      const value = text(message.text);
      return value === null ? null : { type, text: value };
    }
    case "openExternal": {
      const url = text(message.url);
      return url === null ? null : { type, url };
    }
    case "openFile": {
      const file = text(message.path);
      return file === null ? null : { type, path: file };
    }
    case "decide": {
      if (message.kind !== "decision" && message.kind !== "lesson") return null;
      const proposal = text(message.proposal);
      if (proposal === null) return null;
      return { type, kind: message.kind, proposal, accept: message.accept === true };
    }
    case "dirty": {
      const body = text(message.body);
      return body === null ? null : { type, body };
    }
    case "draft": {
      const requestId = message.requestId;
      const body = text(message.body);
      const title = text(message.title);
      if (typeof requestId !== "number" || !Number.isFinite(requestId)) return null;
      if (body === null || title === null) return null;
      return { type, requestId, body, title };
    }
    default:
      return null;
  }
}

/**
 * Erlaubte Bildquellen eines Tickets: absolute `cache_path`-Pfade, `path`-Werte
 * und die alten relativen Verweise (`data/fabric/attachments/…`). Wert ist der
 * absolute Pfad, der als Webview-Ressource gelesen werden darf.
 */
export function attachmentSources(ticket: Ticket | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const id = String(ticket?.id ?? "").trim();
  if (!id) return map;
  for (const item of ticket?.attachments ?? []) {
    const cache = String(item?.cache_path ?? "").trim();
    const raw = String(item?.path ?? "").trim();
    const target = cache || raw;
    if (!target) continue;
    if (raw) map.set(raw, target);
    if (cache) map.set(cache, cache);
    const name = String(item?.name ?? "").trim();
    if (name) map.set(`data/fabric/attachments/${id}/${name}`, target);
    const base = target.split("/").pop();
    if (base) map.set(`data/fabric/cache/attachments/${id}/${base}`, target);
    const position = Number(item?.position);
    if (name && Number.isFinite(position) && position > 0) {
      map.set(`data/fabric/cache/attachments/${id}/${position}-${name}`, target);
    }
  }
  return map;
}

/** Nur vorhandene, lokale Nachweise sind als Bild erlaubt. */
export function proofSources(diff: Diff | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const proof of diff?.proofs ?? []) {
    const file = String(proof?.path ?? "").trim();
    if (file && proof?.image && proof?.exists) map.set(file, file);
  }
  return map;
}

/** Verzeichnisse für `localResourceRoots`, ohne Duplikate. */
export function resourceRoots(paths: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const file of paths) {
    const value = String(file ?? "").trim();
    if (!value) continue;
    seen.add(path.dirname(value));
  }
  return [...seen];
}

/** Eine Zeile fürs Ergebnis-Toast: erste nichtleere Zeile, höchstens 160 Zeichen. */
export function resultLine(stdout: string | null | undefined, stderr = ""): string {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines.length ? lines[lines.length - 1] : String(stderr ?? "").split(/\r?\n/).find((part) => part.trim())?.trim() ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** Nachrichten, die einen Schreibvorgang auslösen (für Busy-Anzeige). */
export function writeAction(message: TicketMessage): string | null {
  switch (message.type) {
    case "saveTitle":
    case "saveBody":
    case "setStatus":
    case "setAssignee":
    case "setBase":
    case "chooseRepo":
    case "addBlocker":
    case "removeBlocker":
    case "comment":
    case "formulate":
    case "dispatch":
    case "verify":
    case "accept":
    case "reject":
    case "drop":
    case "wake":
    case "attach":
    case "decide":
    case "addCriterion":
    case "confirmCriterion":
      return message.type;
    default:
      return null;
  }
}

/** Ticket-Liste für `dispatchBlockers`; fehlende Einträge ergänzen das Ticket selbst. */
export function ticketEntries(tickets: TicketEntry[] | null | undefined, ticket: Ticket): TicketEntry[] {
  const list = Array.isArray(tickets) ? [...tickets] : [];
  if (!list.some((entry) => entry?.id === ticket.id)) {
    list.push({
      id: ticket.id,
      title: ticket.title,
      status: ticket.status,
      parent: ticket.parent,
      assignee: ticket.assignee,
      repo: ticket.repo,
      branch: ticket.branch,
      updated_at: ticket.updated_at,
      comment_count: ticket.comments?.length ?? 0,
      waiting: ticket.waiting ?? [],
      blocked_by: ticket.blocked_by ?? [],
      checks: ticket.checks?.state ?? null,
      verdict: ticket.verdict?.state ?? null,
      stall: null,
      last_comment: null,
      sessions: [],
      team: "",
      fabric: "",
      max_cost: ticket.max_cost,
      cost: ticket.cost,
      waits: ticket.waits,
    });
  }
  return list;
}

/** Nachweise als Datei-Link, Bilder nur, wenn vorhanden. */
export function proofLabel(proof: DiffProof): string {
  return String(proof?.name ?? "").trim() || path.basename(String(proof?.path ?? "")) || "Nachweis";
}
