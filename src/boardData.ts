// Reine Datenhilfen des Boards: Normalisierung der Webview-Nachrichten und
// Anzeigewerte, die direkt testbar bleiben und kein DOM brauchen.

import type { Filters } from "./model";
import type { Roster } from "./types";

export function normalizeFilters(raw: unknown): Filters {
  const value = (raw ?? {}) as Partial<Record<keyof Filters, unknown>>;
  return {
    fabric: typeof value.fabric === "string" ? value.fabric : "",
    team: typeof value.team === "string" ? value.team : "",
    repo: typeof value.repo === "string" ? value.repo : "",
    search: typeof value.search === "string" ? value.search : "",
    includeDropped: value.includeDropped === true,
  };
}

export function normalizeRoster(raw: unknown): Roster {
  const value = (raw ?? {}) as Partial<Roster>;
  return {
    team: typeof value.team === "string" ? value.team : "",
    agents: Array.isArray(value.agents) ? value.agents : [],
    blueprints: Array.isArray(value.blueprints) ? value.blueprints : [],
    teams: Array.isArray(value.teams) ? value.teams : [],
    fabrics: Array.isArray(value.fabrics) ? value.fabrics : [],
  };
}

/** Rollenfarbe c1–c6 aus dem Roster, sonst stabil aus dem Namen abgeleitet. */
export function roleClass(roster: Roster | null | undefined, name: string): string {
  const color =
    roster?.agents?.find((agent) => agent?.name === name)?.color ??
    roster?.blueprints?.find((blueprint) => blueprint?.name === name)?.color;
  if (typeof color === "string" && /^c[1-6]$/.test(color)) return color;
  let hash = 0;
  for (const character of name) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  return `c${(hash % 6) + 1}`;
}

/** Listenpreis wie im Lesemodell: ab einem Cent zwei, darunter vier Stellen. */
export function formatCost(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 0.01) return `$${value.toFixed(2)}`;
  if (value > 0) return `$${value.toFixed(4)}`;
  return "$0.00";
}

/** Geprüfte Nachricht der Board-Webview; Unbekanntes wird verworfen. */
export type BoardCommand =
  | { type: "ready" }
  | { type: "newTicket" }
  | { type: "refresh" }
  | { type: "openTicket"; id: string }
  | { type: "filters"; filters: Partial<Filters> };

export function parseBoardCommand(value: unknown): BoardCommand | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  switch (raw.type) {
    case "ready":
      return { type: "ready" };
    case "newTicket":
      return { type: "newTicket" };
    case "refresh":
      return { type: "refresh" };
    case "openTicket":
      return typeof raw.id === "string" && raw.id ? { type: "openTicket", id: raw.id } : null;
    case "filters": {
      if (!raw.filters || typeof raw.filters !== "object") return null;
      const source = raw.filters as Record<string, unknown>;
      const filters: Partial<Filters> = {};
      for (const key of ["fabric", "team", "repo", "search"] as const) {
        if (typeof source[key] === "string") filters[key] = source[key];
      }
      if (typeof source.includeDropped === "boolean") filters.includeDropped = source.includeDropped;
      return Object.keys(filters).length ? { type: "filters", filters } : null;
    }
    default:
      return null;
  }
}
