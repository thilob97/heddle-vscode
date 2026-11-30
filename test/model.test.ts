import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FORMULATE_COMMENT,
  INBOX_WORDS,
  STAGES,
  acceptArgs,
  actionBar,
  assigneeInitials,
  blockerEntries,
  boardColumns,
  canTransition,
  changesGate,
  commentArgs,
  decideConfirmArgs,
  decideRejectArgs,
  decidedProposalCards,
  diffArgs,
  diffFileArgs,
  dispatchBlockers,
  dropArgs,
  durationText,
  editArgs,
  filterTickets,
  history,
  historyEndIndex,
  inboxGroups,
  knownRepos,
  lessonArgs,
  newArgs,
  openBlockers,
  prUrl,
  proposalConsequences,
  proposalQuestion,
  proposalStatusWord,
  rejectArgs,
  relativeTime,
  stallAge,
  statusOptions,
  statusWord,
  teamMembers,
  teamOfRepo,
  ticketCards,
  wakeArgs,
  wakeLine,
} from "../src/model";
import type { EventRow, Roster, Ticket, TicketEntry } from "../src/types";

const NOW = 1_700_000_000_000;

function entry(patch: Partial<TicketEntry> = {}): TicketEntry {
  return {
    id: "T-1",
    title: "Ein Ticket",
    status: "todo",
    parent: null,
    assignee: "zap",
    repo: "/repos/app",
    branch: null,
    updated_at: NOW,
    comment_count: 0,
    waiting: [],
    blocked_by: [],
    checks: null,
    verdict: null,
    stall: null,
    last_comment: null,
    sessions: [],
    team: "",
    fabric: "",
    max_cost: null,
    cost: null,
    waits: null,
    ...patch,
  };
}

function ticket(patch: Partial<Ticket> = {}): Ticket {
  return {
    id: "T-1",
    title: "Ein Ticket",
    status: "todo",
    parent: null,
    body: "## Abnahmekriterien\n- geht",
    repo: "/repos/app",
    base: "main",
    branch: "t-1",
    worktree: "/worktrees/t-1",
    assignee: "zap",
    blocked_by: [],
    waiting: [],
    created_at: NOW,
    updated_at: NOW,
    created_by: "mensch",
    issue: null,
    max_cost: null,
    merge: null,
    sessions: [],
    attachments: [],
    cost: null,
    waits: null,
    checks: null,
    verdict: null,
    comments: [],
    decision_proposals: [],
    lesson_proposals: [],
    ...patch,
  };
}

function event(patch: Partial<EventRow> = {}): EventRow {
  return {
    at: NOW,
    kind: "wake",
    ticket: "T-1",
    actor: "mensch",
    target: "ada",
    text: "geweckt",
    reason: null,
    ...patch,
  };
}

const roster: Roster = {
  team: "herdr-app",
  agents: [],
  blueprints: [],
  teams: [
    {
      name: "herdr-app",
      fabric: "standard",
      repos: ["/repos/app", "/repos/lib"],
      members: [{ blueprint: "zap" }, { blueprint: "ada" }],
      reviewer: "ada",
      agents: [],
    },
    {
      name: "andere",
      fabric: "experiment",
      repos: ["/repos/other"],
      members: [{ blueprint: "bob" }],
      reviewer: "ada",
      agents: [],
    },
  ],
  fabrics: [],
};

test("Statuswörter und Übergänge", () => {
  assert.deepEqual(STAGES.map((stage) => stage.label), [
    "Entwurf",
    "Geplant",
    "In Arbeit",
    "Prüfung",
    "Fertig",
  ]);
  assert.equal(statusWord("review"), "Prüfung");
  assert.equal(statusWord("unbekannt"), "unbekannt");
  assert.equal(statusWord(null), "");

  assert.equal(canTransition("draft", "todo"), true);
  assert.equal(canTransition("done", "doing"), false);
  assert.equal(canTransition("dropped", "draft"), true);

  const draft = statusOptions("draft");
  assert.deepEqual(draft.map((option) => option.key), ["draft", "todo", "dropped"]);
  assert.equal(draft[2].drop, true);
  assert.equal(draft[0].drop, undefined);

  assert.deepEqual(statusOptions("done"), [
    { key: "done", label: "Fertig", disabled: true, reason: "Fertig ist abgeschlossen." },
  ]);
});

