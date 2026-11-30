import assert from "node:assert/strict";
import { test } from "node:test";

import { formatCost, normalizeFilters, normalizeRoster, roleClass } from "../src/boardData";
import type { Roster } from "../src/types";

const roster: Roster = {
  team: "",
  agents: [
    { name: "zap", role: "coder", color: "c3", teams: [], argv: [], prompt: "", program: "", model: "", flags: [], open_tickets: 0, sessions: [] },
  ],
  blueprints: [{ name: "ada", color: "c5" }],
  teams: [{ name: "standard", fabric: "herdr-app", repos: ["/r/a"], members: [], reviewer: "", agents: [] }],
  fabrics: [{ name: "herdr-app" }],
};

test("normalizeFilters füllt fehlende Werte", () => {
  assert.deepEqual(normalizeFilters(undefined), {
    fabric: "",
    team: "",
    repo: "",
    search: "",
    includeDropped: false,
  });
  assert.deepEqual(
    normalizeFilters({ fabric: "f", team: 1, repo: "/r", search: "x", includeDropped: true }),
    { fabric: "f", team: "", repo: "/r", search: "x", includeDropped: true },
  );
});

test("normalizeRoster behält brauchbare Listen", () => {
  const empty = normalizeRoster(null);
  assert.deepEqual(empty, { team: "", agents: [], blueprints: [], teams: [], fabrics: [] });
  assert.equal(normalizeRoster(roster).agents.length, 1);
  assert.equal(normalizeRoster({ ...roster, teams: "nein" } as unknown).teams.length, 0);
});

test("roleClass nimmt Agenten- und Blueprintfarbe", () => {
  assert.equal(roleClass(roster, "zap"), "c3");
  assert.equal(roleClass(roster, "ada"), "c5");
});

test("roleClass ist für Unbekannte stabil", () => {
  const first = roleClass(roster, "unbekannt");
  assert.match(first, /^c[1-6]$/);
  assert.equal(roleClass(roster, "unbekannt"), first);
  assert.equal(roleClass(roster, ""), roleClass(roster, ""));
});

test("formatCost folgt dem Lesemodell", () => {
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.004), "$0.0040");
  assert.equal(formatCost(0.5), "$0.50");
  assert.equal(formatCost(12.345), "$12.35");
  assert.equal(formatCost(null), "—");
  assert.equal(formatCost(Number.NaN), "—");
});
