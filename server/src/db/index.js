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
    item_display_mode TEXT NOT NULL DEFAULT 'text'
        CHECK (item_display_mode IN ('text', 'image_text', 'image_only')),
    item_image_url TEXT NULL,
    currency_type TEXT NOT NULL DEFAULT 'text'
        CHECK (currency_type IN ('text', 'emoji', 'image')),
    currency_value TEXT NOT NULL DEFAULT 'Rp',
    currency_position TEXT NOT NULL DEFAULT 'prefix'
        CHECK (currency_position IN ('prefix', 'suffix')),
    thousand_separator TEXT NOT NULL DEFAULT '.'
        CHECK (thousand_separator IN ('.', ',')),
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

CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    language TEXT NOT NULL DEFAULT 'id'
        CHECK (language IN ('id', 'en')),
    currency_type TEXT NOT NULL DEFAULT 'text'
        CHECK (currency_type IN ('text', 'emoji', 'image')),
    currency_value TEXT NOT NULL DEFAULT 'Rp',
    currency_position TEXT NOT NULL DEFAULT 'prefix'
        CHECK (currency_position IN ('prefix', 'suffix')),
    thousand_separator TEXT NOT NULL DEFAULT '.'
        CHECK (thousand_separator IN ('.', ',')),
    overlay_position TEXT NOT NULL DEFAULT 'bottom'
        CHECK (overlay_position IN ('bottom', 'top', 'bottom-left', 'bottom-right')),
    overlay_compact INTEGER NOT NULL DEFAULT 0
        CHECK (overlay_compact IN (0, 1)),
    updated_at INTEGER NOT NULL
);
`;

const AUCTION_MIGRATION_COLUMNS = [
  {
    name: 'item_display_mode',
    definition:
      "TEXT NOT NULL DEFAULT 'text' CHECK (item_display_mode IN ('text', 'image_text', 'image_only'))",
  },
  {
    name: 'item_image_url',
    definition: 'TEXT NULL',
  },
  {
    name: 'currency_type',
    definition:
      "TEXT NOT NULL DEFAULT 'text' CHECK (currency_type IN ('text', 'emoji', 'image'))",
  },
  {
    name: 'currency_value',
    definition: "TEXT NOT NULL DEFAULT 'Rp'",
  },
  {
    name: 'currency_position',
    definition:
      "TEXT NOT NULL DEFAULT 'prefix' CHECK (currency_position IN ('prefix', 'suffix'))",
  },
  {
    name: 'thousand_separator',
    definition: "TEXT NOT NULL DEFAULT '.' CHECK (thousand_separator IN ('.', ','))",
  },
];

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

/**
 * Menambahkan kolom baru pada database SQLite legacy tanpa menghapus baris lama,
 * serta memastikan singleton row app_settings (id = 1) tersedia.
 */
export function migrateSchema(db) {
  const existingColumns = new Set(
    db.prepare('PRAGMA table_info(auctions)').all().map((col) => col.name)
  );

  for (const col of AUCTION_MIGRATION_COLUMNS) {
    if (!existingColumns.has(col.name)) {
      db.exec(`ALTER TABLE auctions ADD COLUMN ${col.name} ${col.definition};`);
    }
  }

  db.prepare('INSERT OR IGNORE INTO app_settings (id, updated_at) VALUES (1, ?)').run(Date.now());
  return db;
}

export function initializeSchema(db) {
  db.exec(SCHEMA_SQL);
  migrateSchema(db);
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
