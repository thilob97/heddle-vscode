// Schreibaktionen und Dialoge der Befehle: Abnehmen, Zurückweisen, Verwerfen,
// Prüfen, Verteilen, Wecken, Öffnen sowie die Posteingangs- und Filterbefehle.
// Alle Aufrufe laufen über `state.enqueue`; die Argv kommen aus `model.ts`.

import * as vscode from "vscode";

import { HeddleError, TIMEOUTS, type RunOptions } from "./cli";
import { actor, type HeddleDeps } from "./deps";
import { EMPTY_FILTERS, acceptArgs, dropArgs, rejectArgs, wakeArgs } from "./model";
import type { InboxEntry, Roster } from "./types";

export interface WriteOutcome {
  ok: boolean;
  code: number;
  stdout: string;
  message: string;
}

async function showError(message: string): Promise<void> {
  const choice = await vscode.window.showErrorMessage(message, "Ausgabe zeigen");
  if (choice === "Ausgabe zeigen") {
    await vscode.commands.executeCommand("heddle.showOutput");
  }
}

async function runWrite(
  deps: HeddleDeps,
  args: string[],
  opts: RunOptions = {},
  progressTitle = "",
): Promise<WriteOutcome> {
  const task = async (): Promise<WriteOutcome> => {
    try {
      const result = await deps.state.enqueue(() => deps.heddle.run(args, opts));
      return { ok: true, code: result.code, stdout: result.stdout, message: "" };
    } catch (error) {
      const message = error instanceof HeddleError ? error.message : String(error);
      return { ok: false, code: error instanceof HeddleError ? error.code : -1, stdout: "", message };
    }
  };
  const outcome = progressTitle
    ? await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: progressTitle,
          cancellable: false,
        },
        task,
      )
    : await task();
  if (!outcome.ok) {
    void showError(outcome.message);
  } else {
    vscode.window.setStatusBarMessage(`heddle ${args[0]}: erledigt`, 3000);
  }
  return outcome;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** „T-12 abnehmen?“; „Nur PR öffnen“ erzeugt nur den PR. */
export async function acceptTicket(deps: HeddleDeps, id: string): Promise<void> {
  let ticket;
  try {
    ticket = (await deps.state.loadTicket(id)).ticket;
  } catch (error) {
    await showError(errorText(error));
    return;
  }
  const detail = `Basis: ${ticket.base || "—"} · Worktree: ${ticket.worktree || "—"} · Sessions: ${ticket.sessions?.length ?? 0}`;
  const choice = await vscode.window.showWarningMessage(
    `${id} abnehmen?`,
    { modal: true, detail },
    "Abnehmen",
    "Nur PR öffnen",
    "Abbrechen",
  );
  if (choice !== "Abnehmen" && choice !== "Nur PR öffnen") return;
  const outcome = await runWrite(
    deps,
    acceptArgs(id, { prOnly: choice === "Nur PR öffnen" }),
    { timeoutMs: TIMEOUTS.accept },
    `${id} abnehmen…`,
  );
  if (!outcome.ok) return;
  const match = outcome.stdout.match(/https:\/\/\S+\/pull\/\d+/);
  if (match) {
    const open = await vscode.window.showInformationMessage(`${id} angenommen.`, "PR öffnen");
    if (open === "PR öffnen") {
      await vscode.env.openExternal(vscode.Uri.parse(match[0]));
    }
  }
}

/** Feedback aus dem Aufrufer oder per Eingabe; leer bricht ab. */
export async function rejectTicket(deps: HeddleDeps, id: string, feedback = ""): Promise<void> {
  let text = feedback.trim();
  if (!text) {
    const input = await vscode.window.showInputBox({
      title: `${id} zurückweisen`,
      prompt: "Feedback an den Agenten",
      value: feedback,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "Feedback darf nicht leer sein."),
    });
    if (input === undefined) return;
    text = input.trim();
  }
  if (!text) return;
  await runWrite(deps, rejectArgs(id, text), { timeoutMs: TIMEOUTS.write });
}

/** Grund abfragen, dann modal bestätigen; `drop` beendet Sessions. */
export async function dropTicket(deps: HeddleDeps, id: string): Promise<void> {
  const reason = await vscode.window.showInputBox({
    title: `${id} verwerfen`,
    prompt: "Grund für das Verwerfen",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "Grund darf nicht leer sein."),
  });
  if (reason === undefined || !reason.trim()) return;
  const choice = await vscode.window.showWarningMessage(
    `${id} verwerfen?`,
    { modal: true, detail: "Sessions werden beendet; der Worktree bleibt." },
    "Verwerfen",
    "Abbrechen",
  );
  if (choice !== "Verwerfen") return;
  await runWrite(deps, dropArgs(id, reason.trim(), actor()), { timeoutMs: TIMEOUTS.write });
}

