// Ticket-Webview: Darstellung und Eingaben. Alle Ticketdaten werden per
// textContent gesetzt; innerHTML nur für das vom Host gerenderte und hier mit
// DOMPurify gereinigte Markdown. Schreibvorgänge laufen als Nachrichten an
// den Host, der sie über die CLI ausführt.

import DOMPurify from "dompurify";

import {
  CHECK_WORDS,
  criteriaEditable,
  evidenceView,
  VERDICT_WORDS,
  actionBar,
  assigneeInitials,
  durationText,
  history,
  relativeTime,
  statusOptions,
  statusWord,
  teamMembers,
  teamOfRepo,
  ticketCards,
  wakeLine,
} from "../model";
import type { Action, ProposalCard } from "../model";
import type { Diff, DiffFile, EventRow, Roster, Ticket, TicketEntry } from "../types";

interface Rendered {
  body: string;
  comments: Record<string, string>;
  attachmentUris: Record<string, string>;
}

interface StateMessage {
  type: "state";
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

interface WebviewApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): WebviewApi;

const api = acquireVsCodeApi();

const app = document.getElementById("app") as HTMLElement;

let state: StateMessage | null = null;
let currentId = "";
let editing = false;
let draftBody: string | null = null;
let commentText = "";
let noWake = false;
let changes: Diff | null = null;
let proofUris: Record<string, string> = {};
let diffError = "";
let busy: Record<string, boolean> = {};
let focusCard = "";
let lastHistorySignature = "";
let historyPinned = true;
let dirtyTimer: NodeJS.Timeout | undefined;
const diffFiles = new Map<string, { diff?: string; error?: string }>();
let mentionMatches: string[] = [];
// Abnahmekriterien: offene Bestätigung und Eingaben überleben ein Neuzeichnen.
let confirmOpen = "";
let confirmNote = "";
let criterionText = "";
let criterionStep = "";
let mentionIndex = 0;

// ---------- Kleine DOM-Helfer ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, className = "tk-button"): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  return node;
}

// `null` blendet die Wertzeile aus: Felder mit Select oder Eingabe zeigen nur
// die Beschriftung und das Steuerelement. Leere Textfelder (Branch, Worktree)
// behalten dagegen den Gedankenstrich als Leerwert.
function row(label: string, value: string | null, extra?: HTMLElement): HTMLElement {
  const line = el("div", "tk-field");
  line.append(el("span", "tk-field-label", label));
  if (value !== null) {
    const content = el("span", "tk-field-value");
    content.textContent = value || "—";
    if (value) content.title = value;
    line.append(content);
  }
  if (extra) line.append(extra);
  return line;
}

function post(message: Record<string, unknown>): void {
  api.postMessage(message);
}

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "textarea"],
    FORBID_ATTR: ["style"],
  });
}

function shortHead(head: string | null | undefined): string {
  const value = String(head ?? "");
  return value ? value.slice(0, 7) : "";
}

function absTime(at: number | null | undefined): string {
  if (typeof at !== "number" || !Number.isFinite(at)) return "";
  return new Date(at).toLocaleString("de-DE");
}

// ---------- Aufbau ----------

app.innerHTML = `
<div class="tk-layout">
  <main class="tk-main">
    <div class="tk-titlebar">
      <input id="tk-title" class="tk-title" aria-label="Titel" />
      <span id="tk-id" class="tk-id"></span>
    </div>
    <div id="tk-cards" class="tk-cards"></div>
    <section class="tk-panel">
      <div class="tk-panel-head">
        <h2>Beschreibung</h2>
        <button type="button" id="tk-edit-body" class="tk-link">Bearbeiten</button>
      </div>
      <div id="tk-body-view" class="tk-markdown"></div>
      <div id="tk-body-edit" hidden>
        <textarea id="tk-body-input" spellcheck="false"></textarea>
        <div class="tk-row tk-edit-actions">
          <button type="button" id="tk-save-body" class="tk-button tk-primary">Speichern</button>
          <button type="button" id="tk-discard-body" class="tk-button">Verwerfen</button>
          <span id="tk-dirty-note" class="tk-muted" hidden>ungespeichert</span>
        </div>
      </div>
    </section>
    <section class="tk-panel">
      <div class="tk-panel-head"><h2>Verlauf</h2></div>
      <div id="tk-history" class="tk-history"></div>
      <div class="tk-comment">
        <div class="tk-mention-wrap">
          <textarea id="tk-comment" placeholder="Kommentar… (Cmd/Ctrl+Enter sendet)"></textarea>
          <div id="tk-mentions" class="tk-mentions" hidden></div>
        </div>
        <div class="tk-row tk-comment-actions">
          <label class="tk-check"><input type="checkbox" id="tk-no-wake" /> Niemanden wecken</label>
          <span id="tk-wake-hint" class="tk-muted"></span>
          <button type="button" id="tk-send-comment" class="tk-button tk-primary">Senden</button>
        </div>
      </div>
    </section>
  </main>
  <aside class="tk-side">
    <div id="tk-side"></div>
    <section id="tk-changes" class="tk-panel" hidden></section>
    <div id="tk-actions" class="tk-actions"></div>
  </aside>
</div>
<div id="tk-error" class="tk-banner" hidden>
  <span id="tk-error-text"></span>
  <button type="button" class="tk-link" id="tk-error-close">Schließen</button>
</div>
<div id="tk-toast" class="tk-toast" hidden></div>
`;

