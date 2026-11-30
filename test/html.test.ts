import assert from "node:assert/strict";
import { test } from "node:test";

import { escapeHtml, renderMarkdown } from "../src/html";

const opts = {
  attachmentPaths: new Set(["/data/attachments/T-1/1/bild.png"]),
  toWebviewUri: (path: string) => `vscode-webview://x${path}`,
};

test("Skripte bleiben Text", () => {
  const html = renderMarkdown("<script>alert(1)</script>", opts);
  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
});

test("Lokale Bilder nur als Anhang", () => {
  const foreign = renderMarkdown("![x](/etc/passwd)", opts);
  assert.equal(foreign.includes("<img"), false);
  assert.equal(foreign.includes("/etc/passwd"), false);
  assert.equal(foreign.includes("x"), true);

  const allowed = renderMarkdown("![x](/data/attachments/T-1/1/bild.png)", opts);
  assert.equal(
    allowed.includes('src="vscode-webview://x/data/attachments/T-1/1/bild.png"'),
    true,
  );
});

test("Links nur mit sicherem Schema", () => {
  const unsafe = renderMarkdown("[x](javascript:alert(1))", opts);
  assert.equal(unsafe.includes("href"), false);
  assert.equal(unsafe.includes("javascript:"), true);

  const safe = renderMarkdown("[x](https://example.com/a)", opts);
  assert.equal(safe.includes('href="https://example.com/a"'), true);
  assert.equal(safe.includes('target="_blank"'), true);
  assert.equal(safe.includes('rel="noreferrer"'), true);

  const mail = renderMarkdown("[x](mailto:a@example.com)", opts);
  assert.equal(mail.includes('href="mailto:a@example.com"'), true);

  const file = renderMarkdown("[x](file:///etc/passwd)", opts);
  assert.equal(file.includes("href"), false);
});

test("escapeHtml", () => {
  assert.equal(escapeHtml(`<a href="x">Tom & Jerry's</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;");
});
