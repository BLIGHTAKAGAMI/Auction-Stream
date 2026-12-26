import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createDatabase, initializeSchema, migrateSchema, SERVER_ROOT } from '../src/db/index.js';

describe('database schema & migrations', () => {
  it('creates new auctions media/currency columns and singleton app_settings row', () => {
    const db = createDatabase({ dbPath: ':memory:' });
    try {
      const auctionCols = db.prepare('PRAGMA table_info(auctions)').all().map((col) => col.name);
      expect(auctionCols).toEqual(
        expect.arrayContaining([
          'item_display_mode',
          'item_image_url',
          'currency_type',
          'currency_value',
          'currency_position',
          'thousand_separator',
        ])
      );

      const info = db
        .prepare(
          `INSERT INTO auctions (item_name, open_bid, bid_increment, duration_seconds)
           VALUES (?, ?, ?, ?)`
        )
        .run('Test Item', 10000, 1000, 60);

      const auction = db
        .prepare('SELECT * FROM auctions WHERE id = ?')
        .get(info.lastInsertRowid);

      expect(auction).toMatchObject({
        item_display_mode: 'text',
        item_image_url: null,
        currency_type: 'text',
        currency_value: 'Rp',
        currency_position: 'prefix',
        thousand_separator: '.',
      });

      const settingsCols = db.prepare('PRAGMA table_info(app_settings)').all().map((col) => col.name);
      expect(settingsCols).toEqual(
        expect.arrayContaining([
          'id',
          'language',
          'currency_type',
          'currency_value',
          'currency_position',
          'thousand_separator',
          'overlay_position',
          'overlay_compact',
          'updated_at',
        ])
      );

      const settings = db.prepare('SELECT * FROM app_settings WHERE id = 1').get();
      expect(settings).toMatchObject({
        id: 1,
        language: 'id',
        currency_type: 'text',
        currency_value: 'Rp',
        currency_position: 'prefix',
        thousand_separator: '.',
        overlay_position: 'bottom',
        overlay_compact: 0,
      });
      expect(typeof settings.updated_at).toBe('number');

      expect(() =>
        db.prepare('INSERT INTO app_settings (id, updated_at) VALUES (2, 123456)').run()
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it('migrates a legacy SQLite auctions table without losing existing rows', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE auctions (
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
      `);

      db.prepare(
        `INSERT INTO auctions (item_name, open_bid, bid_increment, duration_seconds, status)
         VALUES (?, ?, ?, ?, ?)`
      ).run('Legacy Keyboard', 50000, 5000, 120, 'SOLD');

      initializeSchema(db);
      // Idempotent second migration call
      migrateSchema(db);

      const cols = db.prepare('PRAGMA table_info(auctions)').all().map((col) => col.name);
      expect(cols).toEqual(
        expect.arrayContaining([
          'item_display_mode',
          'item_image_url',
          'currency_type',
          'currency_value',
          'currency_position',
          'thousand_separator',
        ])
      );

      const rows = db.prepare('SELECT * FROM auctions').all();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        item_name: 'Legacy Keyboard',
        open_bid: 50000,
        bid_increment: 5000,
        duration_seconds: 120,
        status: 'SOLD',
        item_display_mode: 'text',
        item_image_url: null,
        currency_type: 'text',
        currency_value: 'Rp',
        currency_position: 'prefix',
        thousand_separator: '.',
      });

      const settings = db.prepare('SELECT * FROM app_settings WHERE id = 1').get();
      expect(settings).toBeDefined();
      expect(settings.id).toBe(1);
    } finally {
      db.close();
    }
  });

  it('supabase_schema.sql defines auctions, bids, blacklist, and app_settings tables', () => {
    const sqlPath = path.join(SERVER_ROOT, 'sql', 'supabase_schema.sql');
    expect(fs.existsSync(sqlPath)).toBe(true);

    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS auctions/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS bids/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS blacklist/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS app_settings/i);

    expect(sql).toContain('item_display_mode');
    expect(sql).toContain('item_image_url');
    expect(sql).toContain('currency_type');
    expect(sql).toContain('currency_value');
    expect(sql).toContain('currency_position');
    expect(sql).toContain('thousand_separator');
    expect(sql).toContain('idx_bids_auction_valid');
    expect(sql).toContain('idx_auctions_started_at');
    expect(sql).toContain('CHECK (id = 1)');
    expect(sql).toMatch(/INSERT INTO app_settings/i);
    expect(sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/i);
  });
});
