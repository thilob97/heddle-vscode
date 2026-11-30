// Board-Panel: ein Webview mit allen Tickets, Filtern und Roster. Die Webview
// filtert clientseitig; Filteränderungen kommen zurück und werden im Zustand
// gespeichert, damit Seitenleiste und weitere Board-Panels gleichziehen.

import * as crypto from "node:crypto";
import * as vscode from "vscode";

import { doneLimit, type HeddleDeps } from "./deps";
import type { Filters } from "./model";
import { EMPTY_ROSTER } from "./state";

const VIEW_TYPE = "heddle.board";

/** Bekannte Nachrichten der Webview; alles andere wird ignoriert. */
type BoardMessage =
  | { type: "ready" }
  | { type: "openTicket"; id: string }
  | { type: "newTicket" }
  | { type: "refresh" }
  | { type: "filters"; filters: Partial<Filters> };

function readFilters(value: unknown): Partial<Filters> | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const filters: Partial<Filters> = {};
  for (const key of ["fabric", "team", "repo", "search"] as const) {
    if (typeof raw[key] === "string") filters[key] = raw[key];
  }
  if (typeof raw.includeDropped === "boolean") filters.includeDropped = raw.includeDropped;
  return Object.keys(filters).length ? filters : null;
}

function readMessage(value: unknown): BoardMessage | null {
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
      const filters = readFilters(raw.filters);
      return filters ? { type: "filters", filters } : null;
    }
    default:
      return null;
  }
}

function pageHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", "style.css"),
  );
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", "board.js"),
  );
  const token = crypto.randomBytes(16).toString("hex");
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${token}'`,
    `font-src ${webview.cspSource}`,
  ].join("; ");
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${styleUri}">
<title>Heddle Board</title>
</head>
<body>
<div id="app"></div>
<script nonce="${token}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class BoardPanel {
  static current: BoardPanel | undefined;

  static createOrShow(deps: HeddleDeps): BoardPanel {
    if (BoardPanel.current) {
      BoardPanel.current.panel.reveal(vscode.ViewColumn.One);
      BoardPanel.current.postState();
      return BoardPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      "Heddle Board",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: false,
        localResourceRoots: [vscode.Uri.joinPath(deps.context.extensionUri, "dist", "webview")],
      },
    );
    BoardPanel.current = new BoardPanel(panel, deps);
    return BoardPanel.current;
  }

  /** Schließt ein offenes Board; beim Deaktivieren der Erweiterung. */
  static close(): void {
    BoardPanel.current?.panel.dispose();
  }

  private readonly disposables: vscode.Disposable[] = [];
  private disposed = false;

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly deps: HeddleDeps,
  ) {
    this.panel.webview.html = pageHtml(this.panel.webview, deps.context.extensionUri);

    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((value: unknown) => {
        void this.handle(readMessage(value));
      }),
      this.panel.onDidChangeViewState(() => {
        if (this.panel.visible) this.postState();
      }),
      this.panel.onDidDispose(() => this.dispose()),
      deps.state.onDidChange(() => this.postState()),
    );
  }

  private async handle(message: BoardMessage | null): Promise<void> {
    if (!message || this.disposed) return;
    switch (message.type) {
      case "ready":
        this.postState();
        break;
      case "openTicket":
        await vscode.commands.executeCommand("heddle.openTicket", message.id);
        break;
      case "newTicket":
        await vscode.commands.executeCommand("heddle.newTicket");
        break;
      case "refresh":
        this.postBusy("refresh", true);
        try {
          await this.deps.state.refresh();
        } finally {
          this.postBusy("refresh", false);
        }
        break;
      case "filters":
        await this.deps.state.setFilters(message.filters);
        break;
    }
  }

  private postState(): void {
    if (this.disposed) return;
    const snapshot = this.deps.state.snapshot;
    void this.panel.webview.postMessage({
      type: "state",
      tickets: snapshot?.tickets ?? [],
      roster: snapshot?.roster ?? EMPTY_ROSTER,
      filters: this.deps.state.filters,
      doneLimit: doneLimit(),
      error: this.deps.state.error,
    });
  }

  private postBusy(action: string, on: boolean): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage({ type: "busy", action, on });
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (BoardPanel.current === this) BoardPanel.current = undefined;
    for (const item of this.disposables.splice(0)) item.dispose();
    this.panel.dispose();
  }
}

/** Öffnet das Board oder zeigt das vorhandene Panel. */
export function showBoard(deps: HeddleDeps): void {
  BoardPanel.createOrShow(deps);
}
