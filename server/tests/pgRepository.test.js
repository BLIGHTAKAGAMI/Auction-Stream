import { describe, expect, it, vi } from 'vitest';
import { createDatabaseRepository } from '../src/db/factory.js';
import { createPgRepository } from '../src/db/pgRepository.js';
import { RepositoryError } from '../src/db/validators.js';

function createMockPool(handler) {
  return {
    query: vi.fn(handler),
    end: vi.fn(async () => {}),
  };
}

function makeAuctionRow(overrides = {}) {
  return {
    id: '42',
    item_name: 'Vintage Synth',
    item_display_mode: 'image_text',
    item_image_url: 'https://cdn.example.com/synth.png',
    currency_type: 'text',
    currency_value: 'USD',
    currency_position: 'prefix',
    thousand_separator: ',',
    open_bid: '100000',
    bid_increment: '10000',
    bin_price: '500000',
    duration_seconds: 180,
    allow_plain_number: true,
    plain_number_multiplier: 1000,
    anti_typo_cap_multiplier: 10,
    anti_snipe_threshold_sec: 10,
    anti_snipe_extend_sec: 15,
    status: 'LIVE',
    final_price: null,
    winner_username: null,
    winner_display_name: null,
    winner_platform: null,
    end_reason: null,
    started_at: '1700000000000',
    ended_at: null,
    bid_count: '5',
    ...overrides,
  };
}

describe('pgRepository & database factory', () => {
  it('converts stringified BIGINT and COUNT(*) values returned by pg into JS numbers', async () => {
    const pool = createMockPool(async (sql) => {
      if (sql.includes('COUNT(*) AS count')) {
        return { rows: [{ count: '12' }], rowCount: 1 };
      }
      if (sql.includes('FROM auctions a')) {
        return { rows: [makeAuctionRow()], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const repo = createPgRepository(pool);
    const row = await repo.getAuctionById(42);
    expect(typeof row.id).toBe('number');
    expect(row.id).toBe(42);
    expect(typeof row.openBid).toBe('number');
    expect(row.openBid).toBe(100000);
    expect(typeof row.bidIncrement).toBe('number');
    expect(row.bidIncrement).toBe(10000);
    expect(typeof row.binPrice).toBe('number');
    expect(row.binPrice).toBe(500000);
    expect(typeof row.startedAt).toBe('number');
    expect(row.startedAt).toBe(1700000000000);
    expect(typeof row.bidCount).toBe('number');
    expect(row.bidCount).toBe(5);

    const count = await repo.countAuctions();
    expect(typeof count).toBe('number');
    expect(count).toBe(12);

    await repo.close();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('throws RepositoryError INVALID_INPUT when pg returns an unsafe integer string', async () => {
    const pool = createMockPool(async () => ({
      rows: [makeAuctionRow({ open_bid: '99999999999999999999' })],
      rowCount: 1,
    }));

    const repo = createPgRepository(pool);
    await expect(repo.getAuctionById(42)).rejects.toMatchObject({
      name: 'RepositoryError',
      code: 'INVALID_INPUT',
    });
  });

  it('maps unique violation 23505 on addBlacklist to BLACKLIST_DUPLICATE', async () => {
    const pool = createMockPool(async () => {
      const err = new Error('duplicate key value violates unique constraint');
      err.code = '23505';
      throw err;
    });

    const repo = createPgRepository(pool);
    try {
      await repo.addBlacklist({
        platform: 'tiktok',
        username: '@Budi',
        reason: 'spam',
        createdAt: 1000,
      });
      throw new Error('Expected addBlacklist to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(RepositoryError);
      expect(error.code).toBe('BLACKLIST_DUPLICATE');
    }
  });

  it('getHistory returns mapped itemDisplayMode, itemImageUrl, and currency object per row', async () => {
    const pool = createMockPool(async () => ({
      rows: [
        makeAuctionRow({
          id: '7',
          item_display_mode: 'image_only',
          item_image_url: '/uploads/item-7.webp',
          currency_type: 'emoji',
          currency_value: '🪙',
          currency_position: 'suffix',
          thousand_separator: '.',
          bid_count: '3',
        }),
      ],
      rowCount: 1,
    }));

    const repo = createPgRepository(pool);
    const history = await repo.getHistory({ limit: 10, offset: 0 });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      id: 7,
      itemDisplayMode: 'image_only',
      itemImageUrl: '/uploads/item-7.webp',
      currency: {
        type: 'emoji',
        value: '🪙',
        position: 'suffix',
        thousandSeparator: '.',
      },
      bidCount: 3,
    });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('$1'), [10, 0]);
  });

  it('updateSettings persists partial settings patch via parameterized SQL and returns full settings object', async () => {
    let currentRow = {
      id: 1,
      language: 'id',
      currency_type: 'text',
      currency_value: 'Rp',
      currency_position: 'prefix',
      thousand_separator: '.',
      overlay_position: 'bottom',
      overlay_compact: false,
      updated_at: '1000',
    };

    const pool = createMockPool(async (sql, params) => {
      if (sql.trim().startsWith('SELECT * FROM app_settings')) {
        return { rows: [currentRow], rowCount: 1 };
      }
      if (sql.trim().startsWith('UPDATE app_settings')) {
        expect(sql).toContain('$1');
        expect(sql).toContain('$8');
        currentRow = {
          id: 1,
          language: params[0],
          currency_type: params[1],
          currency_value: params[2],
          currency_position: params[3],
          thousand_separator: params[4],
          overlay_position: params[5],
          overlay_compact: params[6],
          updated_at: String(params[7]),
        };
        return { rows: [currentRow], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const repo = createPgRepository(pool);
    const updated = await repo.updateSettings(
      {
        language: 'en',
        currency: { position: 'suffix', thousandSeparator: ',' },
        overlay: { position: 'top', compact: true },
      },
      9999,
    );

    expect(updated).toEqual({
      language: 'en',
      currency: {
        type: 'text',
        value: 'Rp',
        position: 'suffix',
        thousandSeparator: ',',
      },
      overlay: {
        position: 'top',
        compact: true,
      },
      updatedAt: 9999,
    });
  });

  it('factory selects postgres when DATABASE_URL is set and sqlite otherwise', async () => {
    const sqliteResult = createDatabaseRepository({ env: {}, dbPath: ':memory:' });
    try {
      expect(sqliteResult.kind).toBe('sqlite');
      expect(sqliteResult.db).toBeDefined();
      const settings = await sqliteResult.repository.getSettings();
      expect(settings.language).toBe('id');
    } finally {
      await sqliteResult.close();
    }

    const mockPool = createMockPool(async () => ({ rows: [{ count: '0' }], rowCount: 1 }));
    const pgResult = createDatabaseRepository({
      env: { DATABASE_URL: 'postgres://user:pass@db.example.com:5432/postgres' },
      pool: mockPool,
    });
    expect(pgResult.kind).toBe('postgres');
    expect(await pgResult.repository.countAuctions()).toBe(0);
    await pgResult.close();
    expect(mockPool.end).toHaveBeenCalledTimes(1);
  });
});
