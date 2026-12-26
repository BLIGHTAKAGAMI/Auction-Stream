import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { createRuntime } from '../src/index.js';

/**
 * E2E simulasi penuh + jalur negatif (Fase 6).
 * Server nyata (Express + Socket.io + SQLite file) di port loopback ephemeral;
 * waktu stateManager dikendalikan manual clock agar anti-sniping/expiry deterministik.
 */

const T0 = 1_700_000_000_000;
const SILENT_LOGGER = { error() {}, warn() {}, log() {}, info() {} };

const CSV_HEADER =
  'ID,Nama Item,Status,Pemenang,Username Pemenang,Platform,Harga Awal,Harga Akhir,Alasan Selesai,Waktu Mulai,Waktu Selesai';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 3000, interval = 5, label = 'kondisi' } = {}) {
  const startedAt = Date.now();
  for (;;) {
    const result = predicate();
    if (result) return result;
    if (Date.now() - startedAt >= timeout) {
      throw new Error(`Timeout menunggu ${label}`);
    }
    await delay(interval);
  }
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Timer manual: setTimeout/clearTimeout + jam yang bisa dimajukan. */
function createManualClock(start = T0) {
  let clock = start;
  let nextId = 1;
  const pending = new Map();

  const timers = {
    setTimeout(fn, delayMs) {
      const id = nextId;
      nextId += 1;
      const ms = Number(delayMs) || 0;
      pending.set(id, { fn, delay: ms, dueAt: clock + Math.max(0, ms) });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };

  function advance(ms) {
    const target = clock + ms;
    let guard = 0;
    for (;;) {
      let next = null;
      for (const [id, entry] of pending) {
        if (entry.dueAt > target) continue;
        if (
          !next ||
          entry.dueAt < next.entry.dueAt ||
          (entry.dueAt === next.entry.dueAt && id < next.id)
        ) {
          next = { id, entry };
        }
      }
      if (!next) break;
      guard += 1;
      if (guard > 10000) throw new Error('Loop timer manual terdeteksi');
      pending.delete(next.id);
      clock = Math.max(clock, next.entry.dueAt);
      next.entry.fn();
    }
    clock = target;
  }

  return {
    timers,
    now: () => clock,
    pending,
    advance,
  };
}

const cleanupFns = [];

function registerCleanup(fn) {
  cleanupFns.push(fn);
}

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    try {
      await fn();
    } catch {
      // Abaikan error cleanup agar test lain tetap berjalan.
    }
  }
});

