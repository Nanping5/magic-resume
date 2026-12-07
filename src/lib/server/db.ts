import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DEFAULT_DB_FILENAME = "nam-resume.db";

let cachedDb: DatabaseSync | null = null;
let cachedDbPath: string | null = null;

export function resolveDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (configured) {
    return configured === ":memory:" ? ":memory:" : resolve(configured);
  }
  const dataDir = process.env.DATA_DIR?.trim()
    ? resolve(process.env.DATA_DIR.trim())
    : resolve(process.cwd(), "data");
  return resolve(dataDir, DEFAULT_DB_FILENAME);
}

function initializeSchema(db: DatabaseSync, isMemory: boolean) {
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      username_normalized TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS resumes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      template_id TEXT,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_resumes_user_updated
      ON resumes(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS captcha_challenges (
      id TEXT PRIMARY KEY,
      answer_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_captcha_expires
      ON captcha_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS rate_limits (
      bucket_key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rate_limits_reset
      ON rate_limits(reset_at);
  `);
}

export function getDb(): DatabaseSync {
  const targetPath = resolveDatabasePath();
  if (cachedDb && cachedDbPath === targetPath) {
    return cachedDb;
  }

  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors when reinitializing
    }
    cachedDb = null;
    cachedDbPath = null;
  }

  const isMemory = targetPath === ":memory:";
  if (!isMemory) {
    mkdirSync(dirname(targetPath), { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  initializeSchema(db, isMemory);
  cachedDb = db;
  cachedDbPath = targetPath;
  return db;
}

/** Reset the cached database handle (primarily for isolated tests). */
export function closeDb(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors
    }
    cachedDb = null;
    cachedDbPath = null;
  }
}
