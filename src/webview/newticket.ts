// „Neues Ticket“: Formular für Satz, Repo, Vorlage, Issue und Wecken.
// Alle Ticketdaten werden per textContent gesetzt; kein innerHTML.

interface Template {
  name: string;
  path: string;
  bytes: number;
}

interface Issue {
  number: number;
  title: string;
  url?: string;
}

type Source = "satz" | "vorlage" | "issue";

type HostMessage =
  | {
      type: "init";
      repos: string[];
      workspaceRepos: string[];
      defaultRepo: string;
      templates: Template[];
      actor: string;
    }
  | { type: "templates"; list?: Template[]; error?: string }
  | { type: "issues"; repo: string; list?: Issue[]; error?: string }
  | { type: "pickedFolder"; path: string }
  | { type: "busy"; on: boolean }
  | { type: "result"; ok: boolean; id: string; message: string };

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const post = (message: unknown): void => vscode.postMessage(message);

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function boot(app: HTMLElement): void {
  const state = {
    repos: [] as string[],
    templates: [] as Template[],
    templateError: "",
    issuesRepo: "",
    issues: [] as Issue[],
    issuesError: "",
    issuesLoading: false,
    repo: "",
    source: "satz" as Source,
    template: "",
    issue: null as number | null,
    wake: true,
    busy: false,
    actor: "",
  };

  const form = element("form", "nt-form");
  form.addEventListener("submit", (event) => event.preventDefault());

  const title = element("h1", "nt-title", "Neues Ticket");

  const errorBox = element("p", "nt-error");
  errorBox.hidden = true;

  const sentenceLabel = element("label", "nt-field");
  sentenceLabel.append(element("span", "nt-label", "Ein Satz, was passieren soll"));
  const sentenceInput = element("textarea", "nt-textarea");
  sentenceInput.rows = 4;
  sentenceInput.placeholder = "Zum Beispiel: Board-Karten zeigen das Alter des Tickets.";
  sentenceLabel.append(sentenceInput);

  const repoField = element("div", "nt-field");
  repoField.append(element("span", "nt-label", "Repo"));
  const repoRow = element("div", "nt-row");
  const repoSelect = element("select", "nt-input");
  const pickButton = element("button", "nt-button", "Ordner wählen…");
  pickButton.type = "button";
  repoRow.append(repoSelect, pickButton);
  const repoPath = element("div", "nt-path");
  repoField.append(repoRow, repoPath);

  const tabs = element("div", "nt-tabs");
  tabs.setAttribute("role", "tablist");
  const tabButtons: Record<Source, HTMLButtonElement> = {
    satz: element("button", "nt-tab", "Satz"),
    vorlage: element("button", "nt-tab", "Vorlage"),
    issue: element("button", "nt-tab", "Issue"),
  };
  for (const [source, button] of Object.entries(tabButtons)) {
    button.type = "button";
    button.dataset.source = source;
    button.setAttribute("role", "tab");
    tabs.append(button);
  }

  const tabBody = element("div", "nt-tabbody");
  const sentenceHint = element(
    "p",
    "nt-hint",
    "Der Satz wird zum Titel und Auftrag; der Orchestrator formuliert daraus das Ticket.",
  );
  const templateGroup = element("div", "nt-tabbody");
  const templateSelect = element("select", "nt-input");
  const templateError = element("p", "nt-error");
  templateError.hidden = true;
  templateGroup.append(
    templateSelect,
    templateError,
    element("p", "nt-hint", "Die Vorlage ergänzt den Auftrag; der Satz bleibt Pflicht."),
  );
  const issueGroup = element("div", "nt-tabbody");
  const issueSelect = element("select", "nt-input");
  const issueError = element("p", "nt-error");
  issueError.hidden = true;
  issueGroup.append(
    issueSelect,
    issueError,
    element("p", "nt-hint", "Mit Issue entfällt der Satz; der Issue-Titel wird übernommen."),
  );
  tabBody.append(sentenceHint, templateGroup, issueGroup);

  const wakeLabel = element("label", "nt-check");
  const wakeBox = element("input");
  wakeBox.type = "checkbox";
  wakeBox.checked = true;
  wakeLabel.append(wakeBox, document.createTextNode(" Orchestrator sofort ausformulieren lassen"));

  const actions = element("div", "nt-actions");
  const createButton = element("button", "nt-primary", "Anlegen");
  createButton.type = "button";
  createButton.disabled = true;
  const busyLabel = element("span", "nt-busy", "Wird angelegt…");
  busyLabel.hidden = true;
  const actorHint = element("span", "nt-hint");
  actions.append(createButton, busyLabel, actorHint);

  form.append(title, errorBox, sentenceLabel, repoField, tabs, tabBody, wakeLabel, actions);
  app.append(form);

  function update(): void {
    createButton.disabled =
      state.busy ||
      !state.repo ||
      (state.source === "issue" ? state.issue === null : sentenceInput.value.trim() === "");
    createButton.textContent = state.busy ? "Wird angelegt…" : "Anlegen";
    busyLabel.hidden = !state.busy;
    repoPath.textContent = state.repo ? `Pfad: ${state.repo}` : "Noch kein Repo gewählt.";
    for (const [source, button] of Object.entries(tabButtons)) {
      button.classList.toggle("active", source === state.source);
      button.setAttribute("aria-selected", String(source === state.source));
    }
    sentenceHint.hidden = state.source !== "satz";
    templateGroup.hidden = state.source !== "vorlage";
    issueGroup.hidden = state.source !== "issue";
    templateSelect.value = state.template;
    issueSelect.value = state.issue === null ? "" : String(state.issue);
  }

  function showError(text: string): void {
    errorBox.textContent = text;
    errorBox.hidden = !text;
  }

  function renderRepos(preferred: string): void {
    repoSelect.replaceChildren();
    const empty = element("option", undefined, "Repo wählen");
    empty.value = "";
    repoSelect.append(empty);
    for (const repo of state.repos) {
      const option = element("option", undefined, repo);
      option.value = repo;
      repoSelect.append(option);
    }
    state.repo = state.repos.includes(preferred) ? preferred : state.repos[0] ?? "";
    repoSelect.value = state.repo;
    update();
  }

  function renderTemplates(): void {
    templateSelect.replaceChildren();
    const none = element("option", undefined, "Ohne Vorlage");
    none.value = "";
    templateSelect.append(none);
    for (const template of state.templates) {
      const option = element("option", undefined, template.name);
      option.value = template.name;
      templateSelect.append(option);
    }
    templateError.textContent = state.templateError;
    templateError.hidden = !state.templateError;
    templateSelect.value = state.template;
    update();
  }

  function renderIssues(): void {
    issueSelect.replaceChildren();
    const none = element("option", undefined, state.issuesLoading ? "Issues werden geladen…" : "Ohne Issue");
    none.value = "";
    issueSelect.append(none);
    for (const issue of state.issues) {
      const option = element("option", undefined, `#${issue.number} ${issue.title}`);
      option.value = String(issue.number);
      issueSelect.append(option);
    }
    issueSelect.disabled = state.issuesLoading || state.issuesError !== "" || !state.repo;
    issueError.textContent = state.issuesError;
    issueError.hidden = !state.issuesError;
    issueSelect.value = state.issue === null ? "" : String(state.issue);
    update();
  }

  function requestIssues(): void {
    if (!state.repo || state.issuesRepo === state.repo) return;
    state.issuesLoading = true;
    state.issuesError = "";
    renderIssues();
    post({ type: "loadIssues", repo: state.repo });
  }

  function selectSource(source: Source): void {
    state.source = source;
    if (source !== "vorlage") state.template = "";
    if (source !== "issue") state.issue = null;
    if (source === "issue") {
      state.issues = [];
      state.issuesRepo = "";
      requestIssues();
    }
    showError("");
    update();
  }

  function selectRepo(repo: string): void {
    state.repo = repo;
    state.issue = null;
    if (state.source === "issue") {
      state.issues = [];
      state.issuesRepo = "";
      state.issuesError = "";
      state.issuesLoading = false;
      requestIssues();
    }
    showError("");
    update();
  }

  for (const [source, button] of Object.entries(tabButtons)) {
    button.addEventListener("click", () => selectSource(source as Source));
  }

  repoSelect.addEventListener("change", () => selectRepo(repoSelect.value));

  pickButton.addEventListener("click", () => post({ type: "pickFolder" }));

  sentenceInput.addEventListener("input", update);

  templateSelect.addEventListener("change", () => {
    state.template = templateSelect.value;
    state.issue = null;
    update();
  });

  issueSelect.addEventListener("change", () => {
    const value = Number.parseInt(issueSelect.value, 10);
    state.issue = Number.isFinite(value) && value > 0 ? value : null;
    state.template = "";
    update();
  });

  wakeBox.addEventListener("change", () => {
    state.wake = wakeBox.checked;
  });

  createButton.addEventListener("click", () => {
    if (createButton.disabled) return;
    showError("");
    post({
      type: "create",
      repo: state.repo,
      sentence: sentenceInput.value,
      template: state.source === "vorlage" ? state.template : "",
      issue: state.source === "issue" ? state.issue : null,
      wake: state.wake,
    });
  });

  window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
    const message = event.data;
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "init": {
        state.repos = Array.isArray(message.repos) ? message.repos.slice() : [];
        state.templates = Array.isArray(message.templates) ? message.templates : [];
        state.actor = message.actor;
        actorHint.textContent = `Schreibt als ${state.actor}.`;
        renderRepos(message.defaultRepo);
        renderTemplates();
        renderIssues();
        return;
      }
      case "templates": {
        state.templates = Array.isArray(message.list) ? message.list : [];
        state.templateError = message.error ?? "";
        renderTemplates();
        return;
      }
      case "issues": {
        if (message.repo !== state.repo) return;
        state.issuesRepo = message.repo;
        state.issues = Array.isArray(message.list) ? message.list : [];
        state.issuesError = message.error ?? "";
        state.issuesLoading = false;
        renderIssues();
        return;
      }
      case "pickedFolder": {
        if (typeof message.path !== "string" || !message.path) return;
        if (!state.repos.includes(message.path)) state.repos.push(message.path);
        renderRepos(message.path);
        selectRepo(message.path);
        return;
      }
      case "busy": {
        state.busy = message.on === true;
        update();
        return;
      }
      case "result": {
        if (!message.ok) showError(message.message || "Anlegen fehlgeschlagen.");
        return;
      }
      default:
        return;
    }
  });

  update();
  post({ type: "ready" });
}

const root = document.getElementById("app");
if (root) boot(root);