const titleInput = document.getElementById("tk-title") as HTMLInputElement;
const idLabel = document.getElementById("tk-id") as HTMLElement;
const cardsBox = document.getElementById("tk-cards") as HTMLElement;
const bodyView = document.getElementById("tk-body-view") as HTMLElement;
const bodyEdit = document.getElementById("tk-body-edit") as HTMLElement;
const bodyInput = document.getElementById("tk-body-input") as HTMLTextAreaElement;
const editBodyButton = document.getElementById("tk-edit-body") as HTMLButtonElement;
const saveBodyButton = document.getElementById("tk-save-body") as HTMLButtonElement;
const discardBodyButton = document.getElementById("tk-discard-body") as HTMLButtonElement;
const dirtyNote = document.getElementById("tk-dirty-note") as HTMLElement;
const historyBox = document.getElementById("tk-history") as HTMLElement;
const commentInput = document.getElementById("tk-comment") as HTMLTextAreaElement;
const mentionsBox = document.getElementById("tk-mentions") as HTMLElement;
const noWakeInput = document.getElementById("tk-no-wake") as HTMLInputElement;
const wakeHint = document.getElementById("tk-wake-hint") as HTMLElement;
const sendCommentButton = document.getElementById("tk-send-comment") as HTMLButtonElement;
const sideBox = document.getElementById("tk-side") as HTMLElement;
const changesBox = document.getElementById("tk-changes") as HTMLElement;
const actionsBox = document.getElementById("tk-actions") as HTMLElement;
const errorBanner = document.getElementById("tk-error") as HTMLElement;
const errorText = document.getElementById("tk-error-text") as HTMLElement;
const toast = document.getElementById("tk-toast") as HTMLElement;

// ---------- Zustand anwenden ----------

function applyState(next: StateMessage): void {
  const previousId = currentId;
  state = next;
  busy = { ...next.busy };
  changes = next.changes;
  const ticketId = next.ticket?.id ?? "";
  if (ticketId !== previousId) {
    currentId = ticketId;
    editing = false;
    draftBody = null;
    commentText = "";
    diffError = "";
    diffFiles.clear();
    lastHistorySignature = "";
    historyPinned = true;
    confirmOpen = "";
    confirmNote = "";
    criterionText = "";
    criterionStep = "";
  }
  if (next.error) {
    errorText.textContent = next.error;
    errorBanner.hidden = false;
  } else {
    errorBanner.hidden = true;
  }
  if (!next.ticket) {
    titleInput.value = "";
    titleInput.disabled = true;
    idLabel.textContent = "";
    cardsBox.replaceChildren();
    bodyView.replaceChildren();
    historyBox.replaceChildren();
    sideBox.replaceChildren();
    actionsBox.replaceChildren();
    changesBox.hidden = true;
    return;
  }
  const ticket = next.ticket;
  titleInput.disabled = false;
  if (document.activeElement !== titleInput) titleInput.value = ticket.title;
  idLabel.textContent = `${ticket.id} · ${statusWord(ticket.status)}`;
  renderBody(ticket, next.rendered);
  renderCards(ticket, next);
  renderHistory(ticket, next);
  renderSide(ticket, next);
  renderActions(ticket, next);
  renderChanges(ticket, next);
  renderCommentHint(next);
  if (focusCard) scrollToCard(focusCard);
}

function rerender(): void {
  if (!state?.ticket) return;
  renderBody(state.ticket, state.rendered);
  renderCards(state.ticket, state);
  renderSide(state.ticket, state);
  renderActions(state.ticket, state);
  renderChanges(state.ticket, state);
  renderCommentHint(state);
}

function renderBody(ticket: Ticket, rendered: Rendered): void {
  bodyView.innerHTML = sanitize(rendered.body);
  bodyView.hidden = editing;
  bodyEdit.hidden = !editing;
  editBodyButton.hidden = editing;
  if (editing) {
    if (document.activeElement !== bodyInput) {
      const value = draftBody ?? ticket.body ?? "";
      if (bodyInput.value !== value) bodyInput.value = value;
    }
    dirtyNote.hidden = bodyInput.value === (ticket.body ?? "");
  }
}

function renderCards(ticket: Ticket, next: StateMessage): void {
  const cards = ticketCards(ticket, next.events);
  cardsBox.replaceChildren();
  cardsBox.hidden = cards.length === 0;
  if (cards.length) cardsBox.append(el("h2", "tk-section-title", "Zu entscheiden"));
  for (const card of cards) cardsBox.append(proposalCard(card));
}

function proposalCard(card: ProposalCard): HTMLElement {
  const box = el("article", `tk-card tk-card-${card.status}`);
  box.dataset.key = card.key;
  if (card.id) box.dataset.proposal = card.id;
  const head = el("div", "tk-card-head");
  head.append(el("span", `tk-badge tk-${card.kind}`, card.kindWord));
  head.append(el("span", "tk-muted", card.statusWord));
  box.append(head);
  box.append(el("h3", "tk-card-question", card.question || card.sentence));
  box.append(el("p", "tk-muted tk-card-context", card.context.text));
  if (card.status === "open") {
    const consequences = el("div", "tk-card-consequences");
    consequences.append(el("p", "", `Übernehmen: ${card.consequences.accept}`));
    consequences.append(el("p", "", `Ablehnen: ${card.consequences.reject}`));
    box.append(consequences);
    const actions = el("div", "tk-row");
    const accept = button("Übernehmen", "tk-button tk-primary");
    const reject = button("Ablehnen");
    const disabled = !!busy.decide || !card.acceptArgs;
    accept.disabled = disabled;
    reject.disabled = disabled;
    accept.addEventListener("click", () =>
      post({ type: "decide", kind: card.kind, proposal: card.id, accept: true }),
    );
    reject.addEventListener("click", () =>
      post({ type: "decide", kind: card.kind, proposal: card.id, accept: false }),
    );
    actions.append(accept, reject);
    box.append(actions);
  } else {
    const meta = el(
      "p",
      "tk-muted",
      `${card.statusWord}${card.decidedBy ? ` · ${card.decidedBy}` : ""}`,
    );
    if (card.decidedAt) {
      meta.textContent += ` · ${relativeTime(card.decidedAt)}`;
      meta.title = absTime(card.decidedAt);
    }
    box.append(meta);
  }
  return box;
}

