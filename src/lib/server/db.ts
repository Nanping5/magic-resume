import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DEFAULT_DB_FILENAME = "nam-resume.db";
const LATEST_SCHEMA_VERSION = 3;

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

function getUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version;").get() as
    | { user_version?: number }
    | undefined;
  return Number(row?.user_version ?? 0);
}

function tableHasColumn(
  db: DatabaseSync,
  tableName: string,
  columnName: string
): boolean {
  const cols = db.prepare(`PRAGMA table_info(${tableName});`).all() as Array<{
    name?: string;
  }>;
  return cols.some((col) => col.name === columnName);
}

function initializeSchema(db: DatabaseSync, isMemory: boolean) {
  // Set busy_timeout BEFORE WAL so concurrent startups don't hit SQLITE_BUSY.
  db.exec("PRAGMA busy_timeout = 5000;");
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      username_normalized TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      token_version INTEGER NOT NULL DEFAULT 1,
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

    CREATE TABLE IF NOT EXISTS ai_usage_daily (
      user_id TEXT NOT NULL,
      date_utc TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, date_utc)
    );

    CREATE INDEX IF NOT EXISTS idx_ai_usage_daily_date
      ON ai_usage_daily(date_utc);

    CREATE TABLE IF NOT EXISTS mineru_usage_daily (
      user_id TEXT NOT NULL,
      date_utc TEXT NOT NULL,
      file_count INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, date_utc)
    );

    CREATE INDEX IF NOT EXISTS idx_mineru_usage_daily_date
      ON mineru_usage_daily(date_utc);
  `);

  const currentVersion = getUserVersion(db);
  if (currentVersion < 2) {
    if (!tableHasColumn(db, "users", "token_version")) {
      db.exec(
        "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;"
      );
    }
  }
  if (currentVersion < 3) {
    if (!tableHasColumn(db, "ai_usage_daily", "output_tokens")) {
      db.exec(
        "ALTER TABLE ai_usage_daily ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0;"
      );
    }
    db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`);
  }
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
  registerShutdownHook();
  return db;
}

let shutdownRegistered = false;
function registerShutdownHook() {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const g = globalThis as typeof globalThis & {
    __namShutdownHooks?: Array<() => Promise<void> | void>;
  };
  g.__namShutdownHooks ??= [];
  g.__namShutdownHooks.push(() => closeDb());
}

/** Reset/close the cached database handle (used on graceful shutdown and isolated tests). */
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
