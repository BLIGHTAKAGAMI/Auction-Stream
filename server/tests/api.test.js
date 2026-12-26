import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/index.js';
import { createRepository, RepositoryError } from '../src/db/repository.js';
import {
  API_ERROR_CODES,
  CSV_COLUMNS,
  auctionToCsvRow,
  buildHistoryCsv,
  createApiErrorHandler,
  createApiRouter,
  escapeCsvValue,
  formatFilenameTimestamp,
  formatIsoTimestamp,
} from '../src/routes/api.js';

const START = {
  itemName: 'Mechanical Keyboard Custom 65%',
  openBid: 100000,
  bidIncrement: 10000,
  durationSeconds: 180,
  binPrice: 500000,
};

// Waktu lokal tetap agar komponen nama file CSV deterministik di zona waktu mana pun.
const LOCAL_T0 = new Date(2026, 0, 2, 3, 4, 5, 0).getTime();
const SILENT_LOGGER = { error() {}, warn() {}, log() {} };

/** Parser CSV kecil untuk memverifikasi hasil export (mendukung kutip ganda & baris baru). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe('REST API MultiBid Live', () => {
  let db;
  let repo;
  let server;
  let baseUrl;
  let clock;
  let broadcasts;
  let connectorsSnapshot;

  beforeEach(async () => {
    db = createDatabase({ dbPath: ':memory:' });
    repo = createRepository(db);
    clock = LOCAL_T0;
    broadcasts = [];
    connectorsSnapshot = {};

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createApiRouter({
        repository: repo,
        now: () => clock,
        startedAt: LOCAL_T0 - 3_600_000,
        getConnectorsSnapshot: () => connectorsSnapshot,
        broadcast: (event, payload) => broadcasts.push({ event, payload }),
      }),
    );
    app.use('/api', (req, res) => {
      res.status(404).json({
        error: { code: API_ERROR_CODES.NOT_FOUND, message: 'Endpoint tidak ditemukan' },
      });
    });
    app.use(createApiErrorHandler({ logger: SILENT_LOGGER }));

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  async function api(path, options = {}) {
    const response = await fetch(`${baseUrl}${path}`, options);
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return {
      status: response.status,
      headers: response.headers,
      text,
      body,
    };
  }

  function postJson(path, payload) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  function defaultConnectors() {
    return {
      youtube: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
      tiktok: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
      twitch: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
    };
  }

  // -------------------------------------------------------------------------
  // Health
  // -------------------------------------------------------------------------
  describe('GET /api/health', () => {
    it('mengembalikan status, timestamp, uptime, dan snapshot konektor default', async () => {
      const res = await api('/api/health');

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.body).toEqual({
        status: 'ok',
        timestamp: LOCAL_T0,
        uptimeSeconds: 3600,
        connectors: defaultConnectors(),
      });

      clock = LOCAL_T0 + 1900; // 3601.9 detik → dibulatkan ke bawah
      const later = await api('/api/health');
      expect(later.body.timestamp).toBe(LOCAL_T0 + 1900);
      expect(later.body.uptimeSeconds).toBe(3601);
    });

    it('memakai snapshot konektor yang diinjeksi dan menormalkan field yang hilang', async () => {
      connectorsSnapshot = {
        youtube: {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'dQw4w9WgXcQ',
          error: null,
        },
        twitch: {
          enabled: true,
          status: 'ERROR',
          targetId: 'channel',
          error: 'Timeout',
          platform: 'twitch',
        },
        tiktok: { enabled: 'yes', status: 'ANEh', targetId: '', error: 500 },
        manual: { enabled: true, status: 'CONNECTED', targetId: 'x', error: null },
      };

      const res = await api('/api/health');
      expect(res.status).toBe(200);
      expect(res.body.connectors).toEqual({
        youtube: {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'dQw4w9WgXcQ',
          error: null,
        },
        tiktok: {
          enabled: false,
          status: 'DISCONNECTED',
          targetId: null,
          error: '500',
        },
        twitch: {
          enabled: true,
          status: 'ERROR',
          targetId: 'channel',
          error: 'Timeout',
        },
      });
    });
  });

  // -------------------------------------------------------------------------
  // History
  // -------------------------------------------------------------------------
  describe('GET /api/auctions/history', () => {
    let soldAuction;
    let cancelledAuction;
    let liveAuction;

    beforeEach(() => {
      soldAuction = repo.createAuction({
        ...START,
        itemName: 'Mouse Wireless',
        startedAt: LOCAL_T0,
      });
      repo.insertBid({
        auctionId: soldAuction.id,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 100000,
        rawMessage: '!bid 100k',
        serverTimestamp: LOCAL_T0 + 1000,
      });
      repo.insertBid({
        auctionId: soldAuction.id,
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        amount: 110000,
        rawMessage: '!bid 110k',
        serverTimestamp: LOCAL_T0 + 2000,
      });
      repo.insertBid({
        auctionId: soldAuction.id,
        platform: 'twitch',
        username: 'citra_tw',
        displayName: 'Citra',
        amount: 120000,
        rawMessage: '!bid 120k',
        serverTimestamp: LOCAL_T0 + 3000,
      });
      repo.invalidateBid(3); // bid tidak valid tidak dihitung di bidCount
      repo.finalizeAuction(soldAuction.id, {
        status: 'SOLD',
        finalPrice: 110000,
        winnerUsername: 'andi_yt',
        winnerDisplayName: 'Andi YT',
        winnerPlatform: 'youtube',
        endReason: 'TIMER',
        endedAt: LOCAL_T0 + 60000,
      });

      cancelledAuction = repo.createAuction({
        ...START,
        itemName: 'Keyboard Mechanical',
        startedAt: LOCAL_T0 + 100000,
      });
      repo.finalizeAuction(cancelledAuction.id, {
        status: 'CANCELLED',
        endReason: 'NO_BIDS',
        endedAt: LOCAL_T0 + 160000,
      });

      liveAuction = repo.createAuction({
        ...START,
        itemName: 'Headset Gaming',
        startedAt: LOCAL_T0 + 200000,
      });
      repo.insertBid({
        auctionId: liveAuction.id,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 100000,
        rawMessage: '!bid 100k',
        serverTimestamp: LOCAL_T0 + 201000,
      });
    });

    it('mengembalikan array terbaru dulu lengkap dengan bidCount bid valid', async () => {
      const res = await api('/api/auctions/history');

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body).toHaveLength(3);
      expect(res.body.map((auction) => auction.id)).toEqual([
        liveAuction.id,
        cancelledAuction.id,
        soldAuction.id,
      ]);

      expect(res.body[0]).toMatchObject({
        id: liveAuction.id,
        itemName: 'Headset Gaming',
        status: 'LIVE',
        openBid: 100000,
        bidIncrement: 10000,
        binPrice: 500000,
        durationSeconds: 180,
        finalPrice: null,
        winnerUsername: null,
        winnerDisplayName: null,
        winnerPlatform: null,
        endReason: null,
        startedAt: LOCAL_T0 + 200000,
        endedAt: null,
        bidCount: 1,
      });
      expect(res.body[1]).toMatchObject({
        id: cancelledAuction.id,
        itemName: 'Keyboard Mechanical',
        status: 'CANCELLED',
        finalPrice: null,
        winnerUsername: null,
        endReason: 'NO_BIDS',
        startedAt: LOCAL_T0 + 100000,
        endedAt: LOCAL_T0 + 160000,
        bidCount: 0,
      });
      expect(res.body[2]).toMatchObject({
        id: soldAuction.id,
        itemName: 'Mouse Wireless',
        status: 'SOLD',
        finalPrice: 110000,
        winnerUsername: 'andi_yt',
        winnerDisplayName: 'Andi YT',
        winnerPlatform: 'youtube',
        endReason: 'TIMER',
        startedAt: LOCAL_T0,
        endedAt: LOCAL_T0 + 60000,
        bidCount: 2,
      });
    });

    it('mendukung limit & offset', async () => {
      expect((await api('/api/auctions/history?limit=1')).body.map((a) => a.id)).toEqual([
        liveAuction.id,
      ]);
      expect(
        (await api('/api/auctions/history?limit=1&offset=1')).body.map((a) => a.id),
      ).toEqual([cancelledAuction.id]);
      expect((await api('/api/auctions/history?offset=2')).body.map((a) => a.id)).toEqual([
        soldAuction.id,
      ]);
      expect((await api('/api/auctions/history?limit=2&offset=1')).body.map((a) => a.id)).toEqual([
        cancelledAuction.id,
        soldAuction.id,
      ]);
      expect((await api('/api/auctions/history?limit=5&offset=10')).body).toEqual([]);
      expect((await api('/api/auctions/history?limit=200')).status).toBe(200);
      expect((await api('/api/auctions/history?limit=0010')).body).toHaveLength(3);
    });

    it.each([
      'limit=0',
      'limit=201',
      'limit=999',
      'limit=-1',
      'limit=abc',
      'limit=1.5',
      'limit=',
      'limit=1&limit=2',
      'offset=-1',
      'offset=abc',
      'offset=1.5',
      'offset=',
      'offset=1&offset=2',
      'limit=10&offset=abc',
      'limit=9007199254740992',
    ])('menolak query tidak valid ?%s dengan 400 INVALID_PAYLOAD', async (query) => {
      const res = await api(`/api/auctions/history?${query}`);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      });
    });
  });

  // -------------------------------------------------------------------------
  // Export CSV
  // -------------------------------------------------------------------------
  describe('GET /api/auctions/export', () => {
    it('lelang kosong: hanya header, content-type & nama file sesuai kontrak', async () => {
      clock = LOCAL_T0;
      const res = await api('/api/auctions/export');

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toBe(
        `attachment; filename="multibid-history-20260102-030405.csv"`,
      );
      expect(res.text).toBe(CSV_COLUMNS.join(','));
      expect(res.text.charCodeAt(0)).toBe('I'.charCodeAt(0)); // tanpa BOM

      clock = new Date(2026, 11, 31, 23, 59, 58, 0).getTime();
      const later = await api('/api/auctions/export');
      expect(later.headers.get('content-disposition')).toBe(
        'attachment; filename="multibid-history-20261231-235958.csv"',
      );
    });

    it('mengekspor seluruh riwayat dengan kolom, urutan, escaping, dan waktu ISO 8601', async () => {
      const baseStart = Date.UTC(2026, 4, 1, 10, 0, 0);
      const trickyName = 'Keyboard "Custom", 65%\nEdisi Spesial';
      const soldStart = baseStart;
      const soldEnd = baseStart + 125000;

      const sold = repo.createAuction({
        ...START,
        itemName: trickyName,
        startedAt: soldStart,
      });
      repo.insertBid({
        auctionId: sold.id,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 175000,
        rawMessage: '!bid 175k',
        serverTimestamp: soldStart + 5000,
      });
      repo.finalizeAuction(sold.id, {
        status: 'SOLD',
        finalPrice: 175000,
        winnerUsername: 'budi_santoso',
        winnerDisplayName: 'Budi "Bos", Santoso',
        winnerPlatform: 'tiktok',
        endReason: 'FALLBACK',
        endedAt: soldEnd,
      });

      const cancelledStart = baseStart + 200000;
      const cancelled = repo.createAuction({
        ...START,
        itemName: 'Mouse, Wireless',
        startedAt: cancelledStart,
      });
      repo.finalizeAuction(cancelled.id, {
        status: 'CANCELLED',
        endReason: 'NO_BIDS',
        endedAt: cancelledStart + 60000,
      });

      const liveStart = baseStart + 400000;
      const live = repo.createAuction({
        ...START,
        itemName: 'Kaos Polos "Premium"',
        startedAt: liveStart,
      });

      clock = LOCAL_T0;
      const res = await api('/api/auctions/export');

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toBe(
        `attachment; filename="multibid-history-${formatFilenameTimestamp(LOCAL_T0)}.csv"`,
      );

      // Escaping kutip ganda & koma/baris baru terbaca benar oleh parser CSV standar.
      expect(res.text).toContain('"Keyboard ""Custom"", 65%\nEdisi Spesial"');
      expect(res.text).toContain('"Budi ""Bos"", Santoso"');
      expect(res.text).toContain('"Mouse, Wireless"');
      expect(res.text.endsWith('\n')).toBe(false);

      const rows = parseCsv(res.text);
      expect(rows[0]).toEqual([...CSV_COLUMNS]);
      expect(rows).toHaveLength(4);

      // Urutan sama dengan history: terbaru dulu (live → cancelled → sold).
      expect(rows[1]).toEqual([
        String(live.id),
        'Kaos Polos "Premium"',
        'LIVE',
        '',
        '',
        '',
        '100000',
        '',
        '',
        new Date(liveStart).toISOString(),
        '',
      ]);
      expect(rows[2]).toEqual([
        String(cancelled.id),
        'Mouse, Wireless',
        'CANCELLED',
        '',
        '',
        '',
        '100000',
        '',
        'NO_BIDS',
        new Date(cancelledStart).toISOString(),
        new Date(cancelledStart + 60000).toISOString(),
      ]);
      expect(rows[3]).toEqual([
        String(sold.id),
        trickyName,
        'SOLD',
        'Budi "Bos", Santoso',
        'budi_santoso',
        'tiktok',
        '100000',
        '175000',
        'FALLBACK',
        new Date(soldStart).toISOString(),
        new Date(soldEnd).toISOString(),
      ]);
      for (const row of rows) expect(row).toHaveLength(CSV_COLUMNS.length);
    });

    it('auctionToCsvRow & buildHistoryCsv konsisten untuk field null dan karakter khusus', () => {
      const row = auctionToCsvRow({
        id: 9,
        itemName: 'A,b',
        status: 'CANCELLED',
        winnerDisplayName: null,
        winnerUsername: null,
        winnerPlatform: null,
        openBid: 1000,
        finalPrice: null,
        endReason: null,
        startedAt: 0,
        endedAt: null,
      });
      expect(row).toBe('9,"A,b",CANCELLED,,,,1000,,,1970-01-01T00:00:00.000Z,');
      expect(buildHistoryCsv([])).toBe(CSV_COLUMNS.join(','));
    });
  });

  // -------------------------------------------------------------------------
  // Blacklist
  // -------------------------------------------------------------------------
  describe('CRUD /api/blacklist', () => {
    it('GET awal mengembalikan { blacklist: [] }', async () => {
      const res = await api('/api/blacklist');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ blacklist: [] });
    });

    it('POST menambah entri (normalisasi + trim), 201, broadcast, dan GET ter-update', async () => {
      const first = await postJson('/api/blacklist', {
        platform: '  TikTok ',
        username: '  @Budi_Santoso ',
        reason: '  spam bid  ',
      });

      expect(first.status).toBe(201);
      const expectedFirst = {
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'spam bid',
        createdAt: LOCAL_T0,
      };
      expect(first.body).toEqual(expectedFirst);
      expect(broadcasts).toEqual([
        { event: 'blacklist:update', payload: { blacklist: [expectedFirst] } },
      ]);

      clock = LOCAL_T0 + 2000;
      const second = await postJson('/api/blacklist', {
        platform: 'youtube',
        username: 'Andi_YT',
      });
      expect(second.status).toBe(201);
      expect(second.body).toEqual({
        id: 2,
        platform: 'youtube',
        username: 'andi_yt',
        reason: null,
        createdAt: LOCAL_T0 + 2000,
      });

      clock = LOCAL_T0 + 4000;
      const third = await postJson('/api/blacklist', {
        platform: 'twitch',
        username: 'Citra_TW',
        reason: '   ',
      });
      expect(third.status).toBe(201);
      expect(third.body.reason).toBeNull();

      const list = await api('/api/blacklist');
      expect(list.status).toBe(200);
      expect(list.body).toEqual({
        blacklist: [third.body, second.body, first.body],
      });
      expect(broadcasts).toHaveLength(3);
      expect(broadcasts[2]).toEqual({
        event: 'blacklist:update',
        payload: { blacklist: [third.body, second.body, first.body] },
      });
    });

    it('POST duplikat (setelah normalisasi) → 409 BLACKLIST_DUPLICATE tanpa broadcast', async () => {
      const created = await postJson('/api/blacklist', {
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'spam',
      });
      expect(created.status).toBe(201);
      broadcasts.length = 0;

      const duplicate = await postJson('/api/blacklist', {
        platform: 'TIKTOK',
        username: '@BUDI_SANTOSO',
        reason: 'lagi',
      });
      expect(duplicate.status).toBe(409);
      expect(duplicate.body).toEqual({
        error: { code: 'BLACKLIST_DUPLICATE', message: expect.any(String) },
      });
      expect(broadcasts).toEqual([]);

      const list = await api('/api/blacklist');
      expect(list.body.blacklist).toEqual([created.body]);
    });

    it.each([
      ['body kosong', undefined],
      ['objek kosong', {}],
      ['tanpa username', { platform: 'tiktok' }],
      ['platform tidak dikenal', { platform: 'zoom', username: 'budi' }],
      ['platform manual bukan string', { platform: 123, username: 'budi' }],
      ['platform kosong', { platform: '  ', username: 'budi' }],
      ['username kosong', { platform: 'tiktok', username: '' }],
      ['username spasi', { platform: 'tiktok', username: '   ' }],
      ['username hanya @', { platform: 'tiktok', username: '@@' }],
      ['username bukan string', { platform: 'tiktok', username: 123 }],
      ['reason number', { platform: 'tiktok', username: 'budi', reason: 123 }],
      ['reason object', { platform: 'tiktok', username: 'budi', reason: { x: 1 } }],
      ['reason array', { platform: 'tiktok', username: 'budi', reason: ['x'] }],
    ])('POST invalid (%s) → 400 INVALID_PAYLOAD tanpa broadcast', async (_label, payload) => {
      let res;
      if (payload === undefined) {
        res = await api('/api/blacklist', { method: 'POST' });
      } else {
        res = await postJson('/api/blacklist', payload);
      }
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      });
      expect(broadcasts).toEqual([]);
      expect((await api('/api/blacklist')).body).toEqual({ blacklist: [] });
    });

    it('POST body JSON rusak / bukan objek → 400 INVALID_PAYLOAD format JSON seragam', async () => {
      const malformed = await api('/api/blacklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"platform":',
      });
      expect(malformed.status).toBe(400);
      expect(malformed.body).toEqual({
        error: { code: 'INVALID_PAYLOAD', message: 'Body JSON tidak valid' },
      });

      for (const rawBody of ['null', '[]', '"tiktok"', '123']) {
        const res = await api('/api/blacklist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: rawBody,
        });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_PAYLOAD');
      }
      expect(broadcasts).toEqual([]);
    });

    it('DELETE menghapus (normalisasi platform/username), broadcast, 404 bila tidak ada', async () => {
      const a = await postJson('/api/blacklist', {
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'spam',
      });
      const b = await postJson('/api/blacklist', {
        platform: 'youtube',
        username: 'andi_yt',
      });
      broadcasts.length = 0;

      // Platform & username dinormalisasi dari URL; '@' dan huruf besar diterima.
      const removed = await api('/api/blacklist/TikTok/@Budi_Santoso', { method: 'DELETE' });
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ ok: true });
      expect(broadcasts).toEqual([
        { event: 'blacklist:update', payload: { blacklist: [b.body] } },
      ]);
      expect((await api('/api/blacklist')).body).toEqual({ blacklist: [b.body] });

      const notFound = await api('/api/blacklist/tiktok/budi_santoso', { method: 'DELETE' });
      expect(notFound.status).toBe(404);
      expect(notFound.body).toEqual({
        error: { code: 'NOT_FOUND', message: expect.any(String) },
      });
      expect(broadcasts).toHaveLength(1);

      // Username ter-URL-encode (spasi di-trim → tetap valid).
      const encoded = await api('/api/blacklist/youtube/%20andi_yt%20', { method: 'DELETE' });
      expect(encoded.status).toBe(200);
      expect((await api('/api/blacklist')).body).toEqual({ blacklist: [] });
      expect(broadcasts).toHaveLength(2);
      expect(broadcasts[1].payload).toEqual({ blacklist: [] });
      expect(a.body.id).not.toBe(b.body.id);
    });

    it.each([
      ['platform tidak dikenal', '/api/blacklist/zoom/budi_santoso'],
      ['username kosong', '/api/blacklist/tiktok/%20%20'],
      ['username hanya @', '/api/blacklist/tiktok/%40%40'],
    ])('DELETE parameter tidak valid (%s) → 400 INVALID_PAYLOAD tanpa broadcast', async (_label, path) => {
      const res = await api(path, { method: 'DELETE' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      });
      expect(broadcasts).toEqual([]);
    });

    it('DELETE lelang yang tidak ada → 404 NOT_FOUND tanpa broadcast', async () => {
      const res = await api('/api/blacklist/twitch/citra_tw', { method: 'DELETE' });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { code: 'NOT_FOUND', message: expect.any(String) },
      });
      expect(broadcasts).toEqual([]);
    });
  });

  describe('routing & error handler', () => {
    it('endpoint /api tidak dikenal → 404 JSON seragam', async () => {
      const res = await api('/api/tidak-ada');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { code: 'NOT_FOUND', message: 'Endpoint tidak ditemukan' },
      });
    });
  });
});

describe('helper export CSV', () => {
  it('escapeCsvValue: kutip ganda, koma, CR/LF, null, dan angka', () => {
    expect(escapeCsvValue(null)).toBe('');
    expect(escapeCsvValue(undefined)).toBe('');
    expect(escapeCsvValue(125000)).toBe('125000');
    expect(escapeCsvValue('biasa')).toBe('biasa');
    expect(escapeCsvValue('a,b')).toBe('"a,b"');
    expect(escapeCsvValue('a"b')).toBe('"a""b"');
    expect(escapeCsvValue('a\nb')).toBe('"a\nb"');
    expect(escapeCsvValue('a\rb')).toBe('"a\rb"');
    expect(escapeCsvValue('"a",b\nc')).toBe('"""a"",b\nc"');
  });

  it('formatIsoTimestamp & formatFilenameTimestamp', () => {
    expect(formatIsoTimestamp(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(formatIsoTimestamp(LOCAL_T0)).toBe(new Date(LOCAL_T0).toISOString());
    expect(formatIsoTimestamp(null)).toBe('');
    expect(formatIsoTimestamp(undefined)).toBe('');
    expect(formatIsoTimestamp('bukan angka')).toBe('');

    const local = new Date(2026, 0, 2, 3, 4, 5, 0).getTime();
    expect(formatFilenameTimestamp(local)).toBe('20260102-030405');
    expect(formatFilenameTimestamp(new Date(2026, 11, 31, 23, 59, 58, 0).getTime())).toBe(
      '20261231-235958',
    );
  });
});

describe('createApiErrorHandler', () => {
  function invoke(error, { headersSent = false } = {}) {
    const logger = { error: vi.fn() };
    const handler = createApiErrorHandler({ logger });
    let status = null;
    let body = null;
    let nextCalled = false;
    const res = {
      headersSent,
      status(code) {
        status = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    handler(error, { method: 'GET', originalUrl: '/api/x' }, res, () => {
      nextCalled = true;
    });
    return { status, body, nextCalled, logger };
  }

  it('memetakan RepositoryError ke HTTP status yang sesuai', () => {
    expect(invoke(new RepositoryError('BLACKLIST_DUPLICATE', 'duplikat'))).toMatchObject({
      status: 409,
      body: { error: { code: 'BLACKLIST_DUPLICATE', message: 'duplikat' } },
    });
    expect(invoke(new RepositoryError('AUCTION_NOT_FOUND', 'tidak ada'))).toMatchObject({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'tidak ada' } },
    });
    expect(invoke(new RepositoryError('INVALID_INPUT', 'salah'))).toMatchObject({
      status: 400,
      body: { error: { code: 'INVALID_PAYLOAD', message: 'salah' } },
    });
    expect(invoke(new RepositoryError('INVALID_PLATFORM', 'platform salah'))).toMatchObject({
      status: 400,
      body: { error: { code: 'INVALID_PAYLOAD', message: 'platform salah' } },
    });
    expect(invoke(new RepositoryError('DB_RUSAK', 'rusak'))).toMatchObject({
      status: 500,
      body: { error: { code: 'INTERNAL_ERROR', message: expect.any(String) } },
    });
  });

  it('memetakan error parser JSON, URIError, dan error tak terduga', () => {
    expect(invoke({ type: 'entity.parse.failed' })).toMatchObject({
      status: 400,
      body: { error: { code: 'INVALID_PAYLOAD', message: 'Body JSON tidak valid' } },
    });
    expect(invoke({ type: 'entity.too.large' })).toMatchObject({
      status: 400,
      body: { error: { code: 'INVALID_PAYLOAD', message: 'Payload terlalu besar' } },
    });
    expect(invoke(new URIError('URI rusak'))).toMatchObject({
      status: 400,
      body: { error: { code: 'INVALID_PAYLOAD', message: 'Parameter URL tidak valid' } },
    });

    const unexpected = invoke(new Error('rahasia internal'));
    expect(unexpected.status).toBe(500);
    expect(unexpected.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan internal pada server' },
    });
    expect(unexpected.body.error.message).not.toContain('rahasia');
    expect(unexpected.logger.error).toHaveBeenCalledTimes(1);
  });

  it('mendelegasikan ke next bila header sudah terkirim', () => {
    const result = invoke(new Error('late'), { headersSent: true });
    expect(result.nextCalled).toBe(true);
    expect(result.status).toBeNull();
  });
});