function decorateMentions(container: HTMLElement): void {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const pattern = /@[\w-]+/g;
  for (const node of nodes) {
    const value = node.nodeValue ?? "";
    if (!pattern.test(value)) continue;
    pattern.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(value))) {
      if (match.index > last) fragment.append(value.slice(last, match.index));
      fragment.append(el("span", "mention", match[0]));
      last = match.index + match[0].length;
    }
    if (last < value.length) fragment.append(value.slice(last));
    node.replaceWith(fragment);
  }
}

function renderHistory(ticket: Ticket, next: StateMessage): void {
  const rows = history(ticket, next.events);
  const signature = `${ticket.id}:${rows.length}:${rows.length ? rows[rows.length - 1].at : ""}`;
  if (signature === lastHistorySignature) return;
  lastHistorySignature = signature;
  const scrollable = Math.abs(historyBox.scrollHeight - historyBox.scrollTop - historyBox.clientHeight) < 24;
  if (scrollable) historyPinned = true;
  const previousTop = historyBox.scrollTop;
  historyBox.replaceChildren();
  if (!rows.length) {
    historyBox.append(el("p", "tk-muted", "Noch kein Verlauf."));
    return;
  }
  for (const entry of rows) {
    if (entry.kind === "wake") {
      const line = el("div", "tk-wake", wakeLine(entry.event));
      historyBox.append(line);
      continue;
    }
    const comment = entry.comment;
    const box = el("article", "tk-comment-row");
    const head = el("div", "tk-comment-head");
    head.append(el("span", "tk-avatar", assigneeInitials(comment.author ?? "")));
    head.append(el("strong", "", comment.author || "—"));
    const time = el("span", "tk-muted", relativeTime(comment.at));
    time.title = absTime(comment.at);
    head.append(time);
    box.append(head);
    const body = el("div", "tk-markdown");
    body.innerHTML = sanitize(next.rendered.comments[String(comment.n)] ?? "");
    decorateMentions(body);
    box.append(body);
    historyBox.append(box);
  }
  if (historyPinned) {
    historyBox.scrollTop = historyBox.scrollHeight;
  } else {
    historyBox.scrollTop = previousTop;
  }
}

function renderSide(ticket: Ticket, next: StateMessage): void {
  sideBox.replaceChildren();

  const statusSelect = el("select", "tk-select");
  for (const option of statusOptions(ticket.status)) {
    const item = el("option", "", option.label);
    item.value = option.drop ? "__drop" : option.key;
    item.selected = option.key === ticket.status && !option.drop;
    item.disabled = option.disabled;
    if (option.reason) item.title = option.reason;
    statusSelect.append(item);
  }
  statusSelect.disabled = !!busy.setStatus || ticket.status === "done";
  statusSelect.addEventListener("change", () => {
    if (statusSelect.value === "__drop") {
      post({ type: "drop" });
    } else {
      post({ type: "setStatus", status: statusSelect.value });
    }
  });
  sideBox.append(row("Status", null, statusSelect));

  const team = teamOfRepo(next.roster, ticket.repo);
  const names = new Set<string>();
  if (ticket.assignee) names.add(ticket.assignee);
  for (const name of teamMembers(next.roster, team?.team ?? "")) names.add(name);
  for (const agent of next.roster.agents ?? []) names.add(agent.name);
  const assignee = el("select", "tk-select");
  if (!ticket.assignee) {
    const none = el("option", "", "— niemand —");
    none.value = "";
    assignee.append(none);
  }
  for (const name of names) {
    const item = el("option", "", name);
    item.value = name;
    item.selected = name === ticket.assignee;
    assignee.append(item);
  }
  assignee.disabled = !!busy.setAssignee;
  assignee.addEventListener("change", () => post({ type: "setAssignee", name: assignee.value }));
  sideBox.append(row("Zuständig", null, assignee));

  const repoButton = button("Ändern…", "tk-link");
  repoButton.disabled = !!busy.chooseRepo;
  repoButton.addEventListener("click", () => post({ type: "chooseRepo" }));
  sideBox.append(row("Repo", ticket.repo ?? "", repoButton));

  const base = el("input", "tk-input") as HTMLInputElement;
  base.value = ticket.base ?? "";
  base.disabled = !!busy.setBase;
  const commitBase = (): void => {
    const value = base.value.trim();
    if (value && value !== (ticket.base ?? "")) post({ type: "setBase", base: value });
  };
  base.addEventListener("blur", commitBase);
  base.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      base.blur();
    }
  });
  sideBox.append(row("Basis", null, base));

  for (const [label, value] of [
    ["Branch", ticket.branch ?? ""],
    ["Worktree", ticket.worktree ?? ""],
  ] as const) {
    const copy = button("Kopieren", "tk-link");
    copy.disabled = !value;
    copy.addEventListener("click", () => post({ type: "copy", text: value }));
    const open = button(label === "Worktree" ? "Öffnen" : "Worktree öffnen", "tk-link");
    open.disabled = label === "Worktree" ? !value : !ticket.worktree;
    open.addEventListener("click", () => post({ type: "openWorktree" }));
    const extra = el("span", "tk-inline-actions");
    extra.append(copy, open);
    sideBox.append(row(label, value, extra));
  }

  sideBox.append(blockers(ticket, next));
  sideBox.append(checkState(ticket));
  sideBox.append(waits(ticket));
  sideBox.append(verdict(ticket));
  const criteriaBox = criteria(ticket, next);
  if (criteriaBox) sideBox.append(criteriaBox);
  sideBox.append(sessions(ticket));
  sideBox.append(attachments(ticket, next));

  if (ticket.status === "doing") {
    const wake = el("div", "tk-field");
    wake.append(el("span", "tk-field-label", "Wecken"));
    const input = el("input", "tk-input") as HTMLInputElement;
    input.id = "tk-wake-input";
    input.placeholder = "Text (optional)";
    input.disabled = !ticket.assignee || !!busy.wake;
    const send = button("Wecken");
    send.disabled = !ticket.assignee || !!busy.wake;
    send.addEventListener("click", () => post({ type: "wake", text: input.value }));
    wake.append(input, send);
    sideBox.append(wake);
  }
}

