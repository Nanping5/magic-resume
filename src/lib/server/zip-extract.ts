import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;

export const DEFAULT_MAX_ZIP_MARKDOWN_BYTES = 2 * 1024 * 1024; // 2 MB

export class ZipExtractError extends Error {
  constructor(
    public readonly reason:
      | "invalid_zip"
      | "unsupported_compression"
      | "markdown_not_found"
      | "entry_too_large"
      | "inflate_failed",
    message: string
  ) {
    super(message);
    this.name = "ZipExtractError";
  }
}

interface ZipCentralEntry {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function normalizeEntryName(rawName: string): string | null {
  const normalized = rawName.replace(/\\/g, "/").trim();
  if (!normalized || normalized.endsWith("/")) return null;
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return null;
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".." || seg === "")) return null;
  if (segments[0] === "__MACOSX") return null;
  return normalized;
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let offset = buf.length - 22; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen <= buf.length) {
        return offset;
      }
    }
  }
  return -1;
}

function listZipEntries(buf: Buffer): ZipCentralEntry[] {
  if (buf.length < 22) {
    throw new ZipExtractError("invalid_zip", "ZIP archive is truncated");
  }

  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) {
    throw new ZipExtractError("invalid_zip", "Missing ZIP EOCD signature");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    centralDirOffset === 0xffffffff ||
    centralDirOffset + centralDirSize > buf.length
  ) {
    throw new ZipExtractError(
      "invalid_zip",
      "Invalid or unsupported ZIP central directory bounds"
    );
  }

  const entries: ZipCentralEntry[] = [];
  let cursor = centralDirOffset;
  const end = centralDirOffset + centralDirSize;

  for (let i = 0; i < totalEntries && cursor + 46 <= end; i += 1) {
    if (buf.readUInt32LE(cursor) !== CENTRAL_DIR_SIGNATURE) {
      throw new ZipExtractError("invalid_zip", "Corrupt ZIP central directory entry");
    }

    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > end) {
      throw new ZipExtractError("invalid_zip", "ZIP filename out of bounds");
    }

    const rawName = buf.subarray(nameStart, nameEnd).toString("utf8");
    const safeName = normalizeEntryName(rawName);
    if (safeName) {
      entries.push({
        fileName: safeName,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function readZipEntryBuffer(
  buf: Buffer,
  entry: ZipCentralEntry,
  maxOutputBytes: number
): Buffer {
  if (entry.uncompressedSize > maxOutputBytes) {
    throw new ZipExtractError(
      "entry_too_large",
      `ZIP entry "${entry.fileName}" exceeds ${maxOutputBytes} bytes`
    );
  }

  const offset = entry.localHeaderOffset;
  if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== LOCAL_FILE_SIGNATURE) {
    throw new ZipExtractError("invalid_zip", "Invalid ZIP local file header");
  }

  const localNameLen = buf.readUInt16LE(offset + 26);
  const localExtraLen = buf.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataEnd > buf.length) {
    throw new ZipExtractError("invalid_zip", "ZIP entry payload out of bounds");
  }

  const payload = buf.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    if (payload.length > maxOutputBytes) {
      throw new ZipExtractError(
        "entry_too_large",
        `Stored ZIP entry "${entry.fileName}" exceeds ${maxOutputBytes} bytes`
      );
    }
    return Buffer.from(payload);
  }

  if (entry.compressionMethod === 8) {
    try {
      const inflated = inflateRawSync(payload, { maxOutputLength: maxOutputBytes });
      if (inflated.length > maxOutputBytes) {
        throw new ZipExtractError(
          "entry_too_large",
          `Inflated ZIP entry "${entry.fileName}" exceeds ${maxOutputBytes} bytes`
        );
      }
      return inflated;
    } catch (error) {
      if (error instanceof ZipExtractError) throw error;
      const errCode = (error as NodeJS.ErrnoException)?.code;
      if (errCode === "ERR_BUFFER_TOO_LARGE") {
        throw new ZipExtractError(
          "entry_too_large",
          `Inflated ZIP entry "${entry.fileName}" exceeds ${maxOutputBytes} bytes`
        );
      }
      throw new ZipExtractError("inflate_failed", "Failed to decompress ZIP entry");
    }
  }

  throw new ZipExtractError(
    "unsupported_compression",
    `Unsupported ZIP compression method ${entry.compressionMethod}`
  );
}

const PAGE_NUMBER_TEXT_RE =
  /^(?:(?:page|p\.?)\s*)?\d+(?:\s*(?:of|[/／\-|])\s*\d+)?$|^-\s*\d+\s*-$|^第\s*\d+\s*页(?:\s*[/／|]?\s*共\s*\d+\s*页?|\s*[/／|]\s*\d+)?$/i;
const MAX_LAYOUT_JSON_BYTES = 8 * 1024 * 1024;
const MAX_RECOVERED_DISCARDED_CHARS = 8_000;