async function connectClient(url, role) {
  const socket = ioClient(url, {
    auth: { role },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    timeout: 2500,
  });
  const events = [];
  socket.onAny((name, payload) => events.push({ name, payload }));
  registerCleanup(() => {
    socket.disconnect();
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout connect socket client')), 2500);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  return { socket, events };
}

function eventsNamed(client, name, from = 0) {
  return client.events
    .slice(from)
    .filter((event) => event.name === name)
    .map((event) => event.payload);
}

function waitForEvent(client, name, predicate = () => true, { from = 0, timeout = 3000 } = {}) {
  return waitFor(
    () => {
      for (let i = from; i < client.events.length; i += 1) {
        const event = client.events[i];
        if (event.name === name && predicate(event.payload)) return event.payload;
      }
      return null;
    },
    { timeout, label: `event ${name}` },
  );
}

function emitAck(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout ack ${event}`)), 3000);
    socket.emit(event, ...args, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

/** Runtime nyata (SQLite file + Socket.io) dengan konektor platform dimatikan; chat via simulator. */
async function createE2EContext() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-e2e-'));
  registerCleanup(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = createManualClock(T0);
  const runtime = await createRuntime({
    dbPath: path.join(dir, 'e2e.db'),
    connectors: {},
    now: clock.now,
    timers: clock.timers,
    logger: SILENT_LOGGER,
    staticDir: null,
  });
  await runtime.listen(0, '127.0.0.1');
  registerCleanup(() => runtime.close());
  const url = `http://127.0.0.1:${runtime.httpServer.address().port}`;

  const dashboard = await connectClient(url, 'dashboard');
  const overlay = await connectClient(url, 'overlay');
  await waitForEvent(dashboard, 'state:update', (state) => state.status === 'IDLE');
  await waitForEvent(dashboard, 'settings:update');
  await waitForEvent(overlay, 'state:update', (state) => state.status === 'IDLE');
  await waitForEvent(overlay, 'settings:update');
  await waitForEvent(dashboard, 'blacklist:update');
  await waitFor(() => eventsNamed(dashboard, 'connector:status').length === 3, {
    label: 'connector:status awal',
  });

  return { runtime, clock, url, dashboard, overlay };
}

function sendChat(client, { platform, username, displayName, message }) {
  return emitAck(client.socket, 'simulator:send', {
    platform,
    username,
    displayName,
    message,
  });
}

// ---------------------------------------------------------------------------
// Skenario penuh
// ---------------------------------------------------------------------------

describe('E2E simulasi lelang penuh (Fase 6)', () => {
  it('IDLE → LIVE → bid lintas platform → anti-sniping → UNDO → manual bid → KICK → SOLD BIN → fallback #2 → Export CSV + verifikasi DB', async () => {
    const { runtime, clock, url, dashboard, overlay } = await createE2EContext();

    // 1. IDLE → LIVE
    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Kamera Mirrorless Retro',
        openBid: 100000,
        bidIncrement: 10000,
        durationSeconds: 30,
        binPrice: 500000,
        antiSnipeThresholdSec: 10,
        antiSnipeExtendSec: 15,
      }),
    ).toEqual({ ok: true });
    const liveState = await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });
    expect(liveState).toMatchObject({
      auctionId: 1,
      status: 'LIVE',
      itemName: 'Kamera Mirrorless Retro',
      openBid: 100000,
      bidIncrement: 10000,
      binPrice: 500000,
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      remainingSeconds: 30,
      startedAt: T0,
    });

    // 2. Bid lintas 3 platform (youtube, tiktok, twitch).
    async function bid(platform, username, displayName, message, expectedAmount) {
      const from = overlay.events.length;
      expect(await sendChat(dashboard, { platform, username, displayName, message })).toEqual({
        ok: true,
      });
      const accepted = await waitForEvent(
        overlay,
        'bid:accepted',
        (payload) =>
          payload.bid.username === username &&
          payload.bid.platform === platform &&
          payload.bid.amount === expectedAmount,
        { from },
      );
      return accepted;
    }

    clock.advance(1000); // T0 + 1000
    const bid1 = await bid('youtube', 'andi_yt', 'Andi YT', '!bid 100k', 100000);
    expect(bid1).toMatchObject({
      auctionId: 1,
      isBin: false,
      currentHighestBid: 100000,
      bid: { rawMessage: '!bid 100k', serverTimestamp: T0 + 1000 },
    });

    clock.advance(1000); // T0 + 2000
    const bid2 = await bid('tiktok', 'budi_santoso', 'Budi Santoso', '!bid 110k', 110000);
    expect(bid2).toMatchObject({ currentHighestBid: 110000, isBin: false });

    clock.advance(1000); // T0 + 3000
    const bid3 = await bid('twitch', 'citra_tw', 'Citra', '!bid 120k', 120000);
    expect(bid3).toMatchObject({ currentHighestBid: 120000, isBin: false });
    expect(runtime.stateManager.getState().topBidders.map((b) => [b.platform, b.username])).toEqual([
      ['twitch', 'citra_tw'],
      ['tiktok', 'budi_santoso'],
      ['youtube', 'andi_yt'],
    ]);

    // 3. Anti-sniping: sisa waktu 8 detik (< threshold 10) saat bid → +15 detik.
    clock.advance(19000); // T0 + 22000; deadline T0 + 30000 → sisa 8 detik
    expect(runtime.stateManager.getState().remainingSeconds).toBe(8);
    overlayFrom = overlay.events.length;
    const bid4 = await bid('youtube', 'andi_yt', 'Andi YT', '!bid 130k', 130000);
    const extended = await waitForEvent(overlay, 'timer:extended', () => true, {
      from: overlayFrom,
    });
    expect(extended).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 23,
      lastExtendedAt: T0 + 22000,
    });
    expect(bid4).toMatchObject({ currentHighestBid: 130000, remainingSeconds: 23 });
    expect(runtime.stateManager.getState()).toMatchObject({
      currentHighestBid: 130000,
      remainingSeconds: 23,
      lastExtendedAt: T0 + 22000,
    });

    // 4. UNDO BID → pemenang sementara mundur ke bid 120k (twitch).
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:undo_bid')).toEqual({ ok: true });
    const afterUndo = await waitForEvent(
      overlay,
      'state:update',
      (s) => s.currentHighestBid === 120000,
      { from: overlayFrom },
    );
    expect(afterUndo.highestBidder).toEqual({
      username: 'citra_tw',
      displayName: 'Citra',
      platform: 'twitch',
    });
    expect(afterUndo.topBidders.map((b) => [b.username, b.amount])).toEqual([
      ['citra_tw', 120000],
      ['budi_santoso', 110000],
      ['andi_yt', 100000],
    ]);
    expect(afterUndo.remainingSeconds).toBe(23);

    // 5. Manual bid 140k (platform manual, username dari displayName).
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:manual_bid', {
        displayName: 'Budi Tamu',
        amount: 140000,
      }),
    ).toEqual({ ok: true });
    const manualBid = await waitForEvent(
      overlay,
      'bid:accepted',
      (payload) => payload.bid.platform === 'manual',
      { from: overlayFrom },
    );
    expect(manualBid).toMatchObject({
      auctionId: 1,
      isBin: false,
      currentHighestBid: 140000,
      bid: {
        platform: 'manual',
        username: 'budi_tamu',
        displayName: 'Budi Tamu',
        amount: 140000,
        rawMessage: 'manual:140000',
        serverTimestamp: T0 + 22000,
      },
    });
    expect(runtime.stateManager.getState()).toMatchObject({
      currentHighestBid: 140000,
      minNextBid: 150000,
      highestBidder: { username: 'budi_tamu', platform: 'manual' },
    });

    // 6. KICK tiktok/budi_santoso → blacklist + semua bid-nya invalid + update dashboard saja.
    const dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:kick_bidder', {
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'bid iseng',
      }),
    ).toEqual({ ok: true });
    const blacklistUpdate = await waitForEvent(
      dashboard,
      'blacklist:update',
      (payload) => payload.blacklist.length === 1,
      { from: dashFrom },
    );
    expect(blacklistUpdate.blacklist).toEqual([
      {
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'bid iseng',
        createdAt: T0 + 22000,
      },
    ]);
    const afterKick = await waitForEvent(
      overlay,
      'state:update',
      (s) => !s.topBidders.some((b) => b.username === 'budi_santoso'),
      { from: overlayFrom },
    );
    expect(afterKick.topBidders.map((b) => [b.username, b.platform, b.amount])).toEqual([
      ['budi_tamu', 'manual', 140000],
      ['citra_tw', 'twitch', 120000],
      ['andi_yt', 'youtube', 100000],
    ]);
    await delay(50);
    expect(eventsNamed(overlay, 'blacklist:update', overlayFrom)).toEqual([]);

    // 7. SOLD via BIN (keyword BIN dari youtube andi_yt → 500k).
    overlayFrom = overlay.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: 'BIN',
      }),
    ).toEqual({ ok: true });
    const binAccepted = await waitForEvent(overlay, 'bid:accepted', (p) => p.isBin === true, {
      from: overlayFrom,
    });
    expect(binAccepted).toMatchObject({
      auctionId: 1,
      isBin: true,
      currentHighestBid: 500000,
      remainingSeconds: 0,
      bid: {
        platform: 'youtube',
        username: 'andi_yt',
        amount: 500000,
        rawMessage: 'BIN',
        serverTimestamp: T0 + 22000,
      },
    });
    const soldBin = await waitForEvent(overlay, 'auction:sold', (p) => p.reason === 'BIN', {
      from: overlayFrom,
    });
    expect(soldBin).toEqual({
      auctionId: 1,
      itemName: 'Kamera Mirrorless Retro',
      itemDisplayMode: 'text',
      itemImageUrl: null,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      finalPrice: 500000,
      reason: 'BIN',
      endedAt: T0 + 22000,
    });
    // Urutan emit BIN deterministik: state:update → bid:accepted → auction:sold.
    expect(overlay.events.slice(overlayFrom).map((event) => event.name)).toEqual([
      'state:update',
      'bid:accepted',
      'auction:sold',
    ]);
    expect(
      runtime.db
        .prepare(
          'SELECT status, final_price, winner_username, winner_platform, end_reason, ended_at FROM auctions WHERE id = 1',
        )
        .get(),
    ).toEqual({
      status: 'SOLD',
      final_price: 500000,
      winner_username: 'andi_yt',
      winner_platform: 'youtube',
      end_reason: 'BIN',
      ended_at: T0 + 22000,
    });

    // 8. Fallback #2: UNDO bid BIN → pemenang manual budi_tamu 140k, end_reason FALLBACK.
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:undo_bid')).toEqual({ ok: true });
    const fallbackSold = await waitForEvent(
      overlay,
      'auction:sold',
      (payload) => payload.reason === 'FALLBACK',
      { from: overlayFrom },
    );
    expect(fallbackSold).toEqual({
      auctionId: 1,
      itemName: 'Kamera Mirrorless Retro',
      itemDisplayMode: 'text',
      itemImageUrl: null,
      winner: { username: 'budi_tamu', displayName: 'Budi Tamu', platform: 'manual' },
      finalPrice: 140000,
      reason: 'FALLBACK',
      endedAt: T0 + 22000,
    });
    expect(runtime.stateManager.getState()).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 140000,
      highestBidder: { username: 'budi_tamu', displayName: 'Budi Tamu', platform: 'manual' },
      topBidders: [
        { username: 'budi_tamu', platform: 'manual', amount: 140000 },
        { username: 'citra_tw', platform: 'twitch', amount: 120000 },
        { username: 'andi_yt', platform: 'youtube', amount: 100000 },
      ],
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: T0 + 22000,
    });
    // Timer stateManager sudah dibersihkan setelah SOLD/fallback.
    expect(clock.pending.size).toBe(0);

    // 9. Verifikasi baris DB: auctions, bids (is_valid), blacklist.
    expect(runtime.db.prepare('SELECT * FROM auctions').all()).toHaveLength(1);
    expect(runtime.db.prepare('SELECT * FROM auctions WHERE id = 1').get()).toMatchObject({
      id: 1,
      item_name: 'Kamera Mirrorless Retro',
      open_bid: 100000,
      bid_increment: 10000,
      bin_price: 500000,
      duration_seconds: 30,
      status: 'SOLD',
      final_price: 140000,
      winner_username: 'budi_tamu',
      winner_display_name: 'Budi Tamu',
      winner_platform: 'manual',
      end_reason: 'FALLBACK',
      started_at: T0,
      ended_at: T0 + 22000,
    });

    const bidRows = runtime.db
      .prepare(
        'SELECT platform, username, display_name, amount, raw_message, is_valid, server_timestamp FROM bids ORDER BY id',
      )
      .all();
    expect(bidRows).toEqual([
      {
        platform: 'youtube',
        username: 'andi_yt',
        display_name: 'Andi YT',
        amount: 100000,
        raw_message: '!bid 100k',
        is_valid: 1,
        server_timestamp: T0 + 1000,
      },
      {
        platform: 'tiktok',
        username: 'budi_santoso',
        display_name: 'Budi Santoso',
        amount: 110000,
        raw_message: '!bid 110k',
        is_valid: 0,
        server_timestamp: T0 + 2000,
      },
      {
        platform: 'twitch',
        username: 'citra_tw',
        display_name: 'Citra',
        amount: 120000,
        raw_message: '!bid 120k',
        is_valid: 1,
        server_timestamp: T0 + 3000,
      },
      {
        platform: 'youtube',
        username: 'andi_yt',
        display_name: 'Andi YT',
        amount: 130000,
        raw_message: '!bid 130k',
        is_valid: 0,
        server_timestamp: T0 + 22000,
      },
      {
        platform: 'manual',
        username: 'budi_tamu',
        display_name: 'Budi Tamu',
        amount: 140000,
        raw_message: 'manual:140000',
        is_valid: 1,
        server_timestamp: T0 + 22000,
      },
      {
        platform: 'youtube',
        username: 'andi_yt',
        display_name: 'Andi YT',
        amount: 500000,
        raw_message: 'BIN',
        is_valid: 0,
        server_timestamp: T0 + 22000,
      },
    ]);

    expect(
      runtime.db.prepare('SELECT platform, username, reason, created_at FROM blacklist').all(),
    ).toEqual([
      {
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'bid iseng',
        created_at: T0 + 22000,
      },
    ]);

    // 10. Export CSV & riwayat lewat REST.
    const csvRes = await fetch(`${url}/api/auctions/export`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csvRes.headers.get('content-disposition')).toMatch(
      /attachment; filename="multibid-history-\d{8}-\d{6}\.csv"/,
    );
    const csvLines = (await csvRes.text()).split('\n');
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toBe(CSV_HEADER);
    expect(csvLines[1]).toBe(
      `1,Kamera Mirrorless Retro,SOLD,Budi Tamu,budi_tamu,manual,100000,140000,FALLBACK,${new Date(T0).toISOString()},${new Date(T0 + 22000).toISOString()}`,
    );

    const historyRes = await fetch(`${url}/api/auctions/history`);
    expect(historyRes.status).toBe(200);
    const history = await historyRes.json();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      id: 1,
      itemName: 'Kamera Mirrorless Retro',
      status: 'SOLD',
      finalPrice: 140000,
      winnerUsername: 'budi_tamu',
      winnerDisplayName: 'Budi Tamu',
      winnerPlatform: 'manual',
      endReason: 'FALLBACK',
      startedAt: T0,
      endedAt: T0 + 22000,
      bidCount: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// Jalur negatif
