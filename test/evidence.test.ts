// Abnahmekriterien: Argumente, Pipeline-Schritte, Karte aus `heddle.evidence/1`
// und die Webview-Nachrichten dazu.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  acceptArgs,
  criteriaEditable,
  criterionAddArgs,
  criterionConfirmArgs,
  evidenceGate,
  evidenceView,
  pipelineStepNames,
  shortCriterionReason,
} from "../src/model";
import { parseTicketMessage, writeAction } from "../src/ticketLogic";
import type { Evidence } from "../src/types";

function card(overrides: Partial<Evidence> = {}): Evidence {
  return {
    schema: "heddle.evidence/1",
    ticket: "T-1",
    status: "review",
    head: "9f2c1ab4e0d3",
    tree_dirty: false,
    closed: false,
    acceptable: false,
    blocked_by: [{ reason: "criterion", criterion: "AC-3", state: "open", text: "AC-3 offen (nicht bestätigt)" }],
    criteria: [
      { id: "AC-1", text: "Tests grün", kind: "step", step: "test", command: "go test", rev: 1, state: "met",
        reason: "Schritt grün", evidence: { run: 3, head: "9f2c1ab4e0d3", step_state: "pass", exit: 0 } },
      { id: "AC-2", text: "Formatiert", kind: "step", step: "format", command: "gofmt", rev: 1, state: "stale",
        reason: "Lauf auf anderem HEAD", evidence: { run: 2, head: "41be0c7aaaa", step_state: "pass", exit: 0 } },
      { id: "AC-3", text: "Druck lesbar", kind: "manual", step: null, command: null, rev: 1, state: "open",
        reason: "nicht bestätigt", evidence: null },
    ],
    ...overrides,
  };
}

test("Argumente für criterion und accept", () => {
  assert.deepEqual(criterionAddArgs("T-1", " Tests grün ", "test"),
    ["criterion", "add", "T-1", "--from=mensch", "--step=test", "--", "Tests grün"]);
  assert.deepEqual(criterionAddArgs("T-1", "-- Strich", "", "thilo"),
    ["criterion", "add", "T-1", "--from=thilo", "--manual", "--", "-- Strich"]);
  assert.deepEqual(criterionConfirmArgs("T-1", "AC-3", " Probedruck "),
    ["criterion", "confirm", "T-1", "AC-3", "--note=Probedruck", "--from=mensch"]);
  assert.deepEqual(acceptArgs("T-1", { force: true, reason: "später" }), ["accept", "T-1", "--force", "--reason=später"]);
  assert.deepEqual(acceptArgs("T-1", { prOnly: true, force: true, reason: "PR" }),
    ["accept", "T-1", "--pr-only", "--force", "--reason=PR"]);
  assert.deepEqual(acceptArgs("T-1", { force: true, reason: " " }), ["accept", "T-1"]);
  assert.equal(criteriaEditable("todo"), true);
  assert.equal(criteriaEditable("doing"), false);
});

test("pipelineStepNames liest Namen ohne Doppelte", () => {
  assert.deepEqual(pipelineStepNames('{"steps":[{"name":"test"},{"name":"lint"},{"name":"test"},{}]}'), ["test", "lint"]);
  assert.deepEqual(pipelineStepNames("kaputt"), []);
});

test("evidenceView: Zustände, Belege, Bestätigen und Sperre", () => {
  const view = evidenceView(card(), "review");
  assert.ok(view);
  assert.equal(view.met, 1);
  assert.deepEqual(view.rows.map((row) => [row.id, row.word, row.tone]), [
    ["AC-1", "erfüllt", "pass"], ["AC-2", "veraltet", "stale"], ["AC-3", "offen", "fail"],
  ]);
  assert.equal(view.rows[0].proof, "Lauf #3 · exit 0");
  assert.equal(view.rows[1].proof, "Lauf #2 · exit 0 · @ 41be0c7");
  assert.deepEqual(view.rows.map((row) => row.canConfirm), [false, false, true]);
  assert.equal(view.summary, "Abnahme blockiert: AC-3 offen.");
  assert.deepEqual(evidenceGate(view), { blocked: true, reasons: ["AC-3 offen"] });
  assert.equal(shortCriterionReason("Prüfkommando weicht vom festgelegten ab"), "Kommando geändert");
});

test("evidenceView: ohne Worktree, abgeschlossen und fremdes Format", () => {
  const early = evidenceView(card({ blocked_by: [{ reason: "no_worktree", text: "noch kein Worktree" }] }), "todo");
  assert.equal(early?.rows[2].canConfirm, false);
  assert.equal(early?.summary, "Abnahme blockiert: noch kein Worktree.");
  const done = evidenceView(card({ closed: true }), "done");
  assert.equal(done?.acceptable, true);
  assert.deepEqual(evidenceGate(done ?? null), { blocked: false, reasons: [] });
  assert.equal(evidenceView({ ...card(), schema: "anders/1" }), null);
  assert.equal(evidenceView(null), null);
});

test("Webview-Nachrichten für Kriterien", () => {
  assert.deepEqual(parseTicketMessage({ type: "addCriterion", text: "Tests", step: "test" }),
    { type: "addCriterion", text: "Tests", step: "test" });
  assert.deepEqual(parseTicketMessage({ type: "addCriterion", text: "Manuell" }),
    { type: "addCriterion", text: "Manuell", step: "" });
  assert.equal(parseTicketMessage({ type: "addCriterion", text: "  " }), null);
  assert.equal(parseTicketMessage({ type: "addCriterion", text: "x", step: "--force" }), null);
  const confirm = parseTicketMessage({ type: "confirmCriterion", criterion: "AC-3", note: "gesehen" });
  assert.deepEqual(confirm, { type: "confirmCriterion", criterion: "AC-3", note: "gesehen" });
  assert.equal(parseTicketMessage({ type: "confirmCriterion", criterion: "--x", note: "n" }), null);
  assert.equal(parseTicketMessage({ type: "confirmCriterion", criterion: "AC-3", note: " " }), null);
  assert.equal(confirm && writeAction(confirm), "confirmCriterion");
});
