import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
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

function renderCaptchaSvg(code: string): string {
  const width = 132;
  const height = 44;

  const palette = ["#171717", "#1d4ed8", "#0f766e", "#7c2d12", "#4338ca", "#334155"];

  const noiseLines: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const x1 = randomInt(0, 28);
    const y1 = randomInt(4, height - 4);
    const cx = randomInt(32, width - 32);
    const cy = randomInt(2, height - 2);
    const x2 = randomInt(width - 28, width);
    const y2 = randomInt(4, height - 4);
    const stroke = palette[randomInt(0, palette.length)];
    noiseLines.push(
      `<path d="M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-opacity="0.22" stroke-width="1.35" stroke-linecap="round" />`
    );
  }

  const noiseDots: string[] = [];
  for (let i = 0; i < 18; i += 1) {
    const cx = randomInt(4, width - 4);
    const cy = randomInt(4, height - 4);
    const r = (randomInt(8, 18) / 10).toFixed(1);
    const fill = palette[randomInt(0, palette.length)];
    noiseDots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" fill-opacity="0.22" />`);
  }

  const chars = code.split("").map((char, index) => {
    const x = 18 + index * 27 + randomInt(-2, 3);
    const y = 30 + randomInt(-4, 4);
    const rotate = randomInt(-18, 19);
    const fontSize = randomInt(23, 28);
    const fill = palette[randomInt(0, palette.length)];
    return `<text x="${x}" y="${y}" fill="${fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="${fontSize}" font-weight="700" transform="rotate(${rotate} ${x} ${y})">${char}</text>`;
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
    `<rect width="${width}" height="${height}" rx="8" fill="#f5f5f5" />`,
    ...noiseDots,
    ...noiseLines,
    ...chars,
    `</svg>`,
  ].join("");
}

export interface CaptchaChallenge {
  captchaId: string;
  image: string;
  expiresAt: number;
  /** Exposed only for server-side unit testing, never serialized in HTTP responses. */
  _codeForTest?: string;
}

export function createCaptchaChallenge(options?: {
  nowMs?: number;
  includeCodeForTest?: boolean;
}): CaptchaChallenge {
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

  const svg = renderCaptchaSvg(code);
  const image = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;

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

  const row = db
    .prepare("SELECT id, answer_hash, expires_at FROM captcha_challenges WHERE id = ?")
    .get(id) as { id: string; answer_hash: string; expires_at: number } | undefined;

  if (!row) {
    return false;
  }

  // Always delete immediately so every challenge is strictly single-use
  db.prepare("DELETE FROM captcha_challenges WHERE id = ?").run(id);

  if (Number(row.expires_at) <= now) {
    return false;
  }

  const expected = Buffer.from(row.answer_hash, "hex");
  const actual = Buffer.from(hashCaptchaAnswer(id, code), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
