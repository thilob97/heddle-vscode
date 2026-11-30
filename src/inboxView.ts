// Posteingang als TreeView: Gruppen nach Art, je Eintrag Ticket, Text, Herkunft
// und Zeit. Die Aktionen liegen als Befehle in den Menüs.

import * as vscode from "vscode";

import { inboxText } from "./filters";
import {
  inboxGroups,
  proposalConsequences,
  relativeTime,
  type InboxGroup,
} from "./model";
import type { HeddleState } from "./state";
import type { InboxEntry } from "./types";

const ICONS: Record<string, { id: string; color?: string }> = {
  review: { id: "check", color: "charts.purple" },
  question: { id: "comment", color: "charts.blue" },
  attention: { id: "warning", color: "charts.yellow" },
  decision: { id: "verified", color: "charts.green" },
  lesson: { id: "lightbulb", color: "charts.orange" },
  approval: { id: "play", color: "charts.green" },
};

export class InboxItem extends vscode.TreeItem {
  constructor(readonly entry: InboxEntry) {
    super(`${entry.ticket || "—"} · ${inboxText(entry.text)}`, vscode.TreeItemCollapsibleState.None);
    this.id = `inbox.${entry.id}`;
    this.description = `${entry.from || "—"} · ${relativeTime(entry.at)}`;
    this.tooltip = tooltipOf(entry);
    const icon = ICONS[entry.kind] ?? { id: "circle-outline" };
    this.iconPath = new vscode.ThemeIcon(
      icon.id,
      icon.color ? new vscode.ThemeColor(icon.color) : undefined,
    );
    this.contextValue = `heddle.inbox.${entry.kind}`;
    if (entry.ticket) {
      const args: unknown[] = [entry.ticket];
      if (entry.kind === "decision" || entry.kind === "lesson") {
        args.push({ focusCard: entry.proposal ?? "" });
      }
      this.command = {
        command: "heddle.openTicket",
        title: "Ticket öffnen",
        arguments: args,
      };
    }
  }
}

function tooltipOf(entry: InboxEntry): string {
  const lines = [entry.text || ""];
  const reason = String(entry.reason ?? "").trim();
  if (reason) lines.push(`Grund: ${reason}`);
  if (entry.kind === "decision" || entry.kind === "lesson") {
    const consequences = proposalConsequences(entry.kind);
    lines.push(`Übernehmen: ${consequences.accept}`);
    lines.push(`Ablehnen: ${consequences.reject}`);
  }
  return lines.filter(Boolean).join("\n\n");
}

function setupItem(): vscode.TreeItem {
  const item = new vscode.TreeItem("heddle nicht gefunden", vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));
  item.command = { command: "heddle.selectBinary", title: "heddle-Pfad wählen" };
  return item;
}

export class InboxProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly changed = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly state: HeddleState | null) {}

  refresh(): void {
    this.changed.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (!this.state) {
      return element ? [] : [setupItem()];
    }
    if (element instanceof InboxItem) return [];
    if (element instanceof vscode.TreeItem && element.id?.startsWith("inbox.group.")) {
      const key = element.id.slice("inbox.group.".length);
      const group = this.groups().find((item) => item.key === key);
      return group ? group.entries.map((entry) => new InboxItem(entry)) : [];
    }
    return this.groups().map((group) => {
      const item = new vscode.TreeItem(
        `${group.label} (${group.count})`,
        vscode.TreeItemCollapsibleState.Expanded,
      );
      item.id = `inbox.group.${group.key}`;
      item.contextValue = "heddle.inbox.group";
      return item;
    });
  }

  private groups(): InboxGroup[] {
    return inboxGroups(this.state?.snapshot?.inbox);
  }

  /** Anzahl aller Einträge für das Badge. */
  get count(): number {
    if (!this.state) return 0;
    return this.state.snapshot?.inbox?.length ?? 0;
  }

  /** Leermeldung oder Fehler; `undefined` heißt: keine Meldung. */
  get message(): string | undefined {
    if (!this.state) return undefined;
    if (this.state.error) return this.state.error;
    return this.count === 0 ? "Posteingang ist leer" : undefined;
  }
}
