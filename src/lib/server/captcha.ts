import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import sharp from "sharp";
import { getDb } from "./db";

// Unambiguous alphanumeric characters (no 0/O, 1/I/L)
const CAPTCHA_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CAPTCHA_LENGTH = 4;
const CAPTCHA_TTL_MS = 5 * 60 * 1000; // 5 minutes

function hashCaptchaAnswer(captchaId: string, answer: string): string {
  return createHash("sha256")
    .update(`${captchaId}:${answer.trim().toUpperCase()}`)
    .digest("hex");
}

function generateCode(): string {
  let code = "";
  for (let i = 0; i < CAPTCHA_LENGTH; i += 1) {
    code += CAPTCHA_ALPHABET[randomInt(0, CAPTCHA_ALPHABET.length)];
  }
  return code;
}

/**
 * Renders an internal SVG that is ALWAYS rasterized via sharp into a PNG image
 * before leaving the server, so plaintext characters never appear in client payloads.
 */
function buildInternalCaptchaSvg(code: string): string {
  const width = 140;
  const height = 46;
  const palette = ["#171717", "#1d4ed8", "#0f766e", "#7c2d12", "#4338ca", "#334155"];

  const noiseLines: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const x1 = randomInt(0, 26);
    const y1 = randomInt(3, height - 3);
    const cx1 = randomInt(28, 70);
    const cy1 = randomInt(2, height - 2);
    const cx2 = randomInt(70, width - 28);
    const cy2 = randomInt(2, height - 2);
    const x2 = randomInt(width - 26, width);
    const y2 = randomInt(3, height - 3);
    const stroke = palette[randomInt(0, palette.length)];
    noiseLines.push(
      `<path d="M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-opacity="0.28" stroke-width="1.4" stroke-linecap="round" />`
    );
  }

  const noiseDots: string[] = [];
  for (let i = 0; i < 36; i += 1) {
    const cx = randomInt(3, width - 3);
    const cy = randomInt(3, height - 3);
    const r = (randomInt(7, 17) / 10).toFixed(1);
    const fill = palette[randomInt(0, palette.length)];
    noiseDots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" fill-opacity="0.28" />`);
  }

  const chars = code.split("").map((char, index) => {
    const x = 18 + index * 29 + randomInt(-3, 4);
    const y = 32 + randomInt(-4, 5);
    const rotate = randomInt(-22, 23);
    const skewX = randomInt(-12, 13);
    const fontSize = randomInt(24, 29);
    const fill = palette[randomInt(0, palette.length)];
    return `<text x="${x}" y="${y}" fill="${fill}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700" transform="rotate(${rotate} ${x} ${y}) skewX(${skewX})">${char}</text>`;
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" rx="8" fill="#f5f5f5" />`,
    ...noiseDots,
    ...chars,
    ...noiseLines,
    `</svg>`,
  ].join("");
}

async function rasterizeCaptchaPng(code: string): Promise<string> {
  const svg = buildInternalCaptchaSvg(code);
  const pngBuffer = await sharp(Buffer.from(svg, "utf8"))
    .png({ compressionLevel: 9 })
    .toBuffer();
  return `data:image/png;base64,${pngBuffer.toString("base64")}`;
}

export interface CaptchaChallenge {
  captchaId: string;
  image: string;
  expiresAt: number;
  /** Exposed only for server-side unit testing, never serialized in HTTP responses. */
  _codeForTest?: string;
}

export async function createCaptchaChallenge(options?: {
  nowMs?: number;
  includeCodeForTest?: boolean;
}): Promise<CaptchaChallenge> {
  const db = getDb();
  const now = options?.nowMs ?? Date.now();

  // Opportunistically clean up expired challenges
  db.prepare("DELETE FROM captcha_challenges WHERE expires_at <= ?").run(now);

  const captchaId = randomBytes(16).toString("hex");
  const code = generateCode();
  const expiresAt = now + CAPTCHA_TTL_MS;
  const answerHash = hashCaptchaAnswer(captchaId, code);

  db.prepare(
    "INSERT INTO captcha_challenges (id, answer_hash, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(captchaId, answerHash, expiresAt, now);

  const image = await rasterizeCaptchaPng(code);

  return options?.includeCodeForTest
    ? { captchaId, image, expiresAt, _codeForTest: code }
    : { captchaId, image, expiresAt };
}

/**
 * Verifies and atomically consumes a captcha challenge (single-use).
 * Returns true only if the challenge exists, has not expired, and matches case-insensitively.
 */
export function verifyAndConsumeCaptcha(
  captchaId: string,
  captchaCode: string,
  options?: { nowMs?: number }
): boolean {
  const id = typeof captchaId === "string" ? captchaId.trim() : "";
  const code = typeof captchaCode === "string" ? captchaCode.trim() : "";
  if (!id || !code || code.length !== CAPTCHA_LENGTH) {
    return false;
  }

  const db = getDb();
  const now = options?.nowMs ?? Date.now();

  // Atomically consume the challenge in one SQLite statement so concurrent
  // processes sharing the same DB cannot replay the same captchaId.
  const row = db
    .prepare(
      "DELETE FROM captcha_challenges WHERE id = ? RETURNING answer_hash, expires_at"
    )
    .get(id) as { answer_hash: string; expires_at: number } | undefined;

  if (!row) {
    return false;
  }

  if (row.expires_at <= now) {
    return false;
  }

  const expected = Buffer.from(row.answer_hash, "hex");
  const actual = Buffer.from(hashCaptchaAnswer(id, code), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