function blockers(ticket: Ticket, next: StateMessage): HTMLElement {
  const box = el("div", "tk-field tk-blockers");
  box.append(el("span", "tk-field-label", "Blockiert durch"));
  const list = el("div", "tk-blocker-list");
  for (const id of ticket.blocked_by ?? []) {
    const entry = (next.tickets ?? []).find((item) => item.id === id);
    const line = el("div", "tk-blocker");
    const open = el("span", "", `${id}${entry ? ` · ${entry.title}` : ""}`);
    const remove = button("×", "tk-link tk-danger");
    remove.title = "Blockade entfernen";
    remove.disabled = !!busy.removeBlocker;
    remove.addEventListener("click", () => post({ type: "removeBlocker", id }));
    line.append(open, remove);
    list.append(line);
  }
  if (!(ticket.blocked_by ?? []).length) list.append(el("span", "tk-muted", "—"));
  const add = button("Hinzufügen…", "tk-link");
  add.disabled = !!busy.addBlocker;
  add.addEventListener("click", () => post({ type: "addBlocker" }));
  list.append(add);
  box.append(list);
  return box;
}

function checkState(ticket: Ticket): HTMLElement {
  const box = el("div", "tk-field tk-checks");
  box.append(el("span", "tk-field-label", "Checks"));
  const checks = ticket.checks;
  if (!checks) {
    box.append(el("span", "tk-muted", "—"));
    return box;
  }
  const line = el("div", "tk-field-value");
  line.append(el("span", `tk-dot tk-${checks.state || "none"}`));
  line.append(el("span", "", CHECK_WORDS[checks.state] ?? checks.state ?? "—"));
  if (checks.head) {
    const head = el("span", "tk-muted", ` · ${shortHead(checks.head)}`);
    head.title = checks.head;
    line.append(head);
  }
  if (checks.at) line.append(el("span", "tk-muted", ` · ${relativeTime(checks.at)}`));
  box.append(line);
  if (checks.tail) {
    const details = el("details", "tk-details");
    details.append(el("summary", "", "Ausgabe"));
    const pre = el("pre", "tk-pre", checks.tail);
    details.append(pre);
    box.append(details);
  }
  return box;
}

function waits(ticket: Ticket): HTMLElement {
  const box = el("div", "tk-field tk-waits");
  box.append(el("span", "tk-field-label", "Liegezeiten"));
  const stages = ticket.waits?.stages ?? [];
  if (!stages.length) {
    box.append(el("span", "tk-muted", "—"));
    return box;
  }
  const list = el("div", "tk-wait-list");
  for (const stage of stages) {
    const line = el("div", "tk-wait");
    line.append(el("span", "", stage.label || stage.key));
    line.append(el("span", "tk-muted", `${durationText(stage.ms)}${stage.open ? " · läuft" : ""}`));
    list.append(line);
  }
  box.append(list);
  return box;
}

function verdict(ticket: Ticket): HTMLElement {
  const box = el("div", "tk-field tk-verdict");
  box.append(el("span", "tk-field-label", "Urteil"));
  const value = ticket.verdict;
  if (!value) {
    box.append(el("span", "tk-muted", "—"));
    return box;
  }
  const line = el("div", "tk-field-value");
  line.append(el("span", `tk-dot tk-${value.state || "none"}`));
  line.append(el("span", "", VERDICT_WORDS[value.state] ?? value.state ?? "—"));
  if (value.by) line.append(el("span", "tk-muted", ` · ${value.by}`));
  if (value.at) line.append(el("span", "tk-muted", ` · ${relativeTime(value.at)}`));
  box.append(line);
  if (value.summary) {
    const details = el("details", "tk-details");
    details.append(el("summary", "", "Zusammenfassung"));
    details.append(el("p", "tk-markdown", value.summary));
    box.append(details);
  }
  return box;
}