// ---------------------------------------------------------------------------

describe('E2E jalur negatif (Fase 6)', () => {
  it('timer habis tanpa bid → CANCELLED (NO_BIDS), snapshot overlay bersih, bid setelah CANCELLED ditolak & tercatat di Live Feed', async () => {
    const { runtime, clock, dashboard, overlay } = await createE2EContext();

    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Keripik Pedas',
        openBid: 50000,
        bidIncrement: 5000,
        durationSeconds: 10,
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });
    expect(clock.pending.size).toBe(1);

    overlayFrom = overlay.events.length;
    clock.advance(10000); // T0 + 10000 → deadline tercapai
    const cancelled = await waitForEvent(
      overlay,
      'auction:cancelled',
      (payload) => payload.reason === 'NO_BIDS',
      { from: overlayFrom },
    );
    expect(cancelled).toEqual({ auctionId: 1, reason: 'NO_BIDS', endedAt: T0 + 10000 });

    await waitFor(
      () =>
        overlay.events
          .slice(overlayFrom)
          .some((event) => event.name === 'state:update' && event.payload.status === 'CANCELLED'),
      { label: 'state CANCELLED overlay' },
    );
    // Snapshot terakhir yang dipakai Overlay: tidak ada pemenang/bid; itemName boleh tersisa,
    // Overlay menyembunyikan seluruh tampilan berdasarkan status CANCELLED (lihat Overlay.test.jsx).
    const overlayUpdates = overlay.events
      .slice(overlayFrom)
      .filter((event) => event.name === 'state:update');
    const lastOverlayState = overlayUpdates.at(-1).payload;
    expect(lastOverlayState).toMatchObject({
      status: 'CANCELLED',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: T0 + 10000,
    });
    // Urutan emit timer habis: state:update (CANCELLED) → auction:cancelled.
    expect(overlay.events.slice(overlayFrom).map((event) => event.name).slice(-2)).toEqual([
      'state:update',
      'auction:cancelled',
    ]);
    expect(clock.pending.size).toBe(0);

    expect(
      runtime.db
        .prepare(
          'SELECT status, final_price, winner_username, winner_display_name, winner_platform, end_reason, ended_at FROM auctions WHERE id = 1',
        )
        .get(),
    ).toEqual({
      status: 'CANCELLED',
      final_price: null,
      winner_username: null,
      winner_display_name: null,
      winner_platform: null,
      end_reason: 'NO_BIDS',
      ended_at: T0 + 10000,
    });
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids').get().total).toBe(0);

    // Bid setelah CANCELLED → bid:rejected (AUCTION_NOT_LIVE) hanya ke dashboard (Live Feed).
    const dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        message: '!bid 60k',
      }),
    ).toEqual({ ok: true });
    const rejected = await waitForEvent(
      dashboard,
      'bid:rejected',
      (payload) => payload.reason === 'AUCTION_NOT_LIVE',
      { from: dashFrom },
    );
    expect(rejected).toEqual({
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '!bid 60k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0 + 10000,
    });
    await delay(50);
    expect(eventsNamed(overlay, 'bid:rejected', overlayFrom)).toEqual([]);
    expect(eventsNamed(overlay, 'bid:accepted', overlayFrom)).toEqual([]);
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids').get().total).toBe(0);
  });

  it('STOP tanpa bid → CANCELLED (HOST_STOP), timer dibersihkan, bid setelah CANCELLED ditolak', async () => {
    const { runtime, clock, dashboard, overlay } = await createE2EContext();

    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Sepatu Lari',
        openBid: 100000,
        bidIncrement: 10000,
        durationSeconds: 60,
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });
    expect(clock.pending.size).toBe(1);

    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    const cancelled = await waitForEvent(
      overlay,
      'auction:cancelled',
      (payload) => payload.reason === 'HOST_STOP',
      { from: overlayFrom },
    );
    expect(cancelled).toEqual({ auctionId: 1, reason: 'HOST_STOP', endedAt: T0 });
    await waitFor(
      () =>
        overlay.events
          .slice(overlayFrom)
          .some((event) => event.name === 'state:update' && event.payload.status === 'CANCELLED'),
      { label: 'state CANCELLED overlay' },
    );
    expect(clock.pending.size).toBe(0);
    expect(
      runtime.db
        .prepare(
          'SELECT status, final_price, winner_username, end_reason, ended_at FROM auctions WHERE id = 1',
        )
        .get(),
    ).toEqual({
      status: 'CANCELLED',
      final_price: null,
      winner_username: null,
      end_reason: 'HOST_STOP',
      ended_at: T0,
    });

    const dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: '!bid 100k',
      }),
    ).toEqual({ ok: true });
    const rejected = await waitForEvent(
      dashboard,
      'bid:rejected',
      (payload) => payload.reason === 'AUCTION_NOT_LIVE',
      { from: dashFrom },
    );
    expect(rejected).toMatchObject({
      platform: 'youtube',
      username: 'andi_yt',
      message: '!bid 100k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0,
    });
    await delay(50);
    expect(eventsNamed(overlay, 'bid:rejected', overlayFrom)).toEqual([]);
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids').get().total).toBe(0);

    // Memajukan waktu setelah CANCELLED tidak memicu timer/tick baru.
    clock.advance(120000);
    await delay(20);
    expect(eventsNamed(overlay, 'timer:tick', overlayFrom)).toEqual([]);
    expect(runtime.stateManager.getState().status).toBe('CANCELLED');
  });

  it('bid saat PAUSED dan setelah SOLD ditolak (AUCTION_NOT_LIVE), tercatat di Live Feed, tanpa baris bid baru', async () => {
    const { runtime, clock, dashboard, overlay } = await createE2EContext();

    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Jam Tangan',
        openBid: 100000,
        bidIncrement: 10000,
        durationSeconds: 60,
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });

    let dashFrom = dashboard.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: '!bid 100k',
      }),
    ).toEqual({ ok: true });
    await waitForEvent(dashboard, 'bid:accepted', (p) => p.bid.username === 'andi_yt', {
      from: dashFrom,
    });

    // PAUSE: timer dibekukan/dibersihkan; bid ditolak.
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:pause')).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'PAUSED', {
      from: overlayFrom,
    });
    expect(clock.pending.size).toBe(0);
    const pausedRemaining = runtime.stateManager.getState().remainingSeconds;
    clock.advance(5000);
    expect(runtime.stateManager.getState().remainingSeconds).toBe(pausedRemaining);
    expect(eventsNamed(overlay, 'timer:tick', overlayFrom)).toEqual([]);

    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        message: '!bid 120k',
      }),
    ).toEqual({ ok: true });
    const rejectedPaused = await waitForEvent(
      dashboard,
      'bid:rejected',
      (payload) => payload.reason === 'AUCTION_NOT_LIVE',
      { from: dashFrom },
    );
    expect(rejectedPaused).toMatchObject({
      platform: 'tiktok',
      username: 'budi_santoso',
      message: '!bid 120k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0 + 5000,
    });
    await delay(50);
    expect(eventsNamed(overlay, 'bid:rejected', overlayFrom)).toEqual([]);
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids').get().total).toBe(1);

    // RESUME lalu STOP dengan bid → SOLD (HOST_STOP).
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:resume')).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });
    expect(clock.pending.size).toBe(1);
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    const sold = await waitForEvent(overlay, 'auction:sold', (p) => p.reason === 'HOST_STOP', {
      from: overlayFrom,
    });
    expect(sold).toMatchObject({
      auctionId: 1,
      finalPrice: 100000,
      reason: 'HOST_STOP',
      endedAt: T0 + 5000,
      winner: { username: 'andi_yt', platform: 'youtube' },
    });
    expect(clock.pending.size).toBe(0);

    // Bid setelah SOLD → ditolak & tercatat di Live Feed dashboard.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await sendChat(dashboard, {
        platform: 'twitch',
        username: 'citra_tw',
        displayName: 'Citra',
        message: '!bid 130k',
      }),
    ).toEqual({ ok: true });
    const rejectedSold = await waitForEvent(
      dashboard,
      'bid:rejected',
      (payload) => payload.reason === 'AUCTION_NOT_LIVE',
      { from: dashFrom },
    );
    expect(rejectedSold).toMatchObject({
      platform: 'twitch',
      username: 'citra_tw',
      message: '!bid 130k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0 + 5000,
    });
    await delay(50);
    expect(eventsNamed(overlay, 'bid:rejected', overlayFrom)).toEqual([]);
    expect(eventsNamed(overlay, 'bid:accepted', overlayFrom)).toEqual([]);
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids').get().total).toBe(1);
    expect(runtime.db.prepare('SELECT COUNT(*) AS total FROM bids WHERE is_valid = 1').get().total).toBe(1);
    expect(
      runtime.db
        .prepare(
          'SELECT status, final_price, winner_username, winner_platform, end_reason, ended_at FROM auctions WHERE id = 1',
        )
        .get(),
    ).toEqual({
      status: 'SOLD',
      final_price: 100000,
      winner_username: 'andi_yt',
      winner_platform: 'youtube',
      end_reason: 'HOST_STOP',
      ended_at: T0 + 5000,
    });
  });

  it('mid-auction currency switch: past SOLD auction keeps original currency snapshot while active auction adopts new currency', async () => {
    const { clock, url, dashboard, overlay } = await createE2EContext();

    // Auction 1 runs & sells under default Rp currency snapshot.
    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Item Pertama',
        openBid: 100000,
        bidIncrement: 10000,
        durationSeconds: 30,
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', { from: overlayFrom });
    expect(
      await sendChat(dashboard, {
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: '!bid 100k',
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'bid:accepted', (p) => p.currentHighestBid === 100000, {
      from: overlayFrom,
    });
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    await waitForEvent(overlay, 'auction:sold', (p) => p.auctionId === 1, { from: overlayFrom });

    // Auction 2 starts with default Rp, then switches currency mid-auction to USD.
    clock.advance(5000);
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        itemName: 'Item Kedua',
        openBid: 50,
        bidIncrement: 5,
        durationSeconds: 30,
        plainNumberMultiplier: 1,
      }),
    ).toEqual({ ok: true });
    const auction2Live = await waitForEvent(
      overlay,
      'state:update',
      (s) => s.auctionId === 2 && s.status === 'LIVE',
      { from: overlayFrom },
    );
    expect(auction2Live.currency).toEqual({
      type: 'text',
      value: 'Rp',
      position: 'prefix',
      thousandSeparator: '.',
    });

    const usdCurrency = {
      type: 'text',
      value: 'USD',
      position: 'prefix',
      thousandSeparator: ',',
    };
    const updateAck = await emitAck(dashboard.socket, 'settings:update', {
      currency: usdCurrency,
    });
    expect(updateAck.ok).toBe(true);
    expect(updateAck.settings.currency).toEqual(usdCurrency);
    await waitForEvent(overlay, 'settings:update', (s) => s.currency.value === 'USD', {
      from: overlayFrom,
    });
    await waitForEvent(
      overlay,
      'state:update',
      (s) => s.auctionId === 2 && s.currency?.value === 'USD',
      { from: overlayFrom },
    );

    expect(
      await sendChat(dashboard, {
        platform: 'twitch',
        username: 'citra_tw',
        displayName: 'Citra',
        message: '!bid 50',
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'bid:accepted', (p) => p.auctionId === 2, { from: overlayFrom });
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    await waitForEvent(overlay, 'auction:sold', (p) => p.auctionId === 2, { from: overlayFrom });

    const historyRes = await fetch(`${url}/api/auctions/history`);
    expect(historyRes.status).toBe(200);
    const history = await historyRes.json();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      id: 2,
      itemName: 'Item Kedua',
      status: 'SOLD',
      currency: usdCurrency,
    });
    expect(history[1]).toMatchObject({
      id: 1,
      itemName: 'Item Pertama',
      status: 'SOLD',
      currency: {
        type: 'text',
        value: 'Rp',
        position: 'prefix',
        thousandSeparator: '.',
      },
    });

    const csvRes = await fetch(`${url}/api/auctions/export`);
    expect(csvRes.status).toBe(200);
    const lines = (await csvRes.text()).split('\n');
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines[0].split(',')).toHaveLength(11);
    expect(lines[1]).toContain(',Item Kedua,SOLD,Citra,citra_tw,twitch,50,50,HOST_STOP,');
    expect(lines[2]).toContain(',Item Pertama,SOLD,Andi YT,andi_yt,youtube,100000,100000,HOST_STOP,');
  });
});