test("Blocker und Verteilen", () => {
  const tickets = [
    entry({ id: "T-1", status: "todo" }),
    entry({ id: "T-2", status: "done" }),
    entry({ id: "T-3", status: "dropped" }),
  ];
  const subject = ticket({ blocked_by: ["T-2", "T-3", "T-9"] });
  assert.deepEqual(
    blockerEntries(subject, tickets).map((item) => [item.id, item.status, item.open]),
    [
      ["T-2", "done", false],
      ["T-3", "dropped", false],
      ["T-9", null, true],
    ],
  );
  assert.deepEqual(openBlockers(subject, tickets), ["T-9"]);
  assert.deepEqual(dispatchBlockers(subject, tickets), ["Blockiert durch T-9"]);

  const missing = ticket({ repo: null, body: "ohne Abschnitt", assignee: null });
  assert.deepEqual(dispatchBlockers(missing, tickets), [
    "Repo fehlt",
    "Abschnitt „Abnahmekriterien“ fehlt",
    "Kein Zuständiger",
  ]);
});

test("Abnahme nur für gesehenen HEAD", () => {
  assert.deepEqual(changesGate(null, ""), {
    enabled: false,
    reason: "Änderungen sind nicht geladen",
  });
  assert.deepEqual(changesGate({ head: "abcdef123456" }, ""), {
    enabled: false,
    reason: "Änderungen für HEAD abcdef1 ansehen",
  });
  assert.deepEqual(changesGate({ head: "abcdef123456" }, "abcdef123456"), {
    enabled: true,
    reason: "",
  });
  assert.deepEqual(diffArgs("T-1"), ["diff", "T-1", "--json"]);
  assert.deepEqual(diffArgs("T-1", { file: "a.ts" }), ["diff", "T-1", "--json", "--file=a.ts"]);
  assert.deepEqual(diffFileArgs("T-1", "a.ts"), ["diff", "T-1", "--file=a.ts"]);
});

test("Aktionsleiste je Status", () => {
  const ids = (status: string): string[] =>
    actionBar(ticket({ status }), [entry()], null, "").map((action) => action.id);

  assert.deepEqual(ids("draft"), ["formulate", "drop"]);
  assert.deepEqual(ids("todo"), ["dispatch", "drop"]);
  assert.deepEqual(ids("doing"), ["verify", "wake", "drop"]);
  assert.deepEqual(ids("review"), ["accept", "reject", "drop"]);
  assert.deepEqual(ids("done"), []);
  assert.deepEqual(ids("dropped"), ["reopen"]);

  const formulate = actionBar(ticket({ status: "draft" }))[0];
  assert.equal(formulate.kind, "primary");
  assert.equal(formulate.hint, FORMULATE_COMMENT);

  const blocked = actionBar(ticket({ status: "todo", blocked_by: ["T-2"] }), [
    entry({ id: "T-2", status: "doing" }),
  ]);
  assert.equal(blocked[0].disabled, true);
  assert.equal(blocked[0].reason, "Blockiert durch T-2");

  const review = actionBar(ticket({ status: "review" }), [], { head: "abc" }, "");
  assert.equal(review[0].disabled, true);
  assert.equal(review[0].reason, "Änderungen für HEAD abc ansehen");
  assert.equal(review[1].disabled, false);
  assert.equal(review[1].hint, "Der Text aus dem Kommentarfeld wird das Feedback.");

  const noWorktree = actionBar(ticket({ status: "doing", worktree: null, assignee: null }));
  assert.equal(noWorktree[0].reason, "Kein Worktree – erst verteilen");
  assert.equal(noWorktree[1].reason, "Kein Zuständiger");
  assert.equal(noWorktree[2].kind, "danger");
});