/** `heddle verify`; Exit 1 ist eine rote Prüfung und kein Fehler. */
export async function verifyTicket(deps: HeddleDeps, id: string): Promise<void> {
  const outcome = await runWrite(
    deps,
    ["verify", id, `--from=${actor()}`],
    { timeoutMs: TIMEOUTS.verify, allowExitCodes: [0, 1] },
    `${id} prüfen…`,
  );
  if (!outcome.ok) return;
  if (outcome.code === 1) {
    const choice = await vscode.window.showWarningMessage("Prüfung rot", "Ausgabe zeigen");
    if (choice === "Ausgabe zeigen") {
      await vscode.commands.executeCommand("heddle.showOutput");
    }
  }
}

/** `heddle dispatch` mit langem Zeitlimit. */
export async function dispatchTicket(deps: HeddleDeps, id: string): Promise<void> {
  await runWrite(
    deps,
    ["dispatch", id, `--from=${actor()}`],
    { timeoutMs: TIMEOUTS.dispatch },
    `${id} verteilen…`,
  );
}

/** Wecken mit optionalem Text; ohne Zuständigen passiert nichts. */
export async function wakeTicket(deps: HeddleDeps, id: string): Promise<void> {
  let assignee = "";
  try {
    assignee = (await deps.state.loadTicket(id)).ticket.assignee ?? "";
  } catch (error) {
    await showError(errorText(error));
    return;
  }
  if (!assignee) {
    void vscode.window.showWarningMessage(`${id} hat keinen Zuständigen.`);
    return;
  }
  const text = await vscode.window.showInputBox({
    title: `${id}: ${assignee} wecken`,
    prompt: "Text an den Agenten (optional)",
    ignoreFocusOut: true,
  });
  if (text === undefined) return;
  await runWrite(deps, wakeArgs(id, assignee, actor(), text.trim()), {
    timeoutMs: TIMEOUTS.write,
  });
}

async function ticketOf(deps: HeddleDeps, id: string) {
  try {
    return (await deps.state.loadTicket(id)).ticket;
  } catch (error) {
    await showError(errorText(error));
    return null;
  }
}

/** Worktree im neuen Fenster; ohne Worktree bietet `todo` das Verteilen an. */
export async function openWorktree(deps: HeddleDeps, id: string): Promise<void> {
  const ticket = await ticketOf(deps, id);
  if (!ticket) return;
  if (ticket.worktree) {
    await vscode.commands.executeCommand(
      "vscode.openFolder",
      vscode.Uri.file(ticket.worktree),
      { forceNewWindow: true },
    );
    return;
  }
  if (ticket.status === "todo") {
    const choice = await vscode.window.showWarningMessage(
      `${id} hat noch keinen Worktree.`,
      "Verteilen",
    );
    if (choice === "Verteilen") await dispatchTicket(deps, id);
    return;
  }
  void vscode.window.showWarningMessage(`${id} hat keinen Worktree.`);
}

/** Repo im neuen Fenster. */
export async function openRepo(deps: HeddleDeps, id: string): Promise<void> {
  const known = deps.state.snapshot?.tickets.find((entry) => entry.id === id)?.repo;
  let repo = known ?? "";
  if (!repo) {
    const ticket = await ticketOf(deps, id);
    if (!ticket) return;
    repo = ticket.repo ?? "";
  }
  if (!repo) {
    void vscode.window.showWarningMessage(`${id} hat kein Repo.`);
    return;
  }
  await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(repo), {
    forceNewWindow: true,
  });
}

/** `decide confirm|reject` aus dem Posteingang; ohne IDs passiert nichts. */
export async function inboxDecision(
  deps: HeddleDeps,
  entry: InboxEntry | null | undefined,
  accept: boolean,
): Promise<void> {
  const ticket = String(entry?.ticket ?? "").trim();
  const proposal = String(entry?.proposal ?? "").trim();
  if (!ticket || !proposal) return;
  const args = accept
    ? ["decide", "confirm", ticket, proposal, `--from=${actor()}`]
    : ["decide", "reject", ticket, proposal, `--from=${actor()}`];
  await runWrite(deps, args, { timeoutMs: TIMEOUTS.write });
}

/** `lesson confirm|discard` aus dem Posteingang; ohne IDs passiert nichts. */
export async function inboxLesson(
  deps: HeddleDeps,
  entry: InboxEntry | null | undefined,
  accept: boolean,
): Promise<void> {
  const ticket = String(entry?.ticket ?? "").trim();
  const proposal = String(entry?.proposal ?? "").trim();
  if (!ticket || !proposal) return;
  await runWrite(
    deps,
    ["lesson", accept ? "confirm" : "discard", ticket, proposal, `--from=${actor()}`],
    { timeoutMs: TIMEOUTS.write },
  );
}

