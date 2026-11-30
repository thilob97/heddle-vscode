// Reine Auswahl- und Beschriftungslogik der Filter-QuickPick und der
// Tickets-Ansicht. Kein `vscode`-Import.

import type { Filters } from "./model";
import type { Roster } from "./types";

/** Fabric-Namen aus `fabrics` und den Teams, ohne Doppel, sortiert. */
export function fabricChoices(roster: Roster | null | undefined): string[] {
  const names = new Set<string>();
  for (const fabric of roster?.fabrics ?? []) {
    if (fabric?.name) names.add(fabric.name);
  }
  for (const team of roster?.teams ?? []) {
    if (team?.fabric) names.add(team.fabric);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Team-Namen, bei gesetzter Fabric nur deren Teams, in Roster-Reihenfolge. */
export function teamChoices(roster: Roster | null | undefined, fabric: string): string[] {
  const names = new Set<string>();
  for (const team of roster?.teams ?? []) {
    if (!team?.name) continue;
    if (fabric && team.fabric !== fabric) continue;
    names.add(team.name);
  }
  return [...names];
}

/** Repos der passenden Teams (Fabric und Team), ohne Doppel, sortiert. */
export function repoChoices(
  roster: Roster | null | undefined,
  fabric: string,
  team: string,
): string[] {
  const repos = new Set<string>();
  for (const entry of roster?.teams ?? []) {
    if (!entry) continue;
    if (fabric && entry.fabric !== fabric) continue;
    if (team && entry.name !== team) continue;
    for (const repo of entry.repos ?? []) {
      if (repo) repos.add(repo);
    }
  }
  return [...repos].sort((a, b) => a.localeCompare(b));
}

/** Beschreibung der Tickets-Ansicht: aktive Filter oder „Alle Fabrics“. */
export function filtersDescription(filters: Filters): string {
  const parts: string[] = [];
  if (filters.fabric) parts.push(filters.fabric);
  if (filters.team) parts.push(filters.team);
  if (filters.repo) parts.push(filters.repo);
  const search = filters.search.trim();
  if (search) parts.push(`Suche: ${search}`);
  if (filters.includeDropped) parts.push("mit Verworfenen");
  return parts.length ? parts.join(" · ") : "Alle Fabrics";
}

/** Erste 60 Zeichen eines Freitexts für die Posteingangszeile. */
export function inboxText(text: string | null | undefined): string {
  return String(text ?? "").slice(0, 60);
}