function normalizeExtractedLine(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractBlockLines(block: unknown): string[] {
  const rec = asRecord(block);
  if (!rec || !Array.isArray(rec.lines)) return [];

  const lines: string[] = [];
  for (const rawLine of rec.lines) {
    const lineRec = asRecord(rawLine);
    if (!lineRec || !Array.isArray(lineRec.spans)) continue;
    const parts: string[] = [];
    for (const rawSpan of lineRec.spans) {
      const spanRec = asRecord(rawSpan);
      if (!spanRec) continue;
      const text =
        typeof spanRec.content === "string"
          ? spanRec.content
          : typeof spanRec.text === "string"
            ? spanRec.text
            : "";
      const cleaned = normalizeExtractedLine(text);
      if (cleaned) parts.push(cleaned);
    }
    const joined = normalizeExtractedLine(parts.join(" "));
    if (joined) lines.push(joined);
  }
  return lines;
}

function findCompanionLayoutEntry(
  entries: ZipCentralEntry[],
  mdEntryName: string
): ZipCentralEntry | undefined {
  const slashIdx = mdEntryName.lastIndexOf("/");
  const prefix = slashIdx >= 0 ? mdEntryName.slice(0, slashIdx + 1).toLowerCase() : "";
  const layoutEntries = entries.filter(
    (entry) => entry.fileName.split("/").pop()?.toLowerCase() === "layout.json"
  );
  if (layoutEntries.length === 0) return undefined;
  return (
    layoutEntries.find((entry) => entry.fileName.toLowerCase().startsWith(prefix)) ??
    layoutEntries[0]
  );
}

/**
 * MinerU's document parser frequently classifies a resume's top banner
 * (candidate name, job title, phone, email, links) as a page `header` inside
 * `layout.json -> pdf_info[].discarded_blocks` and omits it from `full.md`.
 * Recover non-page-number header/footer lines so contact info is preserved.
 */
function recoverDiscardedBlocks(
  zipBuffer: Buffer,
  entries: ZipCentralEntry[],
  mdEntryName: string,
  markdown: string,
  maxOutputBytes: number
): { headerLines: string[]; footerLines: string[] } {
  const layoutEntry = findCompanionLayoutEntry(entries, mdEntryName);
  if (!layoutEntry) return { headerLines: [], footerLines: [] };

  const maxLayoutBytes = Math.min(Math.max(maxOutputBytes * 4, 2 * 1024 * 1024), MAX_LAYOUT_JSON_BYTES);
  if (layoutEntry.uncompressedSize > maxLayoutBytes) {
    return { headerLines: [], footerLines: [] };
  }

  let parsed: unknown;
  try {
    const raw = readZipEntryBuffer(zipBuffer, layoutEntry, maxLayoutBytes);
    parsed = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    return { headerLines: [], footerLines: [] };
  }

  const root = asRecord(parsed);
  if (!root || !Array.isArray(root.pdf_info)) {
    return { headerLines: [], footerLines: [] };
  }

  const pages = [...root.pdf_info]
    .map((p, index) => ({ page: asRecord(p), index }))
    .filter((item): item is { page: Record<string, unknown>; index: number } => item.page !== null)
    .sort((a, b) => {
      const idxA = typeof a.page.page_idx === "number" ? a.page.page_idx : a.index;
      const idxB = typeof b.page.page_idx === "number" ? b.page.page_idx : b.index;
      return idxA - idxB;
    });

  const normalizedMarkdown = normalizeExtractedLine(markdown);
  const seen = new Set<string>();
  const headerLines: string[] = [];
  const footerLines: string[] = [];
  let recoveredChars = 0;

  for (const { page } of pages) {
    if (!Array.isArray(page.discarded_blocks)) continue;
    for (const rawBlock of page.discarded_blocks) {
      const block = asRecord(rawBlock);
      if (!block) continue;
      const blockType = typeof block.type === "string" ? block.type.toLowerCase() : "";
      if (blockType !== "header" && blockType !== "footer") continue;

      for (const line of extractBlockLines(block)) {
        if (PAGE_NUMBER_TEXT_RE.test(line)) continue;
        if (seen.has(line) || normalizedMarkdown.includes(line)) continue;
        if (recoveredChars + line.length > MAX_RECOVERED_DISCARDED_CHARS) break;
        seen.add(line);
        recoveredChars += line.length;
        if (blockType === "header") headerLines.push(line);
        else footerLines.push(line);
      }
    }
  }

  return { headerLines, footerLines };
}

/**
 * Safely extracts the primary Markdown document (`full.md`, or the largest `.md`
 * file as fallback) from a MinerU result ZIP archive purely in memory.
 */
export function extractMarkdownFromZip(
  zipBuffer: Buffer,
  options?: { maxOutputBytes?: number }
): { fileName: string; markdown: string } {
  const maxOutputBytes = options?.maxOutputBytes ?? DEFAULT_MAX_ZIP_MARKDOWN_BYTES;
  const entries = listZipEntries(zipBuffer);

  const mdEntries = entries.filter((entry) =>
    entry.fileName.toLowerCase().endsWith(".md")
  );
  if (mdEntries.length === 0) {
    throw new ZipExtractError("markdown_not_found", "No Markdown file found in ZIP");
  }

  // Prefer MinerU's canonical `full.md` (either root or nested), else largest `.md`.
  const exactFullMd = mdEntries.find((entry) => {
    const base = entry.fileName.split("/").pop()?.toLowerCase();
    return base === "full.md";
  });

  const target =
    exactFullMd ??
    [...mdEntries].sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0];

  const rawBytes = readZipEntryBuffer(zipBuffer, target, maxOutputBytes);
  const bodyMarkdown = rawBytes.toString("utf8").replace(/^\uFEFF/, "");
  const { headerLines, footerLines } = recoverDiscardedBlocks(
    zipBuffer,
    entries,
    target.fileName,
    bodyMarkdown,
    maxOutputBytes
  );

  const sections: string[] = [];
  if (headerLines.length > 0) sections.push(headerLines.join("\n"));
  if (bodyMarkdown.trim()) sections.push(bodyMarkdown.trim());
  if (footerLines.length > 0) sections.push(footerLines.join("\n"));
  const markdown = sections.length > 0 ? sections.join("\n\n") : bodyMarkdown;

  return {
    fileName: target.fileName,
    markdown,
  };
}