test("Vorschläge und Karten", () => {
  assert.equal(proposalQuestion("Bitte  so  bleiben. "), "Soll „Bitte so bleiben“ gelten?");
  assert.equal(proposalQuestion("Schon eine Frage?"), "Schon eine Frage?");
  assert.equal(proposalQuestion(""), "");
  assert.deepEqual(proposalConsequences("lesson"), {
    accept: "Die Lehre landet in .fabric/lessons.md.",
    reject: "Die Lehre wird verworfen und nicht festgehalten.",
  });
  assert.equal(proposalStatusWord("accepted"), "übernommen");
  assert.equal(proposalStatusWord("unbekannt"), "");

  const openTicket = ticket({
    decision_proposals: [{ id: "D1", at: NOW, by: "zap", text: "Wir nutzen X.", reason: "weil" }],
    lesson_proposals: [{ id: "L1", at: NOW, by: "ada", text: "Immer testen.", reason: null }],
  });
  const events: EventRow[] = [
    event({ kind: "decision", text: "bestätigt: Alte Entscheidung.", at: NOW - 10 }),
    event({ kind: "lesson", text: "verworfen: Alte Lehre.", at: NOW - 20 }),
  ];
  const cards = ticketCards(openTicket, events);
  assert.deepEqual(cards.map((card) => [card.kind, card.status, card.id]), [
    ["decision", "open", "D1"],
    ["lesson", "open", "L1"],
    ["decision", "accepted", ""],
    ["lesson", "rejected", ""],
  ]);
  assert.equal(cards[0].question, "Soll „Wir nutzen X“ gelten?");
  assert.deepEqual(cards[0].acceptArgs, ["decide", "confirm", "T-1", "D1", "--from=mensch"]);
  assert.deepEqual(cards[1].rejectArgs, ["lesson", "discard", "T-1", "L1", "--from=mensch"]);
  assert.equal(cards[2].decidedAt, NOW - 10);

  const decided = decidedProposalCards(events, "T-2");
  assert.deepEqual(decided, []);
  assert.equal(decidedProposalCards(events, null).length, 2);

  const duplicate = ticketCards(
    ticket({
      decision_proposals: [{ id: "D2", at: NOW, by: "zap", text: "Alte Entscheidung.", reason: null }],
    }),
    [event({ kind: "decision", text: "bestätigt: Alte Entscheidung.", at: NOW - 5 })],
  );
  assert.deepEqual(duplicate.map((card) => card.status), ["open"]);
});

test("Verlauf mischt Kommentare und Wecken", () => {
  const subject = ticket({
    comments: [
      { n: 1, at: NOW - 30, author: "mensch", text: "Hallo", mentions: [] },
      { n: 2, at: NOW - 10, author: "ada", text: "Fertig", mentions: ["zap"] },
    ],
  });
  const rows = history(subject, [
    event({ at: NOW - 20, text: "geweckt", target: "ada" }),
    event({ at: NOW - 5, kind: "comment", text: "ignoriert" }),
    event({ at: NOW - 5, ticket: "T-2", text: "anderes Ticket" }),
  ]);
  assert.deepEqual(rows.map((row) => [row.kind, row.at]), [
    ["comment", NOW - 30],
    ["wake", NOW - 20],
    ["comment", NOW - 10],
  ]);
  assert.equal(historyEndIndex(subject, []), 3);
  assert.equal(historyEndIndex(ticket({ comments: [] }), []), 2);

  assert.equal(wakeLine({ target: "ada", text: "geweckt" }), "→ ada geweckt");
  assert.equal(wakeLine({ target: "", text: "an orchestrator" }), "→ an den Orchestrator");
  assert.equal(wakeLine({ target: "zap", text: "unterdrückt: voll" }), "→ zap: unterdrückt: voll");
  assert.equal(wakeLine({ target: null, text: null }), "→ geweckt");
});

test("Zeitangaben", () => {
  assert.equal(relativeTime(NOW, NOW), "gerade eben");
  assert.equal(relativeTime(NOW - 5 * 60000, NOW), "vor 5 min");
  assert.equal(relativeTime(NOW - 3 * 3600000, NOW), "vor 3 h");
  assert.equal(relativeTime(NOW - 25 * 3600000, NOW), "vor 1 Tag");
  assert.equal(relativeTime(NOW - 3 * 86400000, NOW), "vor 3 Tagen");
  const old = new Date(NOW - 10 * 86400000);
  const two = (value: number): string => String(value).padStart(2, "0");
  assert.equal(
    relativeTime(NOW - 10 * 86400000, NOW),
    `${two(old.getDate())}.${two(old.getMonth() + 1)}.${old.getFullYear()}`,
  );
  assert.equal(relativeTime(null, NOW), "");

  assert.equal(stallAge(NOW, NOW), "gerade eben");
  assert.equal(stallAge(NOW - 90 * 60000, NOW), "1 h");
  assert.equal(stallAge(NOW - 3 * 86400000, NOW), "3 Tagen");
  assert.equal(stallAge(undefined, NOW), "");

  assert.equal(durationText(0), "0 min");
  assert.equal(durationText(30_000), "< 1 min");
  assert.equal(durationText(12 * 60000), "12 min");
  assert.equal(durationText(65 * 60000), "1 h 05 min");
  assert.equal(durationText(null), "—");
});

