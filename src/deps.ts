// Gemeinsame Abhängigkeiten der Panels und Befehle: Zustand, CLI und Kontext.
// Diesen Typ definiert die Seitenleiste; die Panels importieren ihn.

import * as vscode from "vscode";

import type { Heddle } from "./cli";
import type { HeddleState } from "./state";

export interface HeddleDeps {
  context: vscode.ExtensionContext;
  state: HeddleState;
  heddle: Heddle;
}

/** `heddle.actor` für Schreibaktionen; leer oder unbrauchbar ⇒ `mensch`. */
export function actor(): string {
  const configured = vscode.workspace.getConfiguration("heddle").get<string>("actor", "mensch");
  const name = String(configured ?? "").trim();
  return name || "mensch";
}

/** `heddle.doneLimit` für das Board; ungültige Werte ⇒ 20. */
export function doneLimit(): number {
  const configured = vscode.workspace.getConfiguration("heddle").get<number>("doneLimit", 20);
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 20;
}