function criteria(ticket: Ticket, next: StateMessage): HTMLElement | null {
  const view = evidenceView(ticket.evidence ?? null, ticket.status);
  const editable = criteriaEditable(ticket.status);
  const has = Array.isArray(ticket.criteria) && ticket.criteria.length > 0;
  if (!has && !editable) return null;
  const box = el("div", "tk-field tk-criteria");
  const head = el("div", "tk-criteria-head");
  head.append(el("span", "tk-field-label", "Abnahmekriterien"));
  if (view && view.total && !view.closed) {
    head.append(el("span", `tk-badge ${view.acceptable ? "tk-pass" : "tk-stale"}`, `${view.met}/${view.total} belegt`));
  }
  box.append(head);
  if (!has) {
    box.append(el("span", "tk-muted", "Noch keine Kriterien. Pflicht vor dem Verteilen: Der Orchestrator legt sie beim Ausformulieren an, je Punkt der Checkliste ein Kriterium."));
  } else if (!view) {
    box.append(el("span", "tk-muted", "Keine Karte (heddle zu alt?)."));
  }
  for (const item of view?.rows ?? []) {
    const line = el("div", "tk-criterion");
    line.dataset.criterion = item.id;
    const top = el("div", "tk-criterion-top");
    top.append(el("span", `tk-dot tk-${item.tone}`));
    top.append(el("span", "tk-muted tk-criterion-id", item.id));
    const label = el("span", "tk-criterion-text", item.text);
    label.title = item.manual ? `${item.text} (manuell)` : `${item.text} · Schritt ${item.step ?? "—"}`;
    top.append(label);
    top.append(el("span", `tk-badge tk-${item.tone}`, item.word));
    line.append(top);
    const sub = el("div", "tk-criterion-sub");
    const proof = el("span", "tk-muted tk-criterion-proof", item.manual ? `manuell · ${item.proof}` : item.proof);
    proof.title = item.reason;
    sub.append(proof);
    if (item.canConfirm) {
      const open = confirmOpen === item.id;
      const toggle = button(open ? "Abbrechen" : "Bestätigen", "tk-link");
      toggle.title = "Manuelles Kriterium auf dem aktuellen HEAD bestätigen (heddle criterion confirm)";
      toggle.addEventListener("click", () => {
        confirmOpen = open ? "" : item.id;
        confirmNote = "";
        rerender();
        if (!open) (document.getElementById("tk-confirm-note") as HTMLInputElement | null)?.focus();
      });
      sub.append(toggle);
    }
    line.append(sub);
    if (confirmOpen === item.id) {
      const form = el("div", "tk-criterion-form");
      const note = el("input", "tk-input") as HTMLInputElement;
      note.id = "tk-confirm-note";
      note.placeholder = "Was wurde geprüft?";
      note.value = confirmNote;
      const save = button("Speichern", "tk-button tk-primary");
      save.disabled = !confirmNote.trim() || !!busy.confirmCriterion;
      note.addEventListener("input", () => {
        confirmNote = note.value;
        save.disabled = !confirmNote.trim() || !!busy.confirmCriterion;
      });
      const submit = (): void => {
        if (!confirmNote.trim()) return;
        post({ type: "confirmCriterion", criterion: item.id, note: confirmNote });
        confirmOpen = "";
        confirmNote = "";
      };
      note.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          submit();
        }
      });
      save.addEventListener("click", submit);
      form.append(note, save);
      line.append(form);
    }
    box.append(line);
  }
  if (view && !view.closed) {
    const summary = el("div", "tk-criteria-summary");
    summary.append(el("span", view.acceptable ? "tk-ok" : "tk-warn", view.summary));
    if (view.head) summary.append(el("span", "tk-muted", `HEAD ${view.head}${view.dirty ? " · geändert" : ""}`));
    box.append(summary);
  }
  if (editable) {
    const form = el("div", "tk-criterion-add");
    const input = el("input", "tk-input") as HTMLInputElement;
    input.id = "tk-criterion-text";
    input.placeholder = "Neues Abnahmekriterium …";
    input.value = criterionText;
    const select = el("select", "tk-select") as HTMLSelectElement;
    select.title = "Beleg: Schritt aus .fabric/pipeline.json der Basis oder manuell";
    for (const name of next.pipelineSteps ?? []) {
      const option = el("option", "", `Schritt ${name}`);
      option.value = name;
      option.selected = name === criterionStep;
      select.append(option);
    }
    const manual = el("option", "", "Manuell");
    manual.value = "";
    manual.selected = !criterionStep || !(next.pipelineSteps ?? []).includes(criterionStep);
    select.append(manual);
    const add = button("Hinzufügen", "tk-button");
    add.disabled = !criterionText.trim() || !!busy.addCriterion;
    input.addEventListener("input", () => {
      criterionText = input.value;
      add.disabled = !criterionText.trim() || !!busy.addCriterion;
    });
    select.addEventListener("change", () => {
      criterionStep = select.value;
    });
    const submit = (): void => {
      if (!criterionText.trim()) return;
      post({ type: "addCriterion", text: criterionText, step: select.value });
      criterionText = "";
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
      }
    });
    add.addEventListener("click", submit);
    const controls = el("div", "tk-row");
    controls.append(select, add);
    form.append(input, controls);
    if (!(next.pipelineSteps ?? []).length) {
      form.append(el("span", "tk-muted", "Keine Schritte gefunden (.fabric/pipeline.json im Repo); nur manuelle Kriterien möglich."));
    }
    box.append(form);
  } else if (has && view && !view.closed) {
    box.append(el("span", "tk-muted", "Ab „In Arbeit“ eingefroren; ändern nur per CLI mit --unlock --reason."));
  }
  return box;
}