test("Team, Fabric und Repos aus dem Roster", () => {
  assert.deepEqual(teamOfRepo(roster, "/repos/lib"), { team: "herdr-app", fabric: "standard" });
  assert.deepEqual(teamOfRepo(roster, "/repos/other"), { team: "andere", fabric: "experiment" });
  assert.equal(teamOfRepo(roster, "/repos/unknown"), null);
  assert.equal(teamOfRepo(roster, ""), null);
  assert.deepEqual(teamMembers(roster, "herdr-app"), ["zap", "ada"]);
  assert.deepEqual(teamMembers(roster, "fehlt"), []);
  assert.deepEqual(knownRepos(roster), ["/repos/app", "/repos/lib", "/repos/other"]);
});

test("Filter und Board", () => {
  const tickets = [
    entry({ id: "T-1", status: "todo", repo: "/repos/app", updated_at: NOW }),
    entry({ id: "T-2", status: "done", repo: "/repos/other", updated_at: NOW - 1 }),
    entry({ id: "T-3", status: "dropped", repo: "/repos/app", updated_at: NOW - 2 }),
    entry({ id: "T-4", status: "draft", repo: null, title: "Finde mich" }),
  ];
  const all = filterTickets(tickets, { ...emptyFilters(), includeDropped: true }, roster);
  assert.deepEqual(all.map((item) => item.id), ["T-1", "T-2", "T-3", "T-4"]);

  const standard = filterTickets(tickets, { ...emptyFilters(), fabric: "standard" }, roster);
  assert.deepEqual(standard.map((item) => item.id), ["T-1"]);

  const unknown = filterTickets(tickets, { ...emptyFilters(), fabric: "gibt-es-nicht" }, roster);
  assert.deepEqual(unknown, []);

  const noFabric = filterTickets(tickets, { ...emptyFilters(), includeDropped: true }, roster);
  assert.deepEqual(noFabric.map((item) => item.id), ["T-1", "T-2", "T-3", "T-4"]);

  const search = filterTickets(
    tickets,
    { ...emptyFilters(), search: "FINDE", includeDropped: true },
    roster,
  );
  assert.deepEqual(search.map((item) => item.id), ["T-4"]);

  const team = filterTickets(tickets, { ...emptyFilters(), team: "andere" }, roster);
  assert.deepEqual(team.map((item) => item.id), ["T-2"]);

  const repo = filterTickets(tickets, { ...emptyFilters(), repo: "/repos/app" }, roster);
  assert.deepEqual(repo.map((item) => item.id), ["T-1"]);

  const columns = boardColumns(all, 1);
  assert.deepEqual(columns.map((column) => column.key), [
    "draft",
    "todo",
    "doing",
    "review",
    "done",
    "dropped",
  ]);
  assert.deepEqual(columns.map((column) => [column.key, column.tickets.length, column.total]), [
    ["draft", 1, 1],
    ["todo", 1, 1],
    ["doing", 0, 0],
    ["review", 0, 0],
    ["done", 1, 1],
    ["dropped", 1, 1],
  ]);

  const many = boardColumns(
    [
      entry({ id: "T-1", status: "done", updated_at: 3 }),
      entry({ id: "T-2", status: "done", updated_at: 2 }),
      entry({ id: "T-3", status: "done", updated_at: 1 }),
    ],
    2,
  );
  assert.deepEqual(many[4].tickets.map((item) => item.id), ["T-1", "T-2"]);
  assert.equal(many[4].total, 3);
  assert.equal(many.length, 5);
});

function emptyFilters() {
  return { fabric: "", team: "", repo: "", search: "", includeDropped: false };
}

