import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SERVER_ROOT = path.resolve(__dirname, '../..');
export const DEFAULT_DB_PATH = path.join(SERVER_ROOT, 'data', 'multibid.db');

/**
 * Skema SQLite MultiBid Live.
 * Lihat arsitektur_sistem_data.md §2 untuk penjelasan setiap kolom.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name TEXT NOT NULL,
    open_bid INTEGER NOT NULL,
    bid_increment INTEGER NOT NULL,
    bin_price INTEGER NULL,
    duration_seconds INTEGER NOT NULL,
    allow_plain_number INTEGER NOT NULL DEFAULT 1,
    plain_number_multiplier INTEGER NOT NULL DEFAULT 1000,
    anti_typo_cap_multiplier INTEGER NOT NULL DEFAULT 10,
    anti_snipe_threshold_sec INTEGER NOT NULL DEFAULT 10,
    anti_snipe_extend_sec INTEGER NOT NULL DEFAULT 15,
    status TEXT NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE','LIVE','PAUSED','SOLD','CANCELLED')),
    final_price INTEGER NULL,
    winner_username TEXT NULL,
    winner_display_name TEXT NULL,
    winner_platform TEXT NULL,
    end_reason TEXT NULL,
    started_at INTEGER NULL,
    ended_at INTEGER NULL
);

CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    auction_id INTEGER NOT NULL,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    amount INTEGER NOT NULL,
    raw_message TEXT NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1
        CHECK (is_valid IN (0,1)),
    server_timestamp INTEGER NOT NULL,
    FOREIGN KEY (auction_id) REFERENCES auctions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bids_auction_valid
    ON bids(auction_id, is_valid, amount DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_auctions_started_at
    ON auctions(started_at DESC);

CREATE TABLE IF NOT EXISTS blacklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','tiktok','twitch','manual')),
    username TEXT NOT NULL,
    reason TEXT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(platform, username)
);
`;

/**
 * Menentukan path database dari argumen/DB_PATH.
 * Path relatif di-resolve terhadap root folder server/ agar konsisten
 * terlepas dari working directory proses.
 */
export function resolveDatabasePath(dbPath = process.env.DB_PATH) {
  if (!dbPath) return DEFAULT_DB_PATH;
  if (dbPath === ':memory:') return dbPath;
  return path.isAbsolute(dbPath) ? dbPath : path.resolve(SERVER_ROOT, dbPath);
}

export function initializeSchema(db) {
  db.exec(SCHEMA_SQL);
  return db;
}

/**
 * Membuka koneksi SQLite baru, mengaktifkan PRAGMA wajib, dan inisialisasi tabel.
 */
export function createDatabase({ dbPath, verbose = false } = {}) {
  const resolvedPath = resolveDatabasePath(dbPath);

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new Database(resolvedPath, verbose ? { verbose: console.log } : {});
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initializeSchema(db);
  return db;
}

let sharedDb = null;

/**
 * Koneksi singleton untuk runtime server. Untuk unit test, gunakan
 * createDatabase({ dbPath: ':memory:' }) dan inject ke createRepository().
 */
export function getDatabase() {
  if (!sharedDb) {
    sharedDb = createDatabase();
  }
  return sharedDb;
}

export function closeDatabase() {
  if (sharedDb) {
    sharedDb.close();
    sharedDb = null;
  }
}
