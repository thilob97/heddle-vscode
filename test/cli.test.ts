import assert from "node:assert/strict";
import { test } from "node:test";

import { Heddle, HeddleError, type Logger } from "../src/cli";

function logger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    appendLine(line: string) {
      lines.push(line);
    },
  };
}

const node = process.execPath;

test("json liest die Ausgabe", async () => {
  const log = logger();
  const cli = new Heddle(node, log);
  const value = await cli.json<{ a: number }>([
    "-e",
    "process.stdout.write(JSON.stringify({a:1}))",
  ]);
  assert.deepEqual(value, { a: 1 });
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /^\$ heddle -e process\.stdout/);
});

test("Exit-Codes und stderr", async () => {
  const cli = new Heddle(node, logger());
  await assert.rejects(
    cli.run(["-e", "process.stderr.write('kaputt');process.exit(3)"]),
    (error: unknown) => {
      assert.ok(error instanceof HeddleError);
      assert.equal(error.code, 3);
      assert.equal(error.message, "kaputt");
      assert.equal(error.stderr, "kaputt");
      return true;
    },
  );

  const allowed = await cli.run(["-e", "process.exit(3)"], { allowExitCodes: [0, 3] });
  assert.equal(allowed.code, 3);
});

test("leerer Fehlertext nennt den Code", async () => {
  const cli = new Heddle(node, logger());
  await assert.rejects(cli.run(["-e", "process.exit(2)"]), (error: unknown) => {
    assert.ok(error instanceof HeddleError);
    assert.equal(error.message, "heddle endete mit Code 2");
    return true;
  });
});

test("Zeitlimit beendet den Prozess", async () => {
  const cli = new Heddle(node, logger());
  await assert.rejects(
    cli.run(["-e", "setTimeout(()=>{},10000)"], { timeoutMs: 150 }),
    (error: unknown) => {
      assert.ok(error instanceof HeddleError);
      assert.match(error.message, /Zeitlimit nach 0 s$/);
      return true;
    },
  );
});

test("kein JSON", async () => {
  const cli = new Heddle(node, logger());
  await assert.rejects(cli.json(["-e", "process.stdout.write('nicht json')"]), (error: unknown) => {
    assert.ok(error instanceof HeddleError);
    assert.match(error.message, /^heddle lieferte kein JSON: nicht json$/);
    return true;
  });
});

test("fehlendes Binary", async () => {
  const cli = new Heddle("/gibt/es/nicht/heddle", logger());
  await assert.rejects(cli.run(["version"]), (error: unknown) => {
    assert.ok(error instanceof HeddleError);
    assert.equal(error.code, -1);
    assert.match(error.message, /^heddle version: /);
    return true;
  });
});

test("Log kürzt Freitexte nach --", async () => {
  const log = logger();
  const cli = new Heddle(node, log);
  const long = "x".repeat(200);
  await cli.run(["-e", "0", "--", long]);
  const line = log.lines[0];
  assert.ok(line.includes("-- "));
  assert.ok(line.endsWith("…"));
  assert.ok(line.length < long.length);
});

test("Abbruch beendet den Prozess", async () => {
  const cli = new Heddle(node, logger());
  const controller = new AbortController();
  const running = cli.run(["-e", "setTimeout(()=>{},10000)"], {
    signal: controller.signal,
    timeoutMs: 30_000,
  });
  controller.abort();
  await assert.rejects(running, (error: unknown) => {
    assert.ok(error instanceof HeddleError);
    assert.match(error.message, /abgebrochen$/);
    return true;
  });
});
