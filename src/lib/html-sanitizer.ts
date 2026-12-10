/**
 * Strict, deterministic, allowlist-based HTML sanitizer for Tiptap rich text.
 * Runs identically in browser and Node SSR/tests without external DOM dependencies.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "hr",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "code",
  "span",
  "mark",
  "sub",
  "sup",
  "a",
]);

const VOID_TAGS = new Set(["br", "hr"]);

const SKIP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "noscript",
  "textarea",
  "title",
  "xmp",
]);

const SAFE_COLOR_REGEX =
  /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[\d.%\s,/]+\)|[a-z]{3,20})$/i;
const SAFE_FONT_SIZE_REGEX = /^\d{1,3}(?:\.\d{1,2})?(?:px|pt|em|rem|%)$/i;
const SAFE_TEXT_ALIGN_REGEX = /^(?:left|right|center|justify|start|end)$/i;
const SAFE_FONT_WEIGHT_REGEX = /^(?:normal|bold|bolder|lighter|[1-9]00)$/i;
const SAFE_FONT_STYLE_REGEX = /^(?:normal|italic|oblique)$/i;
const SAFE_TEXT_DECORATION_REGEX = /^(?:none|underline|line-through)$/i;
const SAFE_LINK_PROTOCOL_REGEX = /^(?:https?:|mailto:|tel:)/i;
const SAFE_REL_TOKENS = new Set(["noopener", "noreferrer", "nofollow"]);
const SAFE_CLASS_TOKEN_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  colon: ":",
  tab: "\t",
  newline: "\n",
};

function decodeEntitiesForValidation(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeTextNode(text: string): string {
  // Preserve valid HTML character entities while escaping raw <, >, and stray &.
  return text
    .replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeSafeHref(rawHref: string): string | null {
  const decoded = decodeEntitiesForValidation(rawHref);
  // Strip ASCII control characters & whitespace that browsers ignore in URL schemes
  // (e.g. "java\tscript:alert(1)" or "&#106;avascript:alert(1)").
  const normalizedForScheme = decoded.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!SAFE_LINK_PROTOCOL_REGEX.test(normalizedForScheme)) {
    return null;
  }
  const trimmed = decoded.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function sanitizeInlineStyle(rawStyle: string): string | null {
  const decoded = decodeEntitiesForValidation(rawStyle);
  if (/url\s*\(|expression\s*\(|var\s*\(|@import|javascript:|vbscript:|data:|\\|\/\*/i.test(decoded)) {
    // Process declarations individually after stripping obviously dangerous constructs
  }
  const safeDeclarations: string[] = [];
  for (const decl of decoded.split(";")) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!val) continue;
    if (/url\s*\(|expression\s*\(|var\s*\(|@|javascript:|vbscript:|data:|\\|\/\*|[<>'"]/i.test(val)) {
      continue;
    }
    let valid = false;
    switch (prop) {
      case "color":
      case "background-color":
        valid = SAFE_COLOR_REGEX.test(val);
        break;
      case "font-size":
        valid = SAFE_FONT_SIZE_REGEX.test(val);
        break;
      case "text-align":
        valid = SAFE_TEXT_ALIGN_REGEX.test(val);
        break;
      case "font-weight":
        valid = SAFE_FONT_WEIGHT_REGEX.test(val);
        break;
      case "font-style":
        valid = SAFE_FONT_STYLE_REGEX.test(val);
        break;
      case "text-decoration":
        valid = SAFE_TEXT_DECORATION_REGEX.test(val);
        break;
      default:
        valid = false;
    }
    if (valid) {
      safeDeclarations.push(`${prop}: ${val}`);
    }
  }
  return safeDeclarations.length > 0 ? safeDeclarations.join("; ") : null;
}

function parseTagAttributes(attrSlice: string): Array<[string, string]> {
  const attrs: Array<[string, string]> = [];
  let i = 0;
  const len = attrSlice.length;

  while (i < len) {
    while (i < len && /[\s/]/.test(attrSlice[i])) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSlice[i])) i += 1;
    const name = attrSlice.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(attrSlice[i])) i += 1;
    let value = "";
    if (i < len && attrSlice[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(attrSlice[i])) i += 1;
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const quote = attrSlice[i];
        i += 1;
        const valStart = i;
        while (i < len && attrSlice[i] !== quote) i += 1;
        value = attrSlice.slice(valStart, i);
        if (i < len && attrSlice[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrSlice[i])) i += 1;
        value = attrSlice.slice(valStart, i);
      }
    }
    attrs.push([name, value]);
  }
  return attrs;
}

function findTagEnd(html: string, startIndex: number): number {
  let quote: string | null = null;
  for (let i = startIndex; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    } else if (ch === "<") {
      // Malformed nested `<` before `>` (e.g. `<scr<script>ipt>`)
      return -1;
    }
  }
  return -1;
}