/** „Erneut starten“ weckt den Agenten des Aufmerksamkeitseintrags. */
export async function inboxRetry(
  deps: HeddleDeps,
  entry: InboxEntry | null | undefined,
): Promise<void> {
  const ticket = String(entry?.ticket ?? "").trim();
  const agent = String(entry?.agent ?? "").trim();
  if (!ticket || !agent) return;
  await runWrite(deps, wakeArgs(ticket, agent, actor(), "Erneut starten"), {
    timeoutMs: TIMEOUTS.write,
  });
}

interface Choice {
  label: string;
  description: string;
  key: "search" | "fabric" | "team" | "repo" | "dropped" | "clear";
}

async function pickOne(
  title: string,
  current: string,
  allLabel: string,
  values: string[],
): Promise<string | null> {
  const items = [
    { label: allLabel, value: "" },
    ...values.map((value) => ({ label: value, value })),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: current || allLabel,
  });
  return picked ? picked.value : null;
}

export async function clearFilters(deps: HeddleDeps): Promise<void> {
  await deps.state.setFilters({ ...EMPTY_FILTERS });
}

/** Filtermenü der Seitenleiste; jede Auswahl wirkt sofort. */
export async function pickFilters(deps: HeddleDeps): Promise<void> {
  const filters = deps.state.filters;
  const roster = deps.state.snapshot?.roster;
  const choices: Choice[] = [
    { key: "search", label: "$(search) Suche", description: filters.search || "alle" },
    { key: "fabric", label: "$(symbol-color) Fabric", description: filters.fabric || "alle" },
    { key: "team", label: "$(organization) Team", description: filters.team || "alle" },
    { key: "repo", label: "$(repo) Repo", description: filters.repo || "alle" },
    {
      key: "dropped",
      label: `$(eye) Verworfene anzeigen: ${filters.includeDropped ? "an" : "aus"}`,
      description: "",
    },
    { key: "clear", label: "$(clear-all) Filter zurücksetzen", description: "" },
  ];
  const choice = await vscode.window.showQuickPick(choices, {
    title: "Tickets filtern",
    placeHolder: "Filter wählen",
  });
  if (!choice) return;

  switch (choice.key) {
    case "search": {
      const value = await vscode.window.showInputBox({
        title: "Suche",
        prompt: "In ID, Titel, Zuständigem und Repo",
        value: filters.search,
        ignoreFocusOut: true,
      });
      if (value === undefined) return;
      await deps.state.setFilters({ search: value.trim() });
      return;
    }
    case "fabric": {
      const values: string[] = [];
      for (const fabric of roster?.fabrics ?? []) values.push(fabric.name);
      for (const team of roster?.teams ?? []) if (team.fabric) values.push(team.fabric);
      const value = await pickOne(
        "Fabric",
        filters.fabric,
        "Alle Fabrics",
        [...new Set(values)].sort((a, b) => a.localeCompare(b)),
      );
      if (value === null) return;
      const teamStillValid = !filters.team || !value || teamHasFabric(roster, filters.team, value);
      await deps.state.setFilters({
        fabric: value,
        team: teamStillValid ? filters.team : "",
        repo: teamStillValid ? filters.repo : "",
      });
      return;
    }
    case "team": {
      const values: string[] = [];
      for (const team of roster?.teams ?? []) {
        if (filters.fabric && team.fabric !== filters.fabric) continue;
        values.push(team.name);
      }
      const value = await pickOne("Team", filters.team, "Alle Teams", values);
      if (value === null) return;
      const repoStillValid = !filters.repo || !value || repoHasTeam(roster, filters.repo, value);
      await deps.state.setFilters({ team: value, repo: repoStillValid ? filters.repo : "" });
      return;
    }
    case "repo": {
      const values: string[] = [];
      for (const team of roster?.teams ?? []) {
        if (filters.fabric && team.fabric !== filters.fabric) continue;
        if (filters.team && team.name !== filters.team) continue;
        values.push(...(team.repos ?? []));
      }
      const value = await pickOne(
        "Repo",
        filters.repo,
        "Alle Repos",
        [...new Set(values)].sort((a, b) => a.localeCompare(b)),
      );
      if (value === null) return;
      await deps.state.setFilters({ repo: value });
      return;
    }
    case "dropped":
      await deps.state.setFilters({ includeDropped: !filters.includeDropped });
      return;
    case "clear":
      await clearFilters(deps);
      return;
  }
}

function teamHasFabric(roster: Roster | null | undefined, team: string, fabric: string): boolean {
  return (roster?.teams ?? []).some((item) => item.name === team && item.fabric === fabric);
}

function repoHasTeam(roster: Roster | null | undefined, repo: string, team: string): boolean {
  return (roster?.teams ?? []).some(
    (item) => item.name === team && (item.repos ?? []).includes(repo),
  );
}