function sessions(ticket: Ticket): HTMLElement {
  const box = el("div", "tk-field tk-sessions");
  box.append(el("span", "tk-field-label", "Sessions"));
  const list = el("div", "tk-chips");
  for (const session of ticket.sessions ?? []) {
    const name = String(session.agent ?? session.name ?? session.terminal ?? "Session");
    list.append(el("span", "tk-chip", name));
  }
  if (!(ticket.sessions ?? []).length) list.append(el("span", "tk-muted", "—"));
  box.append(list);
  return box;
}

function attachments(ticket: Ticket, next: StateMessage): HTMLElement {
  const box = el("div", "tk-field tk-attachments");
  box.append(el("span", "tk-field-label", "Anhänge"));
  const list = el("div", "tk-attachment-list");
  for (const attachment of ticket.attachments ?? []) {
    const target = String(attachment.cache_path || attachment.path || "");
    const key = String(attachment.cache_path || attachment.path);
    const uri = next.rendered.attachmentUris[key];
    const isImage = String(attachment.mime ?? "").startsWith("image/");
    if (isImage && uri) {
      const image = el("img", "tk-attachment-image") as HTMLImageElement;
      image.src = uri;
      image.alt = attachment.name;
      image.title = attachment.name;
      image.addEventListener("click", () => post({ type: "openFile", path: target }));
      list.append(image);
    } else {
      const link = button(attachment.name || pathName(target), "tk-link");
      link.addEventListener("click", () => post({ type: "openFile", path: target }));
      list.append(link);
    }
  }
  if (!(ticket.attachments ?? []).length) list.append(el("span", "tk-muted", "—"));
  const add = button("Bild anhängen…", "tk-link");
  add.disabled = !!busy.attach;
  add.addEventListener("click", () => post({ type: "attach" }));
  list.append(add);
  box.append(list);
  return box;
}