function sanitizeAttributesForTag(
  tag: string,
  rawAttrs: Array<[string, string]>
): string {
  const out = new Map<string, string>();
  let hasTargetBlank = false;

  for (const [name, rawValue] of rawAttrs) {
    if (name.startsWith("on")) continue;

    if (name === "class") {
      const tokens = decodeEntitiesForValidation(rawValue)
        .split(/\s+/)
        .filter((tok) => SAFE_CLASS_TOKEN_REGEX.test(tok));
      if (tokens.length > 0) {
        out.set("class", tokens.join(" "));
      }
      continue;
    }

    if (name === "style") {
      const safeStyle = sanitizeInlineStyle(rawValue);
      if (safeStyle) out.set("style", safeStyle);
      continue;
    }

    if (tag === "a") {
      if (name === "href") {
        const safeHref = sanitizeSafeHref(rawValue);
        if (safeHref) out.set("href", safeHref);
      } else if (name === "target") {
        const trimmed = rawValue.trim().toLowerCase();
        if (trimmed === "_blank" || trimmed === "_self") {
          out.set("target", trimmed);
          if (trimmed === "_blank") hasTargetBlank = true;
        }
      } else if (name === "rel") {
        const tokens = rawValue
          .trim()
          .toLowerCase()
          .split(/\s+/)
          .filter((tok) => SAFE_REL_TOKENS.has(tok));
        if (tokens.length > 0) {
          out.set("rel", Array.from(new Set(tokens)).join(" "));
        }
      }
      continue;
    }

    if (tag === "ol" && name === "start") {
      const trimmed = rawValue.trim();
      if (/^\d{1,5}$/.test(trimmed)) {
        out.set("start", trimmed);
      }
      continue;
    }

    if (tag === "mark" && name === "data-color") {
      const trimmed = decodeEntitiesForValidation(rawValue).trim();
      if (SAFE_COLOR_REGEX.test(trimmed)) {
        out.set("data-color", trimmed);
      }
      continue;
    }
  }

  if (tag === "a" && hasTargetBlank) {
    const existing = new Set((out.get("rel") ?? "").split(/\s+/).filter(Boolean));
    existing.add("noopener");
    existing.add("noreferrer");
    out.set("rel", Array.from(existing).join(" "));
  }

  if (out.size === 0) return "";
  return Array.from(out.entries())
    .map(([k, v]) => ` ${k}="${escapeAttrValue(v)}"`)
    .join("");
}

/**
 * Sanitizes untrusted HTML to a strict Tiptap-compatible allowlist.
 * Strips `<script>`, `<iframe>`, `<svg>`, `<img>`, event handlers, `javascript:` URLs,
 * unsafe CSS expressions/URLs, comments, and malformed tag breakouts.
 */
export function sanitizeRichTextHtml(input: string): string {
  if (!input) return "";

  let output = "";
  let i = 0;
  const len = input.length;
  const openStack: string[] = [];

  while (i < len) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      output += sanitizeTextNode(input.slice(i));
      break;
    }

    if (lt > i) {
      output += sanitizeTextNode(input.slice(i, lt));
    }

    // HTML comment <!-- ... -->
    if (input.startsWith("<!--", lt)) {
      const commentEnd = input.indexOf("-->", lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    // DOCTYPE / declaration / processing instruction
    if (input[lt + 1] === "!" || input[lt + 1] === "?") {
      const declEnd = input.indexOf(">", lt + 2);
      i = declEnd === -1 ? len : declEnd + 1;
      continue;
    }

    const gt = findTagEnd(input, lt + 1);
    if (gt === -1) {
      // Malformed tag or stray `<` (e.g. "x < y" or "<scr<script>ipt>")
      output += "&lt;";
      i = lt + 1;
      continue;
    }

    const rawInner = input.slice(lt + 1, gt).trim();
    if (!rawInner) {
      output += "&lt;&gt;";
      i = gt + 1;
      continue;
    }

    const isClosing = rawInner.startsWith("/");
    const tagBody = isClosing ? rawInner.slice(1).trim() : rawInner;
    const tagMatch = /^([a-z][a-z0-9-]*)(?:[\s/]|$)/i.exec(tagBody);
    if (!tagMatch) {
      output += "&lt;";
      i = lt + 1;
      continue;
    }

    const tagName = tagMatch[1].toLowerCase();

    if (!isClosing && SKIP_CONTENT_TAGS.has(tagName)) {
      const selfClosing = rawInner.endsWith("/");
      if (selfClosing) {
        i = gt + 1;
        continue;
      }
      // Skip everything until the matching closing tag </tagName>
      const closePattern = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = input.slice(gt + 1);
      const closeMatch = closePattern.exec(rest);
      i = closeMatch ? gt + 1 + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      i = gt + 1;
      continue;
    }

    if (isClosing) {
      if (VOID_TAGS.has(tagName)) {
        i = gt + 1;
        continue;
      }
      const stackIdx = openStack.lastIndexOf(tagName);
      if (stackIdx !== -1) {
        while (openStack.length > stackIdx) {
          const popped = openStack.pop()!;
          output += `</${popped}>`;
        }
      }
      i = gt + 1;
      continue;
    }

    const attrPart = tagBody.slice(tagName.length).replace(/\/$/, "");
    const safeAttrs = sanitizeAttributesForTag(tagName, parseTagAttributes(attrPart));

    if (VOID_TAGS.has(tagName)) {
      output += `<${tagName}${safeAttrs} />`;
    } else {
      output += `<${tagName}${safeAttrs}>`;
      openStack.push(tagName);
    }

    i = gt + 1;
  }

  while (openStack.length > 0) {
    output += `</${openStack.pop()!}>`;
  }

  return output;
}
