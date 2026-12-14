// Ticket-Panel: ein Webview je Fenster. Der Host lädt Ticket und Verlauf,
// rendert Markdown und führt alle Schreibaktionen der Webview über die CLI aus.
// Die Webview selbst kennt keine CLI; sie schickt geprüfte Nachrichten.

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import { HeddleError, TIMEOUTS } from "./cli";
import type { HeddleDeps } from "./deps";
import { actor } from "./deps";
import { renderMarkdown } from "./html";
import {
  FORMULATE_COMMENT,
  acceptArgs,
  commentArgs,
  criteriaEditable,
  criterionAddArgs,
  criterionConfirmArgs,
  evidenceGate,
  evidenceView,
  pipelineStepNames,
  decideConfirmArgs,
  decideRejectArgs,
  diffArgs,
  diffFileArgs,
  dispatchBlockers,
  dropArgs,
  editArgs,
  knownRepos,
  lessonArgs,
  prUrl,
  rejectArgs,
  wakeArgs,
} from "./model";
import {
  attachmentSources,
  parseTicketMessage,
  proofSources,
  resultLine,
  ticketEntries,
  writeAction,
  type TicketMessage,
} from "./ticketLogic";
import type { Diff, EventRow, Evidence, Roster, Ticket, TicketEntry } from "./types";

const EMPTY_ROSTER: Roster = Object.freeze({
  team: "",
  agents: [],
  blueprints: [],
  teams: [],
  fabrics: [],
});

const VIEW_TYPE = "heddle.ticket";

interface Rendered {
  body: string;
  comments: Record<string, string>;
  attachmentUris: Record<string, string>;
}

interface LoadedState {
  ticket: Ticket | null;
  tickets: TicketEntry[];
  events: EventRow[];
  roster: Roster;
  changes: Diff | null;
  seenHead: string;
  busy: Record<string, boolean>;
  error: string;
  eventsSupported: boolean;
  home: string;
  rendered: Rendered;
  pipelineSteps: string[];
}

