import { createMarkdownExit } from "markdown-exit";
import { sanitizeRichTextHtml } from "./html-sanitizer";

// Disable raw HTML pass-through in AI markdown output to prevent stored XSS
// and server-side PDF rendering script injection.
const polishedMarkdownRenderer = createMarkdownExit({
  html: false,
  breaks: true,
  linkify: false,
});

export function renderPolishedMarkdownToSafeHtml(markdown: string): string {
  if (!markdown) return "";
  return sanitizeRichTextHtml(polishedMarkdownRenderer.render(markdown));
}
