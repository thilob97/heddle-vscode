// Tickets als TreeView: Gruppen je Stufe, Eintrag mit Zuständigem, Alter und
// Statusfarbe. Die Beschreibung der Ansicht zeigt die aktiven Filter.

import * as vscode from "vscode";

import {
  STAGES,
  STATUS_WORDS,
  filterTickets,
  relativeTime,
  stallLabel,
  stallReason,
  statusWord,
} from "./model";
import type { HeddleState } from "./state";
import type { TicketEntry } from "./types";

const STATUS_COLORS: Record<string, string> = {
  draft: "descriptionForeground",
  todo: "charts.blue",
  doing: "charts.yellow",
  review: "charts.purple",
  done: "charts.green",
  dropped: "charts.red",
};

export class TicketItem extends vscode.TreeItem {
  constructor(readonly ticketId: string, readonly entry: TicketEntry) {
    super(`${entry.id} · ${entry.title}`, vscode.TreeItemCollapsibleState.None);
    this.id = `ticket.${entry.id}`;
    this.description = `${entry.assignee || "—"} · ${relativeTime(entry.updated_at)}`;
    this.tooltip = tooltipOf(entry);
    const waiting = (entry.waiting ?? []).includes("mensch");
    const stalled = entry.stall?.attention === true;
    const icon = waiting ? "bell-dot" : stalled ? "warning" : "circle-filled";
    const color = stalled
      ? "charts.yellow"
      : STATUS_COLORS[entry.status] ?? "descriptionForeground";
    this.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
    this.contextValue = `heddle.ticket.${entry.status}`;
    this.command = {
      command: "heddle.openTicket",
      title: "Ticket öffnen",
      arguments: [entry.id],
    };
  }
}

function tooltipOf(entry: TicketEntry): string {
  const lines = [
    entry.title,
    `${statusWord(entry.status)}${entry.assignee ? ` · ${entry.assignee}` : ""}`,
  ];
  if (entry.repo) lines.push(`Repo: ${entry.repo}${entry.branch ? ` · ${entry.branch}` : ""}`);
  if (entry.waiting?.includes("mensch")) lines.push("wartet auf dich");
  const stall = stallLabel(entry.stall);
  if (stall) {
    const reason = stallReason(entry.stall);
    lines.push(reason ? `${stall} · ${reason}` : stall);
  }
  const comment = entry.last_comment;
  if (comment?.text) {
    lines.push(`${comment.author ?? "—"}: ${comment.text}`);
  }
  return lines.join("\n\n");
}

function setupItem(): vscode.TreeItem {
  const item = new vscode.TreeItem("heddle nicht gefunden", vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("charts.yellow"));
  item.command = { command: "heddle.selectBinary", title: "heddle-Pfad wählen" };
  return item;
}

interface Group {
  key: string;
  label: string;
  tickets: TicketEntry[];
}

export class TicketsProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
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
    if (element instanceof TicketItem) return [];
    if (element instanceof vscode.TreeItem && element.id?.startsWith("tickets.group.")) {
      const key = element.id.slice("tickets.group.".length);
      const group = this.groups().find((item) => item.key === key);
      return group ? group.tickets.map((ticket) => new TicketItem(ticket.id, ticket)) : [];
    }
    return this.groups().map((group) => {
      const collapsed = group.key === "done" || group.key === "dropped";
      const item = new vscode.TreeItem(
        group.label,
        collapsed
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.Expanded,
      );
      item.id = `tickets.group.${group.key}`;
      item.contextValue = "heddle.tickets.group";
      return item;
    });
  }

  private groups(): Group[] {
    const snapshot = this.state?.snapshot;
    const filters = this.state?.filters;
    if (!snapshot || !filters) return [];
    const visible = filterTickets(snapshot.tickets, filters, snapshot.roster);
    const stages = [...STAGES];
    if (filters.includeDropped) {
      stages.push({ key: "dropped", label: STATUS_WORDS.dropped });
    }
    return stages.map((stage) => ({
      key: stage.key,
      label: stage.label,
      tickets: visible
        .filter((ticket) => ticket.status === stage.key)
        .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)),
    }));
  }
}