test("Initialen", () => {
  assert.equal(assigneeInitials("ada"), "A");
  assert.equal(assigneeInitials("zap agent"), "ZA");
  assert.equal(assigneeInitials("  thilo-bob  "), "TB");
  assert.equal(assigneeInitials(""), "");
  assert.equal(assigneeInitials(null), "");
  assert.equal(assigneeInitials("a b c"), "AB");
});

test("Inbox-Gruppen in fester Reihenfolge", () => {
  assert.deepEqual(Object.keys(INBOX_WORDS), [
    "review",
    "question",
    "attention",
    "decision",
    "lesson",
    "approval",
  ]);
  const entries = [
    { id: "1", kind: "question", ticket: "T-1", at: NOW, from: "zap", text: "?" },
    { id: "2", kind: "review", ticket: "T-2", at: NOW, from: "ada", text: "!" },
    { id: "3", kind: "review", ticket: "T-3", at: NOW, from: "ada", text: "!" },
    { id: "4", kind: "unbekannt", ticket: "T-4", at: NOW, from: "heddle", text: "?" },
  ];
  const groups = inboxGroups(entries);
  assert.deepEqual(groups.map((group) => [group.key, group.label, group.count]), [
    ["review", "Prüfung", 2],
    ["question", "Frage", 1],
  ]);
  assert.deepEqual(groups[0].entries.map((item) => item.id), ["2", "3"]);
  assert.deepEqual(inboxGroups([]), []);
});

test("CLI-Argumente", () => {
  assert.deepEqual(commentArgs("T-1", "-wichtig", "mensch"), [
    "comment",
    "T-1",
    "--from=mensch",
    "--",
    "-wichtig",
  ]);
  assert.deepEqual(commentArgs("T-1", "Text", "mensch", { noWake: true }), [
    "comment",
    "T-1",
    "--from=mensch",
    "--no-wake",
    "--",
    "Text",
  ]);
  assert.deepEqual(newArgs("Satz", { repo: "/r", wake: false, template: "bug", issue: 7 }), [
    "new",
    "--repo=/r",
    "--no-wake",
    "--template=bug",
    "--issue=7",
    "--from=mensch",
    "--",
    "Satz",
  ]);
  assert.deepEqual(newArgs(""), ["new", "--from=mensch"]);
  assert.deepEqual(newArgs("", { issue: 3 }), ["new", "--issue=3", "--from=mensch"]);
  assert.deepEqual(acceptArgs("T-1"), ["accept", "T-1"]);
  assert.deepEqual(acceptArgs("T-1", { prOnly: true }), ["accept", "T-1", "--pr-only"]);
  assert.deepEqual(rejectArgs("T-1", "neu machen"), ["reject", "T-1", "--", "neu machen"]);
  assert.deepEqual(dropArgs("T-1", "weg", "zap"), ["drop", "T-1", "--from=zap", "--", "weg"]);
  assert.deepEqual(wakeArgs("T-1", "ada"), ["wake", "T-1", "ada", "--from=mensch"]);
  assert.deepEqual(wakeArgs("T-1", "ada", "zap", "weiter"), [
    "wake",
    "T-1",
    "ada",
    "--from=zap",
    "--",
    "weiter",
  ]);
  assert.deepEqual(editArgs("T-1", { title: "Neu", repo: "/r", base: "main" }, "zap"), [
    "edit",
    "T-1",
    "--title=Neu",
    "--repo=/r",
    "--base=main",
    "--from=zap",
  ]);
  assert.deepEqual(decideConfirmArgs("T-1", "D1"), [
    "decide",
    "confirm",
    "T-1",
    "D1",
    "--from=mensch",
  ]);
  assert.deepEqual(decideRejectArgs("T-1", "D1", "ada"), [
    "decide",
    "reject",
    "T-1",
    "D1",
    "--from=ada",
  ]);
  assert.deepEqual(lessonArgs("T-1", "confirm", "L1"), ["lesson", "confirm", "T-1", "L1", "--from=mensch"]);
  assert.equal(prUrl("fertig: https://github.com/x/y/pull/42 (offen)"), "https://github.com/x/y/pull/42");
  assert.equal(prUrl("keine Adresse"), "");
});