function errorText(error: unknown): string {
  if (error instanceof HeddleError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

const TICKET_CSS = `
#app { padding: 12px 16px 24px; }
.tk-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(260px, 340px); gap: 16px; align-items: start; }
.tk-main, .tk-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.tk-titlebar { display: flex; align-items: center; gap: 8px; }
.tk-title { flex: 1; min-width: 0; font-size: 18px; font-weight: 600; padding: 6px 8px; color: var(--vscode-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 6px; }
.tk-id { color: var(--vscode-descriptionForeground); font-size: 12px; white-space: nowrap; }
.tk-panel { border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #444)); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.tk-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.tk-panel-head h2 { font-size: 13px; font-weight: 600; margin: 0; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); }
.tk-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tk-muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
.tk-link { background: none; border: none; color: var(--vscode-textLink-foreground); cursor: pointer; padding: 0; font-size: 12px; }
.tk-link:hover { text-decoration: underline; }
.tk-link:disabled { color: var(--vscode-disabledForeground); cursor: default; text-decoration: none; }
.tk-danger { color: var(--vscode-errorForeground); }
.tk-button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid transparent; border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.tk-button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
.tk-button:disabled { opacity: .5; cursor: default; }
.tk-button.tk-loading::after { content: ""; display: inline-block; width: 10px; height: 10px; margin-left: 6px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; vertical-align: -1px; animation: tk-spin .7s linear infinite; }
@keyframes tk-spin { to { transform: rotate(360deg); } }
.tk-primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.tk-primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
.tk-danger.tk-button, .tk-button.tk-danger { background: transparent; border-color: var(--vscode-errorForeground); color: var(--vscode-errorForeground); }
.tk-cards { display: flex; flex-direction: column; gap: 8px; }
.tk-section-title { font-size: 13px; font-weight: 600; margin: 0; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); }
.tk-card { border: 1px solid var(--vscode-widget-border, #444); border-left: 3px solid var(--vscode-charts-yellow); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.tk-card-accepted { border-left-color: var(--vscode-charts-green); }
.tk-card-rejected { border-left-color: var(--vscode-charts-red); }
.tk-card-focus { outline: 2px solid var(--vscode-focusBorder); }
.tk-card-head { display: flex; gap: 8px; align-items: center; }
.tk-card-question { margin: 0; font-size: 14px; }
.tk-card-context { margin: 0; }
.tk-card-consequences p { margin: 2px 0; font-size: 12px; }
.tk-badge { border-radius: 999px; padding: 1px 8px; font-size: 11px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.tk-badge.tk-lesson { background: var(--vscode-charts-purple); color: #fff; }
.tk-badge.tk-decision { background: var(--vscode-charts-blue); color: #fff; }
.tk-markdown { font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.tk-markdown p { margin: 0 0 8px; }
.tk-markdown img { max-width: 100%; }
.tk-markdown pre { background: var(--vscode-textCodeBlock-background); padding: 8px; border-radius: 6px; overflow-x: auto; }
.tk-markdown code { font-family: var(--vscode-editor-font-family, monospace); }
.mention { color: var(--vscode-textLink-foreground); }
.tk-history { display: flex; flex-direction: column; gap: 10px; max-height: 55vh; overflow-y: auto; }
.tk-comment-row { display: flex; flex-direction: column; gap: 4px; }
.tk-comment-head { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.tk-avatar { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 600; background: var(--vscode-charts-blue); color: #fff; }
.tk-wake { font-size: 12px; color: var(--vscode-descriptionForeground); border-left: 2px solid var(--vscode-widget-border, #444); padding-left: 8px; }
.tk-comment { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--vscode-widget-border, #444); padding-top: 8px; }
.tk-comment textarea, .tk-body-edit textarea, #tk-body-input { width: 100%; min-height: 72px; resize: vertical; box-sizing: border-box; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 6px; padding: 6px 8px; font-family: inherit; }
.tk-mention-wrap { position: relative; }
.tk-mentions { position: absolute; left: 8px; bottom: 100%; z-index: 5; background: var(--vscode-editorSuggestWidget-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-editorSuggestWidget-border, #444); border-radius: 6px; display: flex; flex-direction: column; min-width: 160px; max-height: 180px; overflow-y: auto; }
.tk-mention { background: none; border: none; color: var(--vscode-foreground); text-align: left; padding: 4px 8px; cursor: pointer; font-size: 12px; }
.tk-mention.tk-active, .tk-mention:hover { background: var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground)); }
.tk-check { display: inline-flex; gap: 4px; align-items: center; font-size: 12px; }
.tk-comment-actions { justify-content: flex-end; }
.tk-field { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; border-bottom: 1px solid var(--vscode-widget-border, rgba(255,255,255,.08)); }
.tk-field:last-child { border-bottom: none; }
.tk-field-label { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); }
.tk-field-value { font-size: 13px; overflow-wrap: anywhere; }
.tk-select, .tk-input { width: 100%; box-sizing: border-box; background: var(--vscode-dropdown-background, var(--vscode-input-background)); color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground)); border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 4px; padding: 4px 6px; font-size: 12px; }
.tk-inline-actions { display: inline-flex; gap: 8px; margin-left: auto; }
.tk-blockers .tk-blocker-list, .tk-wait-list, .tk-attachment-list { display: flex; flex-direction: column; gap: 4px; }
.tk-blocker { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.tk-details pre { max-height: 200px; overflow: auto; }
.tk-pre { background: var(--vscode-textCodeBlock-background); padding: 8px; border-radius: 6px; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; white-space: pre-wrap; }
.tk-wait { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
.tk-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.tk-chip { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.tk-attachment-image { max-width: 100%; max-height: 160px; border-radius: 6px; cursor: pointer; object-fit: contain; align-self: flex-start; }
.tk-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; background: var(--vscode-descriptionForeground); }
.tk-dot.tk-pass { background: var(--vscode-charts-green); }
.tk-dot.tk-fail { background: var(--vscode-charts-red); }
.tk-dot.tk-stale { background: var(--vscode-charts-yellow); }
.tk-badge { display: inline-block; padding: 0 6px; border-radius: 4px; font-size: 11px; line-height: 18px; white-space: nowrap; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.tk-badge.tk-pass { background: color-mix(in srgb, var(--vscode-charts-green) 22%, transparent); color: var(--vscode-charts-green); }
.tk-badge.tk-stale { background: color-mix(in srgb, var(--vscode-charts-yellow) 22%, transparent); color: var(--vscode-charts-yellow); }
.tk-badge.tk-fail { background: color-mix(in srgb, var(--vscode-charts-red) 22%, transparent); color: var(--vscode-charts-red); }
.tk-criteria { gap: 6px; }
.tk-criteria-head, .tk-criteria-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.tk-criterion { display: flex; flex-direction: column; gap: 2px; }
.tk-criterion-top, .tk-criterion-sub, .tk-criterion-form { display: flex; align-items: center; gap: 6px; min-width: 0; }
.tk-criterion-sub, .tk-criterion-form { padding-left: 14px; }
.tk-criterion-id { flex: none; width: 34px; }
.tk-criterion-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tk-criterion-proof { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tk-criterion-form .tk-input, .tk-criterion-add .tk-select { flex: 1; min-width: 0; }
.tk-criterion-add { display: flex; flex-direction: column; gap: 6px; }
.tk-criteria-summary { font-size: 12px; }
.tk-ok { color: var(--vscode-charts-green); }
.tk-warn { color: var(--vscode-charts-yellow); }
.tk-actions { display: flex; flex-wrap: wrap; gap: 8px; position: sticky; bottom: 0; padding: 8px 0; background: var(--vscode-editor-background); }
.tk-file-list { display: flex; flex-direction: column; gap: 4px; }
.tk-file { border: 1px solid var(--vscode-widget-border, #444); border-radius: 6px; overflow: hidden; }
.tk-file-head { display: flex; justify-content: space-between; gap: 8px; width: 100%; background: none; border: none; color: var(--vscode-foreground); padding: 5px 8px; font-size: 12px; cursor: pointer; text-align: left; }
.tk-file-head:hover { background: var(--vscode-list-hoverBackground); }
.tk-file-path { overflow-wrap: anywhere; }
.tk-diff { margin: 0; padding: 8px; background: var(--vscode-textCodeBlock-background); font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; overflow-x: auto; max-height: 420px; }
.tk-diff-line { display: block; white-space: pre; }
.tk-diff-add { color: var(--vscode-charts-green); }
.tk-diff-del { color: var(--vscode-charts-red); }
.tk-diff-hunk { color: var(--vscode-charts-purple); }
.tk-diff-meta { color: var(--vscode-descriptionForeground); }
.tk-commits, .tk-proofs { display: flex; flex-direction: column; gap: 4px; }
.tk-commits h3, .tk-proofs h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); margin: 8px 0 2px; }
.tk-commit { display: flex; gap: 8px; align-items: baseline; font-size: 12px; flex-wrap: wrap; }
.tk-proof-image { max-width: 100%; max-height: 200px; border-radius: 6px; cursor: pointer; object-fit: contain; align-self: flex-start; }
.tk-banner { position: fixed; top: 0; left: 0; right: 0; z-index: 10; display: flex; gap: 8px; align-items: center; justify-content: space-between; background: var(--vscode-inputValidation-errorBackground, var(--vscode-errorForeground)); color: var(--vscode-inputValidation-errorForeground, #fff); padding: 8px 12px; font-size: 12px; }
.tk-error-text { color: var(--vscode-errorForeground); font-size: 12px; margin: 4px 0; }
.tk-toast { position: fixed; right: 16px; bottom: 16px; z-index: 10; background: var(--vscode-notifications-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-notifications-border, #444); border-radius: 8px; padding: 8px 12px; font-size: 12px; max-width: 60vw; }
.tk-toast-ok { border-left: 3px solid var(--vscode-charts-green); }
@media (max-width: 760px) {
  .tk-layout { grid-template-columns: minmax(0, 1fr); }
  #app { padding: 8px; }
}
`;

function htmlShell(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString("base64");
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview", "style.css"));
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview", "ticket.js"));
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<link rel="stylesheet" href="${styleUri}">
<style>${TICKET_CSS}</style>
<title>Ticket</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class TicketPanel implements vscode.Disposable {
  private static current: TicketPanel | undefined;

  static show(deps: HeddleDeps, id: string, opts: { review?: boolean; focusCard?: string }): void {
    if (this.current) {
      void this.current.open(deps, id, opts);
      return;
    }
    this.current = new TicketPanel(deps);
    void this.current.open(deps, id, opts);
  }

  static reload(deps?: HeddleDeps): void {
    const panel = this.current;
    if (!panel) return;
    if (deps) panel.deps = deps;
    void panel.reload();
  }

  static disposeCurrent(): void {
    this.current?.dispose();
    this.current = undefined;
  }

  /** Nur für Integrationstests: das offene Ticket-Panel. */
  static get openTicket(): { id: string; review: boolean; loaded: boolean } | null {
    const panel = this.current;
    if (!panel) return null;
    return {
      id: panel.id,
      review: panel.review,
      loaded: panel.ticket !== null && panel.ticket.id === panel.id,
    };
  }

  /** Nur für Integrationstests: eine geprüfte Webview-Nachricht zustellen. */
  static async dispatch(raw: unknown): Promise<void> {
    const panel = this.current;
    if (!panel) return;
    const message = parseTicketMessage(raw);
    if (message) await panel.handle(message);
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly listener: vscode.Disposable;
  private disposed = false;
  private webviewReady = false;
  private loading = 0;
  private id = "";
  private review = false;
  private focusCard = "";
  private changesFocus = false;
  private ticket: Ticket | null = null;
  private events: EventRow[] = [];
  private changes: Diff | null = null;
  private rendered: Rendered = { body: "", comments: {}, attachmentUris: {} };
  private error = "";
  private readonly busy = new Set<string>();
  private readonly diffFiles = new Map<string, string>();
  private readonly diffErrors = new Map<string, string>();
  private proofUris: Record<string, string> = {};
  private pipelineSteps: string[] = [];
  private pipelineStepsFor = "";
  private attachmentTargets: string[] = [];
  private draftBody: string | null = null;
  private dirtyTitle = false;
  private draftCounter = 0;
  private readonly draftWaiters = new Map<
    number,
    (value: { body: string; title: string } | null) => void
  >();

  private constructor(public deps: HeddleDeps) {
    this.panel = vscode.window.createWebviewPanel(VIEW_TYPE, "Ticket", vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [deps.context.extensionUri],
    });
    this.panel.webview.html = htmlShell(this.panel.webview, deps.context.extensionUri);
    this.listener = deps.state.onDidChange(() => {
      if (!this.disposed) void this.reload();
    });
    this.panel.webview.onDidReceiveMessage((raw: unknown) => {
      const message = parseTicketMessage(raw);
      if (message) void this.handle(message);
    });
    this.panel.onDidDispose(() => this.dispose());
  }

  private async open(
    deps: HeddleDeps,
    id: string,
    opts: { review?: boolean; focusCard?: string },
  ): Promise<void> {
    this.deps = deps;
    this.panel.reveal(vscode.ViewColumn.Active);
    if (id && id !== this.id) {
      if (this.hasDirty()) {
        const decision = await this.resolveDirty();
        if (decision === "cancel") return;
      }
      this.id = id;
      this.ticket = null;
      this.events = [];
      this.rendered = { body: "", comments: {}, attachmentUris: {} };
      this.draftBody = null;
      this.dirtyTitle = false;
      this.diffFiles.clear();
      this.diffErrors.clear();
      this.changes = null;
      this.proofUris = {};
    }
    this.review = opts.review === true;
    if (opts.focusCard) this.focusCard = opts.focusCard;
    await this.load();
    if (this.focusCard && this.webviewReady) {
      this.send({ type: "focus", target: "cards", proposal: this.focusCard });
      this.focusCard = "";
    }
  }

  private async reload(): Promise<void> {
    if (this.disposed || !this.id) return;
    await this.load();
  }

  private hasDirty(): boolean {
    if (!this.ticket) return false;
    if (this.draftBody !== null && this.draftBody !== (this.ticket.body ?? "")) return true;
    return this.dirtyTitle;
  }

  private async load(): Promise<void> {
    const seq = ++this.loading;
    const id = this.id;
    try {
      const loaded = await this.deps.state.loadTicket(id);
      if (seq !== this.loading || this.disposed) return;
      this.ticket = loaded.ticket;
      this.events = loaded.events;
      this.error = "";
      const showDiff = this.ticket.status === "review" && !!this.ticket.branch;
      const focusChanges = this.review;
      this.review = false;
      if (!showDiff && this.changes && this.changes.id !== id) {
        this.changes = null;
        this.proofUris = {};
      }
      this.computeRendered();
      if (criteriaEditable(this.ticket.status)) await this.loadPipelineSteps(this.ticket.repo ?? "");
      if (showDiff) await this.loadDiff(focusChanges);
      if (seq !== this.loading || this.disposed) return;
      this.panel.title = `${this.ticket.id} · ${this.ticket.title}`;
      this.sendState();
    } catch (error) {
      if (seq !== this.loading || this.disposed) return;
      this.error = errorText(error);
      this.sendState();
    }
  }

  private computeRendered(): void {
    const ticket = this.ticket;
    const webview = this.panel.webview;
    const sources = attachmentSources(ticket);
    const toUri = (file: string): string => {
      const target = sources.get(file) ?? file;
      return webview.asWebviewUri(vscode.Uri.file(target)).toString();
    };
    const options = { attachmentPaths: new Set(sources.keys()), toWebviewUri: toUri };
    const comments: Record<string, string> = {};
    for (const comment of ticket?.comments ?? []) {
      comments[String(comment.n)] = renderMarkdown(comment.text ?? "", options);
    }
    const attachmentUris: Record<string, string> = {};
    const targets: string[] = [];
    for (const attachment of ticket?.attachments ?? []) {
      const target = String(attachment.cache_path || attachment.path || "").trim();
      if (!target) continue;
      const key = String(attachment.cache_path || attachment.path);
      attachmentUris[key] = webview.asWebviewUri(vscode.Uri.file(target)).toString();
      targets.push(target);
    }
    this.attachmentTargets = targets;
    this.rendered = {
      body: renderMarkdown(ticket?.body ?? "", options),
      comments,
      attachmentUris,
    };
    this.updateRoots();
  }

  private updateRoots(): void {
    const proofFiles = Object.values(this.proofUris).length
      ? Object.keys(this.proofUris)
      : [];
    const roots = [
      this.deps.context.extensionUri,
      ...[...this.attachmentTargets, ...proofFiles].map((file) => vscode.Uri.file(path.dirname(file))),
    ];
    const unique = new Map(roots.map((uri) => [uri.toString(), uri]));
    this.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [...unique.values()],
    };
  }

  private sendState(): void {
    const snapshot = this.deps.state.snapshot;
    const state: LoadedState = {
      ticket: this.ticket,
      tickets: snapshot?.tickets ?? [],
      events: this.events,
      roster: snapshot?.roster ?? EMPTY_ROSTER,
      changes: this.changes,
      seenHead: this.deps.state.getSeenHead(this.id),
      busy: Object.fromEntries([...this.busy].map((action) => [action, true])),
      error: this.error,
      eventsSupported: this.deps.state.eventsSupported,
      home: this.deps.state.home,
      rendered: this.rendered,
      pipelineSteps: this.pipelineSteps,
    };
    this.send({ type: "state", ...state });
  }

  private send(message: Record<string, unknown>): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage(message);
  }

  private postBusy(action: string, on: boolean): void {
    this.send({ type: "busy", action, on });
  }

  /** Ergebnis ohne Fehlerdialog; für „Prüfung rot“ (Exit 1 ist kein Ausfall). */
  private postQuietResult(action: string, message: string): void {
    this.send({ type: "result", action, ok: false, message, prUrl: "" });
    vscode.window.setStatusBarMessage(`Heddle: ${message}`, 5000);
  }

  private postResult(action: string, ok: boolean, message: string, link?: string): void {
    this.send({ type: "result", action, ok, message, prUrl: link ?? "" });
    if (ok) {
      vscode.window.setStatusBarMessage(`Heddle: ${message}`, 3000);
    } else {
      void vscode.window
        .showErrorMessage(message, "Ausgabe zeigen")
        .then((choice) => {
          if (choice === "Ausgabe zeigen") void vscode.commands.executeCommand("heddle.showOutput");
        });
    }
  }

  // ---------- Webview-Nachrichten ----------

  private async handle(message: TicketMessage): Promise<void> {
    switch (message.type) {
      case "ready":
        this.webviewReady = true;
        this.sendState();
        if (this.changes) {
          this.send({ type: "diff", changes: this.changes, proofUris: this.proofUris });
        }
        if (this.changesFocus) {
          this.send({ type: "focus", target: "changes" });
          this.changesFocus = false;
        }
        if (this.focusCard) {
          this.send({ type: "focus", target: "cards", proposal: this.focusCard });
          this.focusCard = "";
        }
        return;
      case "refresh":
        await this.deps.state.refresh();
        await this.load();
        return;
      case "dirty":
        this.draftBody = message.body;
        return;
      case "draft": {
        const waiter = this.draftWaiters.get(message.requestId);
        if (waiter) {
          this.draftWaiters.delete(message.requestId);
          waiter({ body: message.body, title: message.title });
        }
        return;
      }
      case "loadDiff":
        await this.loadDiff(true);
        return;
      case "loadDiffFile":
        await this.loadDiffFile(message.path);
        return;
      case "markSeen":
        await this.deps.state.markSeen(this.id, message.head);
        this.sendState();
        return;
      case "openWorktree":
        await this.openFolder(this.ticket?.worktree ?? "", "Worktree");
        return;
      case "openRepo":
        await this.openFolder(this.ticket?.repo ?? "", "Repo");
        return;
      case "copy":
        await vscode.env.clipboard.writeText(message.text);
        return;
      case "openExternal":
        await this.openExternal(message.url);
        return;
      case "openFile":
        await this.openFile(message.path);
        return;
      default:
        await this.runMessage(message);
    }
  }

  private async runMessage(message: TicketMessage): Promise<void> {
    const action = writeAction(message);
    if (!action || !this.ticket) return;
    const ticket = this.ticket;
    const from = actor();
    switch (message.type) {
      case "saveTitle": {
        const title = message.title.trim();
        if (!title) return this.postResult("saveTitle", false, "Der Titel darf nicht leer sein.");
        if (title === ticket.title) return;
        await this.run(action, editArgs(ticket.id, { title }, from));
        return;
      }
      case "saveBody": {
        const body = message.body;
        await this.run(action, null, {
          task: async () => {
            const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "heddle-vscode-"));
            const file = path.join(dir, "body.md");
            try {
              await fs.promises.writeFile(file, body, { encoding: "utf8" });
              await this.deps.heddle.run(["edit", ticket.id, `--body-file=${file}`, `--from=${from}`], {
                timeoutMs: TIMEOUTS.write,
              });
            } finally {
              await fs.promises.rm(dir, { recursive: true, force: true });
            }
            return { message: "Body gespeichert." };
          },
        });
        return;
      }
      case "setStatus": {
        if (message.status === "dropped") {
          await this.drop();
          return;
        }
        if (message.status === ticket.status) return;
        await this.run(action, ["status", ticket.id, message.status, `--from=${from}`]);
        return;
      }
      case "setAssignee": {
        const name = message.name.trim();
        if (!name || name === (ticket.assignee ?? "")) return;
        await this.run(action, ["assign", ticket.id, name, `--from=${from}`]);
        return;
      }
      case "setBase": {
        const base = message.base.trim();
        if (!base || base === (ticket.base ?? "")) return;
        await this.run(action, editArgs(ticket.id, { base }, from));
        return;
      }
      case "chooseRepo": {
        await this.chooseRepo(ticket.id, ticket.repo ?? "", from);
        return;
      }
      case "addBlocker": {
        await this.addBlocker(ticket);
        return;
      }
      case "removeBlocker": {
        if (!message.id) return;
        await this.run(action, ["link", ticket.id, "--remove", message.id, `--from=${from}`]);
        return;
      }
      case "comment": {
        const text = message.text.trim();
        if (!text) return this.postResult("comment", false, "Der Kommentar ist leer.");
        await this.run(action, commentArgs(ticket.id, text, from, { noWake: message.noWake }));
        return;
      }
      case "formulate":
        await this.run(action, commentArgs(ticket.id, FORMULATE_COMMENT, from));
        return;
      case "dispatch": {
        const missing = dispatchBlockers(ticket, ticketEntries(this.deps.state.snapshot?.tickets, ticket));
        if (missing.length) {
          return this.postResult("dispatch", false, missing.join(" · "));
        }
        await this.run(action, ["dispatch", ticket.id, `--from=${from}`], {
          timeoutMs: TIMEOUTS.dispatch,
          progress: `${ticket.id} verteilen…`,
        });
        return;
      }
      case "verify":
        await this.verify(ticket.id, from);
        return;
      case "accept":
        await this.accept(ticket);
        return;
      case "reject":
        await this.reject(ticket.id, message.feedback);
        return;
      case "drop":
        await this.drop();
        return;
      case "wake": {
        const name = ticket.assignee ?? "";
        if (!name) return this.postResult("wake", false, "Kein Zuständiger zum Wecken.");
        await this.run(action, wakeArgs(ticket.id, name, from, message.text.trim()));
        return;
      }
      case "attach": {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: "Anhängen",
        });
        if (!picked?.length) return;
        await this.run(action, ["attach", ticket.id, picked[0].fsPath, `--from=${from}`]);
        return;
      }
      case "addCriterion":
        await this.run(action, criterionAddArgs(ticket.id, message.text, message.step, from));
        return;
      case "confirmCriterion":
        await this.run(action, criterionConfirmArgs(ticket.id, message.criterion, message.note, from));
        return;
      case "decide": {
        const args =
          message.kind === "lesson"
            ? lessonArgs(ticket.id, message.accept ? "confirm" : "discard", message.proposal, from)
            : message.accept
              ? decideConfirmArgs(ticket.id, message.proposal, from)
              : decideRejectArgs(ticket.id, message.proposal, from);
        await this.run(action, args);
        return;
      }
      default:
        return;
    }
  }

  // ---------- Aktionen ----------

  private async run(
    action: string,
    args: string[] | null,
    opts: {
      timeoutMs?: number;
      allowExitCodes?: number[];
      progress?: string;
      task?: () => Promise<{ message: string }>;
    } = {},
  ): Promise<void> {
    if (this.busy.has(action)) return;
    this.busy.add(action);
    this.postBusy(action, true);
    try {
      const outcome = await this.deps.state.enqueue(async () => {
        if (opts.task) return opts.task();
        if (!args) return { message: "Erledigt." };
        const execute = () =>
          this.deps.heddle.run(args, {
            timeoutMs: opts.timeoutMs ?? TIMEOUTS.write,
            allowExitCodes: opts.allowExitCodes,
          });
        const result = opts.progress
          ? await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: opts.progress,
                cancellable: false,
              },
              execute,
            )
          : await execute();
        if (result.code !== 0) {
          return { message: resultLine(result.stdout || result.stderr), code: result.code };
        }
        return { message: resultLine(result.stdout) || "Erledigt." };
      });
      this.postResult(action, true, outcome.message);
    } catch (error) {
      this.postResult(action, false, errorText(error));
    } finally {
      this.busy.delete(action);
      this.postBusy(action, false);
    }
  }

  private async verify(id: string, from: string): Promise<void> {
    const action = "verify";
    if (this.busy.has(action)) return;
    this.busy.add(action);
    this.postBusy(action, true);
    try {
      const result = await this.deps.state.enqueue(async () =>
        vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `${id} prüfen…`,
            cancellable: false,
          },
          () =>
            this.deps.heddle.run(["verify", id, `--from=${from}`], {
              timeoutMs: TIMEOUTS.verify,
              allowExitCodes: [0, 1],
            }),
        ),
      );
      if (result.code === 1) {
        this.postQuietResult(action, `Prüfung rot: ${resultLine(result.stdout || result.stderr)}`);
        void vscode.window
          .showWarningMessage(`Prüfung für ${id} ist rot.`, "Ausgabe zeigen")
          .then((choice) => {
            if (choice === "Ausgabe zeigen") void vscode.commands.executeCommand("heddle.showOutput");
          });
      } else {
        this.postResult(action, true, resultLine(result.stdout) || "Prüfung grün.");
      }
    } catch (error) {
      this.postResult(action, false, errorText(error));
    } finally {
      this.busy.delete(action);
      this.postBusy(action, false);
    }
  }

  private async accept(ticket: Ticket): Promise<void> {
    const action = "accept";
    if (this.busy.has(action)) return;
    const detail = [
      `Basis: ${ticket.base || "—"}`,
      `Worktree: ${ticket.worktree || "—"}`,
      `Sessions: ${ticket.sessions?.length ?? 0}`,
    ].join(" · ");
    // Belege frisch lesen: ein Commit seit dem Laden macht sie veraltet.
    const gate = evidenceGate(evidenceView(await this.freshEvidence(ticket), ticket.status));
    let reason = "";
    let prOnly = false;
    if (gate.blocked) {
      const choice = await vscode.window.showWarningMessage(
        `${ticket.id}: Kriterien nicht belegt`,
        {
          modal: true,
          detail: `Nicht belegt: ${gate.reasons.join(", ")}.\n${detail}\n\nTrotzdem abnehmen braucht einen Grund (heddle accept --force --reason); er steht als accept_forced im Verlauf.`,
        },
        "Trotzdem abnehmen…",
        "Trotzdem nur PR öffnen…",
        "Abbrechen",
      );
      if (choice !== "Trotzdem abnehmen…" && choice !== "Trotzdem nur PR öffnen…") return;
      prOnly = choice === "Trotzdem nur PR öffnen…";
      const typed = await vscode.window.showInputBox({
        title: `${ticket.id} trotz offener Kriterien abnehmen`,
        prompt: `Nicht belegt: ${gate.reasons.join(", ")}`,
        placeHolder: "Grund, warum ohne vollständige Belege abgenommen wird",
        ignoreFocusOut: true,
        validateInput: (value) => (value.trim() ? null : "Ohne Grund nimmt heddle nicht ab."),
      });
      if (!typed?.trim()) return;
      reason = typed.trim();
    } else {
      const choice = await vscode.window.showWarningMessage(
        `${ticket.id} abnehmen?`,
        { modal: true, detail },
        "Abnehmen",
        "Nur PR öffnen",
        "Abbrechen",
      );
      if (choice !== "Abnehmen" && choice !== "Nur PR öffnen") return;
      prOnly = choice === "Nur PR öffnen";
    }
    this.busy.add(action);
    this.postBusy(action, true);
    try {
      const result = await this.deps.state.enqueue(async () =>
        vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `${ticket.id} abnehmen…`,
            cancellable: false,
          },
          () =>
            this.deps.heddle.run(acceptArgs(ticket.id, { prOnly, force: gate.blocked, reason }), {
              timeoutMs: TIMEOUTS.accept,
            }),
        ),
      );
      const text = resultLine(result.stdout || result.stderr) || "Abgenommen.";
      const link = prUrl(result.stdout);
      this.postResult(action, true, text, link);
      if (link) {
        const open = await vscode.window.showInformationMessage(text, "PR öffnen");
        if (open === "PR öffnen") await vscode.env.openExternal(vscode.Uri.parse(link));
      }
    } catch (error) {
      this.postResult(action, false, errorText(error));
    } finally {
      this.busy.delete(action);
      this.postBusy(action, false);
    }
  }

  private async reject(id: string, feedback: string): Promise<void> {
    const action = "reject";
    if (this.busy.has(action)) return;
    const value = await vscode.window.showInputBox({
      title: `${id} zurückweisen`,
      prompt: "Feedback an den Agenten",
      value: feedback,
      ignoreFocusOut: true,
      validateInput: (text) => (text.trim() ? undefined : "Feedback darf nicht leer sein."),
    });
    if (value === undefined) return;
    const text = value.trim();
    if (!text) return;
    await this.run(action, rejectArgs(id, text));
  }

  private async drop(): Promise<void> {
    const action = "drop";
    if (this.busy.has(action) || !this.ticket) return;
    const ticket = this.ticket;
    const reason = await vscode.window.showInputBox({
      title: `${ticket.id} verwerfen`,
      prompt: "Grund für das Verwerfen",
      ignoreFocusOut: true,
      validateInput: (text) => (text.trim() ? undefined : "Der Grund darf nicht leer sein."),
    });
    if (reason === undefined || !reason.trim()) return;
    const choice = await vscode.window.showWarningMessage(
      `${ticket.id} verwerfen?`,
      { modal: true, detail: "Sessions werden beendet; der Worktree bleibt." },
      "Verwerfen",
      "Abbrechen",
    );
    if (choice !== "Verwerfen") return;
    await this.run(action, dropArgs(ticket.id, reason.trim(), actor()));
  }

  private async chooseRepo(id: string, current: string, from: string): Promise<void> {
    const repos = knownRepos(this.deps.state.snapshot?.roster);
    if (current && !repos.includes(current)) repos.unshift(current);
    if (!repos.length) {
      this.postResult("chooseRepo", false, "Kein Repo im Roster bekannt.");
      return;
    }
    const picked = await vscode.window.showQuickPick(repos, {
      title: `${id}: Repo wählen`,
      placeHolder: current || "Repo",
    });
    if (!picked || picked === current) return;
    await this.run("chooseRepo", editArgs(id, { repo: picked }, from));
  }

  private async addBlocker(ticket: Ticket): Promise<void> {
    const existing = new Set(ticket.blocked_by ?? []);
    const candidates = (this.deps.state.snapshot?.tickets ?? []).filter(
      (entry) =>
        entry.id !== ticket.id &&
        !existing.has(entry.id) &&
        entry.status !== "done" &&
        entry.status !== "dropped",
    );
    if (!candidates.length) {
      this.postResult("addBlocker", false, "Keine offenen Tickets als Blockade.");
      return;
    }
    const picked = await vscode.window.showQuickPick(
      candidates.map((entry) => ({ label: `${entry.id} · ${entry.title}`, id: entry.id })),
      { title: `${ticket.id}: Blockade hinzufügen`, placeHolder: "Ticket" },
    );
    if (!picked) return;
    await this.run("addBlocker", [
      "link",
      ticket.id,
      "--blocked-by",
      picked.id,
      `--from=${actor()}`,
    ]);
  }

  private async openFolder(folder: string, label: string): Promise<void> {
    if (folder) {
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(folder), {
        forceNewWindow: true,
      });
      return;
    }
    const ticket = this.ticket;
    if (!ticket) return;
    if (ticket.status === "todo") {
      const choice = await vscode.window.showWarningMessage(
        `Kein ${label} vorhanden.`,
        "Verteilen",
      );
      if (choice === "Verteilen") {
        await this.run("dispatch", ["dispatch", ticket.id, `--from=${actor()}`], {
          timeoutMs: TIMEOUTS.dispatch,
          progress: `${ticket.id} verteilen…`,
        });
      }
      return;
    }
    await vscode.window.showWarningMessage(`Kein ${label} vorhanden.`);
  }

  private async openExternal(url: string): Promise<void> {
    if (!/^(https?:|mailto:)/i.test(url)) return;
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  private allowedFiles(): Set<string> {
    const allowed = new Set<string>();
    for (const value of attachmentSources(this.ticket).values()) allowed.add(value);
    for (const proof of this.changes?.proofs ?? []) {
      const file = String(proof?.path ?? "").trim();
      if (file && proof?.exists) allowed.add(file);
    }
    return allowed;
  }

  private async openFile(file: string): Promise<void> {
    if (!this.allowedFiles().has(file)) return;
    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file));
  }

  // ---------- Abnahmekriterien ----------

  /** `heddle criterion list --json`; bei altem heddle die Karte aus `show`. */
  private async freshEvidence(ticket: Ticket): Promise<Evidence | null> {
    if (!Array.isArray(ticket.criteria) || ticket.criteria.length === 0) return null;
    try {
      return await this.deps.heddle.json<Evidence>(["criterion", "list", ticket.id, "--json"], {
        timeoutMs: TIMEOUTS.read,
      });
    } catch {
      return ticket.evidence ?? null;
    }
  }

  /** Schritte aus `.fabric/pipeline.json` des Repos für die Auswahl beim Anlegen. */
  private async loadPipelineSteps(repo: string): Promise<void> {
    if (!repo || repo === this.pipelineStepsFor) return;
    this.pipelineStepsFor = repo;
    try {
      const text = await fs.promises.readFile(path.join(repo, ".fabric", "pipeline.json"), "utf8");
      this.pipelineSteps = pipelineStepNames(text);
    } catch {
      this.pipelineSteps = [];
    }
  }

  // ---------- Diff ----------

  private async loadDiff(focus: boolean): Promise<void> {
    const ticket = this.ticket;
    if (!ticket?.branch) {
      this.send({ type: "diff", changes: null, error: "Kein Branch vorhanden." });
      return;
    }
    try {
      const changes = await this.deps.heddle.json<Diff>(diffArgs(ticket.id), {
        timeoutMs: TIMEOUTS.read,
      });
      this.changes = changes;
      const proofs = proofSources(changes);
      this.proofUris = Object.fromEntries(
        [...proofs].map(([file]) => [
          file,
          this.panel.webview.asWebviewUri(vscode.Uri.file(file)).toString(),
        ]),
      );
      this.updateRoots();
      this.send({ type: "diff", changes, proofUris: this.proofUris });
      if (focus) {
        const head = String(changes.head ?? "");
        if (head) await this.deps.state.markSeen(ticket.id, head);
        this.changesFocus = true;
        if (this.webviewReady) {
          this.send({ type: "focus", target: "changes" });
          this.changesFocus = false;
        }
      }
      this.sendState();
    } catch (error) {
      this.changes = null;
      this.send({ type: "diff", changes: null, error: errorText(error) });
      this.sendState();
    }
  }

  private async loadDiffFile(file: string): Promise<void> {
    const ticket = this.ticket;
    if (!ticket) return;
    try {
      const result = await this.deps.heddle.run(diffFileArgs(ticket.id, file), {
        timeoutMs: TIMEOUTS.read,
      });
      this.diffFiles.set(file, result.stdout);
      this.diffErrors.delete(file);
      this.send({ type: "diffFile", path: file, diff: result.stdout });
    } catch (error) {
      this.diffErrors.set(file, errorText(error));
      this.send({ type: "diffFile", path: file, error: errorText(error) });
    }
  }

  // ---------- Entwürfe ----------

  private requestDraft(): Promise<{ body: string; title: string } | null> {
    const requestId = ++this.draftCounter;
    const promise = new Promise<{ body: string; title: string } | null>((resolve) => {
      this.draftWaiters.set(requestId, resolve);
      this.send({ type: "draftRequest", requestId });
      const timer = setTimeout(() => {
        if (!this.draftWaiters.has(requestId)) return;
        this.draftWaiters.delete(requestId);
        resolve(null);
      }, 2000);
      timer.unref?.();
    });
    return promise;
  }

  private async resolveDirty(): Promise<"continue" | "cancel"> {
    const draft = await this.requestDraft();
    if (!draft) {
      this.draftBody = null;
      this.dirtyTitle = false;
      return "continue";
    }
    const ticket = this.ticket;
    const bodyChanged = !!ticket && draft.body !== (ticket.body ?? "");
    const titleChanged = !!ticket && draft.title.trim() !== ticket.title;
    if (!bodyChanged && !titleChanged) return "continue";
    const choice = await vscode.window.showWarningMessage(
      "Änderungen am Ticket speichern?",
      {
        modal: true,
        detail: [
          titleChanged ? "Der Titel ist geändert." : "",
          bodyChanged ? "Der Body ist geändert." : "",
        ]
          .filter(Boolean)
          .join(" "),
      },
      "Speichern",
      "Verwerfen",
      "Abbrechen",
    );
    if (choice === "Abbrechen" || choice === undefined) return "cancel";
    if (choice === "Verwerfen") {
      this.draftBody = null;
      this.dirtyTitle = false;
      return "continue";
    }
    await this.saveDraft(draft.body, draft.title);
    return "continue";
  }

  private async saveDraft(body: string, title: string): Promise<void> {
    const ticket = this.ticket;
    if (!ticket) return;
    const from = actor();
    await this.deps.state.enqueue(async () => {
      if (title.trim() && title.trim() !== ticket.title) {
        await this.deps.heddle.run(editArgs(ticket.id, { title: title.trim() }, from), {
          timeoutMs: TIMEOUTS.write,
        });
      }
      if (body !== (ticket.body ?? "")) {
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "heddle-vscode-"));
        const file = path.join(dir, "body.md");
        try {
          await fs.promises.writeFile(file, body, { encoding: "utf8" });
          await this.deps.heddle.run(
            ["edit", ticket.id, `--body-file=${file}`, `--from=${from}`],
            { timeoutMs: TIMEOUTS.write },
          );
        } finally {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
    });
    this.draftBody = null;
    this.dirtyTitle = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of this.draftWaiters.values()) waiter(null);
    this.draftWaiters.clear();
    this.listener.dispose();
    this.panel.dispose();
    if (TicketPanel.current === this) TicketPanel.current = undefined;
  }
}

export function showTicket(
  deps: HeddleDeps,
  id: string,
  opts: { review?: boolean; focusCard?: string } = {},
): void {
  TicketPanel.show(deps, id, opts);
}

export function reloadTicket(deps?: HeddleDeps): void {
  TicketPanel.reload(deps);
}

export function disposeTicketPanel(): void {
  TicketPanel.disposeCurrent();
}