function pathName(value: string): string {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

// ---------- Aktionsleiste ----------

function renderActions(ticket: Ticket, next: StateMessage): void {
  const actions = actionBar(ticket, next.tickets, changes, next.seenHead);
  actionsBox.replaceChildren();
  for (const action of actions) actionsBox.append(actionButton(action, ticket));
}

function actionButton(action: Action, ticket: Ticket): HTMLButtonElement {
  const disabled = action.disabled || !!busy[action.id];
  const node = button(action.label, `tk-button tk-${action.kind}`);
  node.classList.add(`tk-action-${action.id}`);
  if (busy[action.id]) node.classList.add("tk-loading");
  node.disabled = disabled;
  if (disabled) node.title = action.reason || "läuft…";
  else if (action.hint) node.title = action.hint;
  node.addEventListener("click", () => {
    switch (action.id) {
      case "formulate":
        post({ type: "formulate" });
        break;
      case "dispatch":
        post({ type: "dispatch" });
        break;
      case "verify":
        post({ type: "verify" });
        break;
      case "accept":
        post({ type: "accept", prOnly: false });
        break;
      case "reject":
        post({ type: "reject", feedback: commentInput.value });
        break;
      case "drop":
        post({ type: "drop" });
        break;
      case "wake": {
        document.getElementById("tk-wake-input")?.focus();
        break;
      }
      case "reopen":
        post({ type: "setStatus", status: "draft" });
        break;
      default:
        break;
    }
  });
  if (action.id === "wake" && !ticket.assignee) node.disabled = true;
  return node;
}

// ---------- Änderungen ----------

function renderChanges(ticket: Ticket, next: StateMessage): void {
  const section = changesBox;
  if (ticket.status !== "review" || !ticket.branch) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  section.replaceChildren();
  const head = el("div", "tk-panel-head");
  head.append(el("h2", "", "Änderungen"));
  section.append(head);

  if (!changes) {
    if (diffError) {
      section.append(el("p", "tk-error-text", diffError));
      const retry = button("Erneut laden");
      retry.addEventListener("click", () => {
        diffError = "";
        post({ type: "loadDiff" });
        renderChanges(ticket, next);
      });
      section.append(retry);
    } else {
      const load = button("Änderungen laden", "tk-button tk-primary");
      load.addEventListener("click", () => post({ type: "loadDiff" }));
      section.append(load);
    }
    return;
  }

  const added = changes.files.reduce((sum, file) => sum + (file.added || 0), 0);
  const deleted = changes.files.reduce((sum, file) => sum + (file.deleted || 0), 0);
  const summary = el(
    "p",
    "tk-muted",
    `HEAD ${shortHead(changes.head)} · +${added} −${deleted} · ${changes.files.length} Dateien`,
  );
  if (changes.head) summary.title = changes.head;
  section.append(summary);

  const gate = !changes.head
    ? { enabled: false, reason: "Kein HEAD." }
    : next.seenHead === changes.head
      ? { enabled: true, reason: "" }
      : { enabled: false, reason: "noch nicht angesehen" };
  if (!gate.enabled) {
    const see = button("Änderungen ansehen", "tk-button");
    see.addEventListener("click", () => {
      if (changes?.head) post({ type: "markSeen", head: changes.head });
    });
    section.append(see);
  }

  const files = el("div", "tk-file-list");
  for (const file of changes.files) files.append(fileRow(file));
  section.append(files);

  if (changes.commits.length) {
    const commits = el("div", "tk-commits");
    commits.append(el("h3", "", "Commits"));
    for (const commit of changes.commits) {
      const line = el("div", "tk-commit");
      line.append(el("code", "", commit.short));
      line.append(el("span", "", commit.subject));
      const meta = el("span", "tk-muted", `${commit.author} · ${relativeTime(commit.at)}`);
      meta.title = absTime(commit.at);
      line.append(meta);
      commits.append(line);
    }
    section.append(commits);
  }

  if (changes.proofs.length) {
    const proofs = el("div", "tk-proofs");
    proofs.append(el("h3", "", "Nachweise"));
    for (const proof of changes.proofs) {
      const uri = proofUris[proof.path];
      if (proof.image && uri) {
        const image = el("img", "tk-proof-image") as HTMLImageElement;
        image.src = uri;
        image.alt = proof.name;
        image.title = proof.name;
        image.addEventListener("click", () => post({ type: "openFile", path: proof.path }));
        proofs.append(image);
      } else {
        const link = button(proof.name || pathName(proof.path), "tk-link");
        link.addEventListener("click", () => post({ type: "openFile", path: proof.path }));
        proofs.append(link);
      }
    }
    section.append(proofs);
  }
}

function fileRow(file: DiffFile): HTMLElement {
  const box = el("div", "tk-file");
  const head = el("button", "tk-file-head") as HTMLButtonElement;
  head.type = "button";
  head.append(el("span", "tk-file-path", file.path));
  head.append(
    el(
      "span",
      "tk-muted",
      file.binary ? "binär" : `+${file.added} −${file.deleted}`,
    ),
  );
  box.append(head);
  const output = el("div", "tk-file-diff");
  box.append(output);
  let loaded = false;
  head.addEventListener("click", () => {
    if (!loaded) {
      loaded = true;
      post({ type: "loadDiffFile", path: file.path });
    }
    output.hidden = !output.hidden;
  });
  const entry = diffFiles.get(file.path);
  if (entry) {
    output.hidden = false;
    if (entry.error) {
      output.append(el("p", "tk-error-text", entry.error));
    } else {
      output.append(diffPre(entry.diff ?? ""));
    }
  } else {
    output.hidden = true;
  }
  return box;
}

function diffPre(diff: string): HTMLElement {
  const pre = el("pre", "tk-diff");
  for (const line of diff.split(/\r?\n/)) {
    let cls = "tk-diff-line";
    if (line.startsWith("+")) cls += " tk-diff-add";
    else if (line.startsWith("-")) cls += " tk-diff-del";
    else if (line.startsWith("@@")) cls += " tk-diff-hunk";
    else if (line.startsWith("diff ") || line.startsWith("index ")) cls += " tk-diff-meta";
    pre.append(el("span", cls, line || " "));
  }
  return pre;
}

// ---------- Kommentar ----------

function knownNames(): string[] {
  if (!state) return [];
  const names = new Set<string>(["orchestrator", "mensch"]);
  for (const agent of state.roster.agents ?? []) names.add(agent.name);
  for (const team of state.roster.teams ?? []) {
    for (const member of team.members ?? []) names.add(member.blueprint);
  }
  return [...names].filter(Boolean).sort();
}

function renderCommentHint(next: StateMessage): void {
  const text = commentInput.value;
  const known = new Set(knownNames());
  const mentions = [...text.matchAll(/@([\w-]+)/g)]
    .map((match) => match[1])
    .filter((name) => known.has(name));
  wakeHint.textContent = mentions.length ? `weckt: ${[...new Set(mentions)].join(", ")}` : "weckt niemanden";
  noWakeInput.checked = noWake;
  sendCommentButton.disabled = !!busy.comment;
  if (document.activeElement !== commentInput && commentInput.value !== commentText) {
    commentInput.value = commentText;
  }
}

function updateMentions(): void {
  const before = commentInput.value.slice(0, commentInput.selectionStart ?? 0);
  const match = /@([\w-]*)$/.exec(before);
  if (!match) {
    hideMentions();
    return;
  }
  const prefix = match[1].toLowerCase();
  const candidates = knownNames().filter((name) => name.toLowerCase().startsWith(prefix)).slice(0, 8);
  if (!candidates.length) {
    hideMentions();
    return;
  }
  mentionMatches = candidates;
  mentionIndex = Math.min(mentionIndex, candidates.length - 1);
  mentionsBox.replaceChildren();
  candidates.forEach((name, index) => {
    const item = button(name, `tk-mention${index === mentionIndex ? " tk-active" : ""}`);
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      insertMention(name);
    });
    mentionsBox.append(item);
  });
  mentionsBox.hidden = false;
}

function hideMentions(): void {
  mentionMatches = [];
  mentionIndex = 0;
  mentionsBox.hidden = true;
  mentionsBox.replaceChildren();
}

function insertMention(name: string): void {
  const value = commentInput.value;
  const cursor = commentInput.selectionStart ?? value.length;
  const before = value.slice(0, cursor);
  const match = /@([\w-]*)$/.exec(before);
  if (!match) return;
  const start = cursor - match[0].length;
  commentInput.value = `${value.slice(0, start)}@${name} ${value.slice(cursor)}`;
  const position = start + name.length + 2;
  commentInput.setSelectionRange(position, position);
  commentText = commentInput.value;
  hideMentions();
  renderCommentHint(state as StateMessage);
}

