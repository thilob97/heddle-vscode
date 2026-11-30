import assert from "node:assert/strict";
import { test } from "node:test";

import {
  attachmentSources,
  parseTicketMessage,
  proofSources,
  resourceRoots,
  resultLine,
  ticketEntries,
  writeAction,
} from "../src/ticketLogic";
import type { Diff, Ticket, TicketEntry } from "../src/types";

const ticket = {
  id: "T-12",
  attachments: [
    {
      name: "shot.png",
      position: 2,
      path: "/repo/data/fabric/attachments/T-12/shot.png",
      cache_path: "/home/.heddle/cache/attachments/T-12/shot.png",
      at: 1,
      mime: "image/png",
    },
    {
      name: "log.txt",
      position: 3,
      path: "",
      cache_path: "/home/.heddle/cache/attachments/T-12/log.txt",
      at: 2,
      mime: "text/plain",
    },
  ],
} as unknown as Ticket;

test("parseTicketMessage akzeptiert bekannte Nachrichten und prüft Felder", () => {
  assert.deepEqual(parseTicketMessage({ type: "ready" }), { type: "ready" });
  assert.deepEqual(parseTicketMessage({ type: "comment", text: "Hallo", noWake: true }), {
    type: "comment",
    text: "Hallo",
    noWake: true,
  });
  assert.deepEqual(parseTicketMessage({ type: "accept" }), { type: "accept", prOnly: false });
  assert.deepEqual(
    parseTicketMessage({ type: "decide", kind: "lesson", proposal: "L1", accept: true }),
    { type: "decide", kind: "lesson", proposal: "L1", accept: true },
  );
  assert.deepEqual(parseTicketMessage({ type: "draft", requestId: 4, body: "", title: "T" }), {
    type: "draft",
    requestId: 4,
    body: "",
    title: "T",
  });
});

test("parseTicketMessage verwirft unbekannte und falsch typisierte Nachrichten", () => {
  assert.equal(parseTicketMessage(null), null);
  assert.equal(parseTicketMessage("state"), null);
  assert.equal(parseTicketMessage({ type: "unbekannt" }), null);
  assert.equal(parseTicketMessage({ type: "comment", text: 3 }), null);
  assert.equal(parseTicketMessage({ type: "decide", kind: "frage", proposal: "D1" }), null);
  assert.equal(parseTicketMessage({ type: "draft", requestId: "1", body: "", title: "" }), null);
  assert.equal(parseTicketMessage({ type: "loadDiffFile" }), null);
});

test("attachmentSources erlaubt absolute und alte relative Verweise", () => {
  const map = attachmentSources(ticket);
  assert.equal(
    map.get("data/fabric/attachments/T-12/shot.png"),
    "/home/.heddle/cache/attachments/T-12/shot.png",
  );
  assert.equal(map.get("/home/.heddle/cache/attachments/T-12/shot.png"), "/home/.heddle/cache/attachments/T-12/shot.png");
  assert.equal(
    map.get("data/fabric/cache/attachments/T-12/2-shot.png"),
    "/home/.heddle/cache/attachments/T-12/shot.png",
  );
  assert.equal(map.get("/etc/passwd"), undefined);
  assert.equal(attachmentSources(null).size, 0);
});

test("proofSources nimmt nur vorhandene Bilder", () => {
  const diff = {
    proofs: [
      { name: "a", path: "/tmp/a.png", kind: "image", image: true, exists: true },
      { name: "b", path: "/tmp/b.png", kind: "image", image: true, exists: false },
      { name: "c", path: "/tmp/c.txt", kind: "text", image: false, exists: true },
    ],
  } as unknown as Diff;
  assert.deepEqual([...proofSources(diff).keys()], ["/tmp/a.png"]);
});

test("resourceRoots dedupliziert Verzeichnisse", () => {
  assert.deepEqual(resourceRoots(["/a/b/x.png", "/a/b/y.png", "/c/z", ""]), ["/a/b", "/c"]);
});

test("resultLine nimmt die letzte nichtleere Zeile und kürzt", () => {
  assert.equal(resultLine("T-12 angelegt\n"), "T-12 angelegt");
  assert.equal(resultLine("", "fehler\n"), "fehler");
  assert.equal(resultLine("x".repeat(200)).length, 160);
});

test("writeAction markiert nur Schreibnachrichten", () => {
  assert.equal(writeAction({ type: "comment", text: "x", noWake: false }), "comment");
  assert.equal(writeAction({ type: "loadDiff" }), null);
  assert.equal(writeAction({ type: "copy", text: "x" }), null);
});

test("ticketEntries ergänzt das geladene Ticket", () => {
  const t = { ...ticket, title: "Titel", status: "doing", comments: [], waiting: [], blocked_by: [] } as unknown as Ticket;
  const entries = [{ id: "T-1" } as TicketEntry];
  const result = ticketEntries(entries, t);
  assert.equal(result.length, 2);
  assert.equal(result[1].id, "T-12");
  assert.equal(result[1].status, "doing");
  assert.equal(ticketEntries(null, t).length, 1);
});
