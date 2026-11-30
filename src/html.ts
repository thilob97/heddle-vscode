// Markdown fürs Ticket-Panel, ohne `vscode`: nur freigegebene Links und nur
// Anhänge aus dem Ticket werden zu Ressourcen.

import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

const SAFE_LINK = /^(https?:|mailto:)/i;

export function escapeHtml(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface RenderOptions {
  /** Absolute Pfade der Ticket-Anhänge. */
  attachmentPaths: Set<string>;
  toWebviewUri(path: string): string;
}

/** Rendert Markdown; Bilder nur für exakt erlaubte Anhänge, Links nur für
 *  http/https/mailto. Alles andere wird Text ohne `href`/`src`. */
export function renderMarkdown(text: string, opts: RenderOptions): string {
  const attachmentPaths = opts.attachmentPaths;
  const toWebviewUri = opts.toWebviewUri;

  md.renderer.rules.image = (tokens, idx, options, _env, self) => {
    const token = tokens[idx];
    const src = token.attrGet("src") ?? "";
    if (!attachmentPaths.has(src)) return escapeHtml(token.content);
    token.attrSet("src", toWebviewUri(src));
    token.attrSet("alt", token.content);
    return self.renderToken(tokens, idx, options);
  };

  md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
    const token = tokens[idx];
    const href = token.attrGet("href") ?? "";
    if (!SAFE_LINK.test(href)) {
      token.attrs = (token.attrs ?? []).filter(([name]) => name !== "href");
      return self.renderToken(tokens, idx, options);
    }
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noreferrer");
    return self.renderToken(tokens, idx, options);
  };

  return md.render(String(text ?? ""));
}
