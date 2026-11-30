import assert from "node:assert/strict";
import test from "node:test";

import {
  fabricChoices,
  filtersDescription,
  inboxText,
  repoChoices,
  teamChoices,
} from "../src/filters";
import { EMPTY_FILTERS } from "../src/model";
import type { Roster } from "../src/types";

const roster: Roster = {
  team: "",
  agents: [],
  blueprints: [],
  fabrics: [{ name: "standard" }, { name: "experiment" }],
  teams: [
    {
      name: "herdr-app",
      fabric: "standard",
      repos: ["/work/herdr-app", "/work/shared"],
      members: [{ blueprint: "zap" }],
      reviewer: "ada",
      agents: [],
    },
    {
      name: "docs",
      fabric: "standard",
      repos: ["/work/docs"],
      members: [],
      reviewer: "",
      agents: [],
    },
    {
      name: "labor",
      fabric: "experiment",
      repos: ["/work/labor", "/work/shared"],
      members: [],
      reviewer: "",
      agents: [],
    },
  ],
};

test("fabricChoices vereinigt fabrics und Teams ohne Doppel", () => {
  assert.deepEqual(fabricChoices(roster), ["experiment", "standard"]);
  assert.deepEqual(fabricChoices(undefined), []);
});

test("teamChoices filtert auf die Fabric", () => {
  assert.deepEqual(teamChoices(roster, ""), ["herdr-app", "docs", "labor"]);
  assert.deepEqual(teamChoices(roster, "standard"), ["herdr-app", "docs"]);
  assert.deepEqual(teamChoices(roster, "gibtsnicht"), []);
});

test("repoChoices filtert auf Fabric und Team und sortiert", () => {
  assert.deepEqual(repoChoices(roster, "", ""), [
    "/work/docs",
    "/work/herdr-app",
    "/work/labor",
    "/work/shared",
  ]);
  assert.deepEqual(repoChoices(roster, "standard", "herdr-app"), [
    "/work/herdr-app",
    "/work/shared",
  ]);
  assert.deepEqual(repoChoices(roster, "standard", ""), [
    "/work/docs",
    "/work/herdr-app",
    "/work/shared",
  ]);
});

test("filtersDescription nennt die aktiven Filter", () => {
  assert.equal(filtersDescription(EMPTY_FILTERS), "Alle Fabrics");
  assert.equal(
    filtersDescription({ ...EMPTY_FILTERS, fabric: "standard", search: " Zwei ", team: "herdr-app" }),
    "standard · herdr-app · Suche: Zwei",
  );
  assert.equal(
    filtersDescription({ ...EMPTY_FILTERS, includeDropped: true }),
    "mit Verworfenen",
  );
});

test("inboxText nimmt höchstens 60 Zeichen", () => {
  assert.equal(inboxText("Hallo"), "Hallo");
  assert.equal(inboxText("x".repeat(80)).length, 60);
  assert.equal(inboxText(null), "");
});