function sendComment(): void {
  const text = commentInput.value.trim();
  if (!text || busy.comment) return;
  post({ type: "comment", text, noWake });
}

function scrollToCard(proposal: string): void {
  const target =
    cardsBox.querySelector<HTMLElement>(`[data-proposal="${CSS.escape(proposal)}"]`) ??
    cardsBox.querySelector<HTMLElement>(`[data-key="${CSS.escape(proposal)}"]`);
  if (target) {
    focusCard = "";
    target.scrollIntoView({ block: "start", behavior: "smooth" });
    target.classList.add("tk-card-focus");
  }
}

// ---------- Ereignisse ----------

editBodyButton.addEventListener("click", () => {
  if (!state?.ticket) return;
  editing = true;
  draftBody = state.ticket.body ?? "";
  bodyInput.value = draftBody;
  renderBody(state.ticket, state.rendered);
  bodyInput.focus();
});

bodyInput.addEventListener("input", () => {
  if (!state?.ticket) return;
  draftBody = bodyInput.value;
  dirtyNote.hidden = bodyInput.value === (state.ticket.body ?? "");
  clearTimeout(dirtyTimer);
  dirtyTimer = setTimeout(() => post({ type: "dirty", body: bodyInput.value }), 250);
});

saveBodyButton.addEventListener("click", () => {
  if (!state?.ticket) return;
  post({ type: "saveBody", body: bodyInput.value });
});

discardBodyButton.addEventListener("click", () => {
  if (!state?.ticket) return;
  editing = false;
  draftBody = null;
  bodyInput.value = state.ticket.body ?? "";
  renderBody(state.ticket, state.rendered);
});

titleInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    titleInput.blur();
  }
});

titleInput.addEventListener("blur", () => {
  if (!state?.ticket) return;
  const title = titleInput.value.trim();
  if (title && title !== state.ticket.title) post({ type: "saveTitle", title });
});

commentInput.addEventListener("input", () => {
  commentText = commentInput.value;
  if (state) renderCommentHint(state);
  updateMentions();
});

commentInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    hideMentions();
    return;
  }
  if (!mentionsBox.hidden && mentionMatches.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      mentionIndex = (mentionIndex + delta + mentionMatches.length) % mentionMatches.length;
      updateMentions();
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      insertMention(mentionMatches[mentionIndex]);
      return;
    }
  }
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    sendComment();
  }
});

noWakeInput.addEventListener("change", () => {
  noWake = noWakeInput.checked;
});

sendCommentButton.addEventListener("click", () => sendComment());

(document.getElementById("tk-error-close") as HTMLButtonElement).addEventListener("click", () => {
  errorBanner.hidden = true;
});

window.addEventListener("message", (event: MessageEvent) => {
  const message = event.data as { type?: string } & Record<string, unknown>;
  if (!message || typeof message.type !== "string") return;
  switch (message.type) {
    case "state":
      applyState(message as unknown as StateMessage);
      break;
    case "busy": {
      const action = String(message.action ?? "");
      busy[action] = message.on === true;
      if (state) {
        state.busy = { ...busy };
        rerender();
      }
      break;
    }
    case "result":
      showResult(message);
      break;
    case "diff": {
      changes = (message.changes as Diff | null) ?? null;
      proofUris = (message.proofUris as Record<string, string> | undefined) ?? {};
      diffError = typeof message.error === "string" ? message.error : "";
      if (state) {
        state.changes = changes;
        rerender();
      }
      break;
    }
    case "diffFile": {
      const file = String(message.path ?? "");
      if (file) {
        diffFiles.set(file, {
          diff: typeof message.diff === "string" ? message.diff : undefined,
          error: typeof message.error === "string" ? message.error : undefined,
        });
        if (state) rerender();
      }
      break;
    }
    case "focus":
      if (typeof message.proposal === "string") {
        scrollToCard(message.proposal);
      } else if (message.target === "changes") {
        changesBox.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      break;
    case "draftRequest": {
      const requestId = Number(message.requestId);
      const ticket = state?.ticket;
      post({
        type: "draft",
        requestId,
        body: editing && bodyInput ? bodyInput.value : (draftBody ?? ticket?.body ?? ""),
        title: titleInput.value,
      });
      break;
    }
    default:
      break;
  }
});

function showResult(message: Record<string, unknown>): void {
  const ok = message.ok === true;
  const text = typeof message.message === "string" ? message.message : "";
  const action = typeof message.action === "string" ? message.action : "";
  if (ok) {
    toast.textContent = text || "Erledigt.";
    toast.className = "tk-toast tk-toast-ok";
    toast.hidden = false;
    setTimeout(() => {
      toast.hidden = true;
    }, 3000);
    if (action === "comment") {
      commentText = "";
      commentInput.value = "";
      if (state) renderCommentHint(state);
    }
    if (action === "saveBody") {
      editing = false;
      draftBody = null;
      if (state?.ticket) renderBody(state.ticket, state.rendered);
    }
  } else {
    errorText.textContent = text || "Aktion fehlgeschlagen.";
    errorBanner.hidden = false;
  }
  const link = typeof message.prUrl === "string" ? message.prUrl : "";
  if (ok && link) {
    const open = button("PR öffnen", "tk-link");
    open.addEventListener("click", () => post({ type: "openExternal", url: link }));
    toast.append(" ", open);
  }
}

post({ type: "ready" });
