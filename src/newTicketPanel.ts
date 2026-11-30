// „Neues Ticket“: eigenes Panel mit Reitern für Satz, Vorlage und Issue.
// Der Entwurf bleibt beim Tab-Wechsel erhalten; geschrieben wird über die CLI.

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

import { TIMEOUTS } from "./cli";
import { actor, type HeddleDeps } from "./deps";
import { knownRepos, newArgs } from "./model";
import type { Issue, Roster, Template } from "./types";

interface CreateMessage {
  repo: string;
  sentence: string;
  template: string;
  issue: number | null;
  wake: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asIssue(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString("base64url");
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", "style.css"),
  );
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "webview", "newticket.js"),
  );
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `font-src ${webview.cspSource}`,
  ].join("; ");
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}">
<title>Neues Ticket</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class NewTicketPanel {
  static current: NewTicketPanel | undefined;

  static show(deps: HeddleDeps): void {
    if (NewTicketPanel.current) {
      NewTicketPanel.current.panel.reveal(vscode.ViewColumn.Active);
      return;
    }
    NewTicketPanel.current = new NewTicketPanel(deps);
  }

  static get isOpen(): boolean {
    return NewTicketPanel.current !== undefined;
  }

  /** Nur für Integrationstests: eine Webview-Nachricht zustellen. */
  static async dispatch(raw: unknown): Promise<void> {
    await NewTicketPanel.current?.receive(raw);
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private templates: Template[] = [];
  private templatesLoaded = false;
  private loadingTemplates: Promise<void> | null = null;
  private issuesRepo = "";
  private issues: Issue[] = [];
  private issuesError = "";
  private issuesRequest = 0;
  private busy = false;
  private disposed = false;

  private constructor(private readonly deps: HeddleDeps) {
    this.panel = vscode.window.createWebviewPanel(
      "heddle.newTicket",
      "Neues Ticket",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(deps.context.extensionUri, "dist")],
      },
    );
    this.panel.webview.html = html(this.panel.webview, deps.context.extensionUri);
    this.disposables.push(
      this.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage((message: unknown) => {
        void this.receive(message);
      }),
    );
  }

  private post(message: Record<string, unknown>): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage(message);
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    if (NewTicketPanel.current === this) NewTicketPanel.current = undefined;
  }

  private async receive(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const message = raw as Record<string, unknown>;
    switch (message.type) {
      case "ready":
        await this.sendInit();
        return;
      case "pickFolder":
        await this.pickFolder();
        return;
      case "loadIssues":
        await this.loadIssues(asString(message.repo));
        return;
      case "create":
        await this.create(message);
        return;
      default:
        return;
    }
  }

  private currentRoster(): Roster | undefined {
    return this.deps.state.snapshot?.roster;
  }

  private async sendInit(): Promise<void> {
    const roster = this.currentRoster();
    const workspacePaths = (vscode.workspace.workspaceFolders ?? []).map(
      (folder) => folder.uri.fsPath,
    );
    const repos: string[] = [];
    for (const repo of [...workspacePaths, ...knownRepos(roster)]) {
      if (repo && !repos.includes(repo)) repos.push(repo);
    }
    this.post({
      type: "init",
      repos,
      workspaceRepos: workspacePaths,
      defaultRepo: workspacePaths[0] ?? knownRepos(roster)[0] ?? "",
      templates: this.templates,
      actor: actor(),
    });
    if (!this.templatesLoaded) {
      await this.loadTemplates();
    } else {
      this.post({ type: "templates", list: this.templates });
    }
  }

  private loadTemplates(): Promise<void> {
    if (this.loadingTemplates) return this.loadingTemplates;
    this.loadingTemplates = (async () => {
      try {
        const list = await this.deps.heddle.json<Template[]>(["template", "list", "--json"], {
          timeoutMs: TIMEOUTS.read,
        });
        this.templates = Array.isArray(list) ? list : [];
        this.templatesLoaded = true;
        this.post({ type: "templates", list: this.templates });
      } catch (error) {
        this.templates = [];
        this.post({ type: "templates", error: errorText(error) });
      }
    })().finally(() => {
      this.loadingTemplates = null;
    });
    return this.loadingTemplates;
  }

  private async pickFolder(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: "Repo wählen",
    });
    if (!picked?.length) return;
    this.post({ type: "pickedFolder", path: picked[0].fsPath });
  }

  private async loadIssues(repo: string): Promise<void> {
    const target = repo.trim();
    if (!target) {
      this.post({ type: "issues", repo: target, list: [] });
      return;
    }
    if (target === this.issuesRepo && !this.issuesError) {
      this.post({ type: "issues", repo: target, list: this.issues });
      return;
    }
    const request = ++this.issuesRequest;
    try {
      const list = await this.deps.heddle.json<Issue[]>(
        ["issue", "list", `--repo=${target}`, "--json"],
        { timeoutMs: TIMEOUTS.read },
      );
      if (request !== this.issuesRequest || this.disposed) return;
      this.issuesRepo = target;
      this.issues = Array.isArray(list) ? list : [];
      this.issuesError = "";
      this.post({ type: "issues", repo: target, list: this.issues });
    } catch (error) {
      if (request !== this.issuesRequest || this.disposed) return;
      this.issuesRepo = target;
      this.issues = [];
      this.issuesError = errorText(error);
      this.post({ type: "issues", repo: target, error: this.issuesError });
    }
  }

  private async create(raw: Record<string, unknown>): Promise<void> {
    if (this.busy) return;
    const message: CreateMessage = {
      repo: asString(raw.repo).trim(),
      sentence: asString(raw.sentence),
      template: asString(raw.template),
      issue: asIssue(raw.issue),
      wake: raw.wake !== false,
    };
    if (!message.repo) {
      this.post({ type: "result", ok: false, id: "", message: "Repo fehlt." });
      return;
    }
    if (!message.sentence.trim() && message.issue === null) {
      this.post({
        type: "result",
        ok: false,
        id: "",
        message: "Der Satz für das Ticket ist leer; Satz angeben oder Issue wählen.",
      });
      return;
    }
    if (message.template && message.issue !== null) {
      this.post({
        type: "result",
        ok: false,
        id: "",
        message: "Vorlage und Issue schließen sich aus.",
      });
      return;
    }

    const args = newArgs(message.issue === null ? message.sentence.trim() : "", {
      repo: message.repo,
      wake: message.wake,
      from: actor(),
      template: message.template || null,
      issue: message.issue,
    });
    this.busy = true;
    this.post({ type: "busy", on: true });
    try {
      const result = await this.deps.state.enqueue(() =>
        this.deps.heddle.run(args, { timeoutMs: TIMEOUTS.write }),
      );
      const id = result.stdout.trim().split(/\s+/)[0] ?? "";
      this.post({ type: "result", ok: true, id, message: result.stdout.trim() });
      if (id) {
        await vscode.commands.executeCommand("heddle.openTicket", id);
      }
      this.panel.dispose();
    } catch (error) {
      this.post({
        type: "result",
        ok: false,
        id: "",
        message: errorText(error),
      });
    } finally {
      this.busy = false;
      this.post({ type: "busy", on: false });
    }
  }
}

/** Öffnet das Panel „Neues Ticket“ oder zeigt das vorhandene. */
export function showNewTicket(deps: HeddleDeps): void {
  NewTicketPanel.show(deps);
}
