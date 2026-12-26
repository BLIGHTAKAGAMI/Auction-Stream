import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { io as ioClient } from 'socket.io-client';
import { createDatabase } from '../src/db/index.js';
import { createRepository } from '../src/db/repository.js';
import { createStateManager, StateError } from '../src/engine/stateManager.js';
import { AggregatorError, BaseAggregator } from '../src/aggregators/base.js';
import {
  ACK_ERROR_CODES,
  ConnectorError,
  ConnectorRegistry,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_STATIC_DIR,
  SOCKET_ROOMS,
  createMultiBidServer,
  createRuntime,
  resolveCorsOrigin,
  resolveServerConfig,
  startServer,
  toAckError,
} from '../src/index.js';

const T0 = 1_700_000_000_000;
const SILENT_LOGGER = { error() {}, warn() {}, log() {} };

const START_PAYLOAD = {
  itemName: 'Mechanical Keyboard Custom 65%',
  openBid: 100000,
  bidIncrement: 10000,
  durationSeconds: 20,
  binPrice: 500000,
};

const SERVER_EVENTS = [
  'state:update',
  'bid:accepted',
  'bid:rejected',
  'timer:tick',
  'timer:extended',
  'auction:sold',
  'auction:cancelled',
  'connector:status',
  'blacklist:update',
];

// ---------------------------------------------------------------------------
// Helper umum
// ---------------------------------------------------------------------------

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 2500, interval = 5, label = 'kondisi' } = {}) {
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

/** Timer manual untuk stateManager; Socket.io/HTTP tetap memakai timer nyata. */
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
    set(next) {
      clock = next;
    },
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

class FakeAggregator extends BaseAggregator {
  constructor({
    platform = 'youtube',
    now = () => T0,
    random = () => 'abc',
    connectMode = 'success',
    disconnectMode = 'success',
  } = {}) {
    super({ platform, now, random });
    this.connectCalls = [];
    this.disconnectCalls = 0;
    this.connectMode = connectMode;
    this.disconnectMode = disconnectMode;
    this.connectDeferred = null;
    this.disconnectDeferred = null;
  }

  async connect(targetId) {
    this.connectCalls.push(targetId);
    this._markConnecting(targetId);
    if (this.connectMode === 'pending') {
      this.connectDeferred = createDeferred();
      return this.connectDeferred.promise;
    }
    if (this.connectMode === 'reject') throw new Error('403 Forbidden');
    this._markConnected();
  }

  async disconnect() {
    this.disconnectCalls += 1;
    if (this.disconnectMode === 'pending') {
      this.disconnectDeferred = createDeferred();
      return this.disconnectDeferred.promise;
    }
    if (this.disconnectMode === 'reject') throw new Error('Gagal memutus koneksi');
    this._markDisconnected();
  }
}

async function connectTestClient(url, auth) {
  const socket = ioClient(url, {
    auth,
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

function waitForEvent(client, name, predicate = () => true, { from = 0, timeout = 2500 } = {}) {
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
    const timer = setTimeout(() => reject(new Error(`Timeout ack ${event}`)), 2500);
    socket.emit(event, ...args, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

async function createTestContext({
  connectors = {},
  env,
  hostKey,
  corsOrigin,
  mediaStorage,
  localUploadDir,
  startedAt = T0 - 5000,
  logger = SILENT_LOGGER,
  onClose,
  staticDir,
} = {}) {
  const db = createDatabase({ dbPath: ':memory:' });
  const repo = createRepository(db);
  const clock = createManualClock(T0);
  const stateManager = createStateManager({
    repository: repo,
    now: clock.now,
    timers: clock.timers,
  });
  const server = createMultiBidServer({
    repository: repo,
    stateManager,
    connectors,
    env,
    hostKey,
    corsOrigin,
    mediaStorage,
    localUploadDir,
    now: clock.now,
    startedAt,
    logger,
    onClose,
    staticDir,
  });
  const address = await server.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;

  registerCleanup(async () => {
    await server.close();
    try {
      db.close();
    } catch {
      // Mungkin sudah ditutup oleh test.
    }
  });

  return { db, repo, clock, stateManager, server, url, port: address.port };
}

// ---------------------------------------------------------------------------
// toAckError
// ---------------------------------------------------------------------------

describe('toAckError', () => {
  it('memetakan seluruh kode error domain ke ack { ok:false, error:{ code, message } }', () => {
    const cases = [
      new StateError('INVALID_PAYLOAD', 'payload salah'),
      new StateError('INVALID_STATE', 'state salah'),
      new StateError('NO_BID_TO_UNDO', 'tidak ada bid'),
      new StateError('UNAUTHORIZED', 'ditolak'),
      new ConnectorError('CONNECTOR_ERROR', 'konektor belum tersedia'),
      new AggregatorError('payload simulator salah'),
    ];

    for (const error of cases) {
      const ack = toAckError(error, SILENT_LOGGER);
      expect(ack).toEqual({
        ok: false,
        error: { code: error.code, message: error.message },
      });
      expect(ACK_ERROR_CODES[error.code]).toBe(error.code);
    }
  });

  it('error dengan code INTERNAL_ERROR dipertahankan & dicatat ke logger', () => {
    const logger = { error: vi.fn() };
    const ack = toAckError(new StateError('INTERNAL_ERROR', 'rusak internal'), logger);
    expect(ack).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'rusak internal' },
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('error tak dikenal / code asing → INTERNAL_ERROR generik tanpa membocorkan pesan', () => {
    const logger = { error: vi.fn() };
    for (const error of [
      new Error('rahasia database'),
      { code: 'KODE_ASING', message: 'pesan asing' },
      'string error',
      null,
      undefined,
    ]) {
      const ack = toAckError(error, logger);
      expect(ack).toEqual({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan internal pada server' },
      });
    }
    expect(logger.error).toHaveBeenCalledTimes(5);
  });

  it('pesan kosong pada error domain diganti pesan default', () => {
    const ack = toAckError(new StateError('INVALID_STATE', '   '), SILENT_LOGGER);
    expect(ack).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: 'Permintaan tidak dapat diproses' },
    });
  });
});

// ---------------------------------------------------------------------------
// resolveServerConfig
// ---------------------------------------------------------------------------

describe('resolveServerConfig', () => {
  it('default HOST 127.0.0.1 & PORT 3000', () => {
    expect(DEFAULT_HOST).toBe('127.0.0.1');
    expect(DEFAULT_PORT).toBe(3000);
    expect(resolveServerConfig({})).toEqual({ host: '127.0.0.1', port: 3000 });
    expect(resolveServerConfig({ HOST: '   ', PORT: '  ' })).toEqual({
      host: '127.0.0.1',
      port: 3000,
    });
  });

  it('menerima HOST & PORT kustom termasuk port 0 (ephemeral)', () => {
    expect(resolveServerConfig({ HOST: ' 0.0.0.0 ', PORT: '8080' })).toEqual({
      host: '0.0.0.0',
      port: 8080,
    });
    expect(resolveServerConfig({ PORT: '0' })).toEqual({ host: '127.0.0.1', port: 0 });
    expect(resolveServerConfig({ PORT: ' 65535 ' })).toEqual({
      host: '127.0.0.1',
      port: 65535,
    });
  });

  it.each(['abc', '-1', '65536', '1.5', '3000abc', 'NaN', 'Infinity', '0x10'])(
    'PORT tidak valid "%s" → melempar Error',
    (port) => {
      expect(() => resolveServerConfig({ PORT: port })).toThrow(/PORT tidak valid/);
    },
  );
});

describe('resolveCorsOrigin', () => {
  it('returns * when unset, empty, or * and array of trimmed origins when comma-separated', () => {
    expect(resolveCorsOrigin(undefined)).toBe('*');
    expect(resolveCorsOrigin(null)).toBe('*');
    expect(resolveCorsOrigin('')).toBe('*');
    expect(resolveCorsOrigin('   ')).toBe('*');
    expect(resolveCorsOrigin('*')).toBe('*');
    expect(resolveCorsOrigin(' * ')).toBe('*');
    expect(resolveCorsOrigin(' , , ')).toBe('*');
    expect(
      resolveCorsOrigin(' https://app.vercel.app , https://preview.vercel.app , '),
    ).toEqual(['https://app.vercel.app', 'https://preview.vercel.app']);
  });
});

// ---------------------------------------------------------------------------
// ConnectorRegistry
// ---------------------------------------------------------------------------

describe('ConnectorRegistry', () => {
  it('default tiga platform DISCONNECTED; snapshot health tanpa field platform', () => {
    const registry = new ConnectorRegistry();
    expect(registry.getSnapshot()).toEqual({
      youtube: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
      tiktok: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
      twitch: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
    });
    expect(registry.getStatus('youtube')).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(registry.has('youtube')).toBe(false);
    expect(registry.getAggregator('youtube')).toBeNull();
  });

  it('register memakai status awal aggregator & meneruskan event status (tanpa duplikat)', () => {
    const youtube = new FakeAggregator({ platform: 'youtube' });
    const tiktok = new FakeAggregator({ platform: 'tiktok' });
    tiktok._markConnected(); // status awal non-default

    const registry = new ConnectorRegistry({ connectors: { youtube, tiktok, zoom: youtube } });
    expect(registry.has('youtube')).toBe(true);
    expect(registry.has('tiktok')).toBe(true);
    expect(registry.has('zoom')).toBe(false);
    expect(registry.getSnapshot().tiktok).toEqual({
      enabled: true,
      status: 'CONNECTED',
      targetId: null,
      error: null,
    });

    const statuses = [];
    registry.on('status', (status) => statuses.push(status));

    youtube._markConnecting('channel-1');
    youtube._markConnected();
    youtube._markConnected(); // duplikat → tidak emit
    youtube._markError(new Error('Timeout'));
    youtube._markDisconnected();

    expect(statuses).toEqual([
      {
        platform: 'youtube',
        enabled: true,
        status: 'CONNECTING',
        targetId: 'channel-1',
        error: null,
      },
      {
        platform: 'youtube',
        enabled: true,
        status: 'CONNECTED',
        targetId: 'channel-1',
        error: null,
      },
      {
        platform: 'youtube',
        enabled: true,
        status: 'ERROR',
        targetId: 'channel-1',
        error: 'Timeout',
      },
      {
        platform: 'youtube',
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      },
    ]);
    expect(registry.getSnapshot().youtube).toEqual({
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
  });

  it('toggle memvalidasi payload dengan INVALID_PAYLOAD', () => {
    const registry = new ConnectorRegistry({ connectors: { youtube: new FakeAggregator() } });
    const invalidPayloads = [
      undefined,
      null,
      [],
      'youtube',
      {},
      { platform: 'zoom', enabled: true, targetId: 'x' },
      { platform: 'youtube', enabled: 'true', targetId: 'x' },
      { platform: 'youtube', enabled: 1, targetId: 'x' },
      { platform: 'youtube', enabled: true },
      { platform: 'youtube', enabled: true, targetId: '' },
      { platform: 'youtube', enabled: true, targetId: '   ' },
      { platform: 'youtube', enabled: true, targetId: 123 },
    ];

    for (const payload of invalidPayloads) {
      let thrown;
      try {
        registry.toggle(payload);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConnectorError);
      expect(thrown.code).toBe('INVALID_PAYLOAD');
    }
  });

  it('toggle untuk konektor yang belum terdaftar → CONNECTOR_ERROR', () => {
    const registry = new ConnectorRegistry({ connectors: { youtube: new FakeAggregator() } });
    for (const payload of [
      { platform: 'twitch', enabled: true, targetId: 'channel' },
      { platform: 'twitch', enabled: false },
    ]) {
      let thrown;
      try {
        registry.toggle(payload);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConnectorError);
      expect(thrown.code).toBe('CONNECTOR_ERROR');
    }
  });

  it('toggle enabled:true memanggil connect(targetId) tanpa menunggu selesai', async () => {
    const youtube = new FakeAggregator({ platform: 'youtube', connectMode: 'pending' });
    const registry = new ConnectorRegistry({ connectors: { youtube } });
    const statuses = [];
    registry.on('status', (status) => statuses.push(status));

    const result = registry.toggle({
      platform: ' YouTube ',
      enabled: true,
      targetId: '  dQw4w9WgXcQ  ',
    });
    expect(result).toEqual({ ok: true });
    expect(youtube.connectCalls).toEqual(['dQw4w9WgXcQ']);
    expect(registry.getStatus('youtube')).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTING',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });

    youtube._markConnected();
    youtube.connectDeferred.resolve();
    await delay(0);

    expect(registry.getStatus('youtube')).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTED',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });
    expect(statuses.map((status) => status.status)).toEqual(['CONNECTING', 'CONNECTED']);
  });

  it('connect gagal (reject / sync throw) → status ERROR dengan pesan error', async () => {
    const youtube = new FakeAggregator({ platform: 'youtube', connectMode: 'reject' });
    const tiktok = new FakeAggregator({ platform: 'tiktok' });
    tiktok.connect = () => {
      throw new Error('Koneksi langsung gagal');
    };
    const registry = new ConnectorRegistry({ connectors: { youtube, tiktok } });
    const statuses = [];
    registry.on('status', (status) => statuses.push(status));

    expect(registry.toggle({ platform: 'youtube', enabled: true, targetId: 'chan' })).toEqual({
      ok: true,
    });
    await waitFor(() => registry.getStatus('youtube').status === 'ERROR', {
      label: 'status ERROR youtube',
    });
    expect(registry.getStatus('youtube')).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'ERROR',
      targetId: 'chan',
      error: '403 Forbidden',
    });

    expect(registry.toggle({ platform: 'tiktok', enabled: true, targetId: 'chan-2' })).toEqual({
      ok: true,
    });
    expect(registry.getStatus('tiktok')).toEqual({
      platform: 'tiktok',
      enabled: true,
      status: 'ERROR',
      targetId: 'chan-2',
      error: 'Koneksi langsung gagal',
    });

    expect(statuses.map((status) => `${status.platform}:${status.status}`)).toEqual([
      'youtube:CONNECTING',
      'youtube:ERROR',
      'tiktok:ERROR',
    ]);
  });

  it('toggle enabled:false memanggil disconnect dan berakhir DISCONNECTED (termasuk saat reject)', async () => {
    const youtube = new FakeAggregator({ platform: 'youtube' });
    const tiktok = new FakeAggregator({ platform: 'tiktok', disconnectMode: 'reject' });
    const registry = new ConnectorRegistry({ connectors: { youtube, tiktok } });

    registry.toggle({ platform: 'youtube', enabled: true, targetId: 'chan' });
    await waitFor(() => registry.getStatus('youtube').status === 'CONNECTED');
    expect(registry.toggle({ platform: 'youtube', enabled: false, targetId: 'diabaikan' })).toEqual({
      ok: true,
    });
    await waitFor(() => registry.getStatus('youtube').status === 'DISCONNECTED');
    expect(youtube.disconnectCalls).toBe(1);
    expect(registry.getStatus('youtube')).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });

    registry.toggle({ platform: 'tiktok', enabled: true, targetId: 'chan-2' });
    await waitFor(() => registry.getStatus('tiktok').status === 'CONNECTED');
    registry.toggle({ platform: 'tiktok', enabled: false });
    await waitFor(() => registry.getStatus('tiktok').status === 'DISCONNECTED');
    expect(tiktok.disconnectCalls).toBe(1);
    expect(registry.getStatus('tiktok').status).toBe('DISCONNECTED');
  });

  it('shutdown memutus semua konektor, melepas listener, dan mengosongkan registry', async () => {
    const youtube = new FakeAggregator({ platform: 'youtube' });
    const tiktok = new FakeAggregator({ platform: 'tiktok' });
    const registry = new ConnectorRegistry({ connectors: { youtube, tiktok } });
    const statuses = [];
    registry.on('status', (status) => statuses.push(status));

    await registry.shutdown();

    expect(youtube.disconnectCalls).toBe(1);
    expect(tiktok.disconnectCalls).toBe(1);
    expect(registry.has('youtube')).toBe(false);
    expect(registry.getSnapshot().youtube.status).toBe('DISCONNECTED');

    // Listener sudah dilepas: perubahan status aggregator tidak lagi diteruskan.
    youtube._markConnected();
    expect(statuses).toEqual([]);
    expect(registry.listenerCount('status')).toBe(0);

    await expect(registry.shutdown()).resolves.toBeUndefined();
  });

  it('register ulang platform yang sama melepas listener aggregator lama', () => {
    const first = new FakeAggregator({ platform: 'youtube' });
    const second = new FakeAggregator({ platform: 'youtube' });
    const registry = new ConnectorRegistry({ connectors: { youtube: first } });
    const statuses = [];
    registry.on('status', (status) => statuses.push(status));

    registry.register('youtube', second);
    first._markConnected();
    expect(statuses).toEqual([]);
    expect(registry.getAggregator('youtube')).toBe(second);

    second._markConnected();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({ platform: 'youtube', status: 'CONNECTED' });
  });
});

// ---------------------------------------------------------------------------
// Integrasi Socket.io + HTTP (loopback ephemeral)
// ---------------------------------------------------------------------------

async function setupDefault({ connectors, ...options } = {}) {
  const youtube = new FakeAggregator({ platform: 'youtube' });
  const tiktok = new FakeAggregator({ platform: 'tiktok' });
  const ctx = await createTestContext({
    connectors: connectors ?? { youtube, tiktok },
    ...options,
  });
  const dashboard = await connectTestClient(ctx.url, { role: 'dashboard' });
  const overlay = await connectTestClient(ctx.url, { role: 'overlay' });
  return { ...ctx, youtube, tiktok, dashboard, overlay };
}

describe('createMultiBidServer — koneksi & room Socket.io', () => {
  it('dashboard menerima state:update, settings:update, 3 connector:status, blacklist:update; overlay menerima state:update & settings:update', async () => {
    const ctx = await setupDefault();

    const dashState = await waitForEvent(ctx.dashboard, 'state:update');
    expect(dashState).toEqual(ctx.stateManager.getState());
    expect(dashState.status).toBe('IDLE');

    const overlayState = await waitForEvent(ctx.overlay, 'state:update');
    expect(overlayState).toEqual(dashState);

    const dashSettings = await waitForEvent(ctx.dashboard, 'settings:update');
    const overlaySettings = await waitForEvent(ctx.overlay, 'settings:update');
    expect(dashSettings.currency).toEqual({
      type: 'text',
      value: 'Rp',
      position: 'prefix',
      thousandSeparator: '.',
    });
    expect(overlaySettings).toEqual(dashSettings);

    await waitFor(() => eventsNamed(ctx.dashboard, 'blacklist:update').length === 1, {
      label: 'blacklist:update awal dashboard',
    });
    expect(ctx.dashboard.events.map((event) => event.name)).toEqual([
      'state:update',
      'settings:update',
      'connector:status',
      'connector:status',
      'connector:status',
      'blacklist:update',
    ]);
    expect(eventsNamed(ctx.dashboard, 'connector:status')).toEqual([
      {
        platform: 'youtube',
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      },
      {
        platform: 'tiktok',
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      },
      {
        platform: 'twitch',
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      },
    ]);
    expect(eventsNamed(ctx.dashboard, 'blacklist:update')).toEqual([{ blacklist: [] }]);

    await delay(80);
    expect(ctx.overlay.events.map((event) => event.name)).toEqual([
      'state:update',
      'settings:update',
    ]);
    expect(eventsNamed(ctx.overlay, 'connector:status')).toEqual([]);
    expect(eventsNamed(ctx.overlay, 'blacklist:update')).toEqual([]);
  });

  it('role default dashboard; auth.role overlay (case-insensitive) hanya masuk room overlay', async () => {
    const ctx = await createTestContext();

    const noAuth = await connectTestClient(ctx.url);
    const hostRole = await connectTestClient(ctx.url, { role: 'host' });
    const numericRole = await connectTestClient(ctx.url, { role: 123 });
    const overlayUpper = await connectTestClient(ctx.url, { role: ' OVERLAY ' });
    const overlayLower = await connectTestClient(ctx.url, { role: 'overlay' });

    for (const client of [noAuth, hostRole, numericRole]) {
      await waitForEvent(client, 'blacklist:update');
      expect(eventsNamed(client, 'connector:status')).toHaveLength(3);
      expect(eventsNamed(client, 'state:update')).toHaveLength(1);
      expect(eventsNamed(client, 'settings:update')).toHaveLength(1);
    }

    for (const client of [overlayUpper, overlayLower]) {
      await waitForEvent(client, 'state:update');
      await waitForEvent(client, 'settings:update');
    }
    await delay(80);
    for (const client of [overlayUpper, overlayLower]) {
      expect(client.events.map((event) => event.name)).toEqual([
        'state:update',
        'settings:update',
      ]);
    }
  });

  it('rejects dashboard socket connection without valid hostKey when HOST_KEY is set', async () => {
    const ctx = await createTestContext({ hostKey: 'super-secret-host-key' });

    await expect(connectTestClient(ctx.url, { role: 'dashboard' })).rejects.toThrow(
      'UNAUTHORIZED',
    );
    await expect(connectTestClient(ctx.url)).rejects.toThrow('UNAUTHORIZED');
    await expect(
      connectTestClient(ctx.url, { role: 'dashboard', hostKey: 'wrong-key' }),
    ).rejects.toThrow('UNAUTHORIZED');

    const dashboard = await connectTestClient(ctx.url, {
      role: 'dashboard',
      hostKey: 'super-secret-host-key',
    });
    await waitForEvent(dashboard, 'blacklist:update');
    expect(eventsNamed(dashboard, 'settings:update')).toHaveLength(1);

    // Unauthenticated REST calls to protected endpoints return 401
    for (const [method, endpoint, body] of [
      ['GET', '/api/blacklist'],
      ['POST', '/api/blacklist', JSON.stringify({ platform: 'tiktok', username: 'spam' })],
      ['DELETE', '/api/blacklist/tiktok/spam'],
      ['PUT', '/api/settings', JSON.stringify({ language: 'en' })],
      ['POST', '/api/uploads'],
    ]) {
      const res = await httpJson(`${ctx.url}${endpoint}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body,
      });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('allows overlay socket without hostKey and blocks overlay from emitting auction:stop and settings:update with UNAUTHORIZED', async () => {
    const ctx = await createTestContext({ hostKey: 'super-secret-host-key' });
    const dashboard = await connectTestClient(ctx.url, {
      role: 'dashboard',
      hostKey: 'super-secret-host-key',
    });
    const overlay = await connectTestClient(ctx.url, { role: 'overlay' });
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'settings:update');

    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');

    const blockedEvents = [
      ['auction:start', START_PAYLOAD],
      ['auction:pause'],
      ['auction:resume'],
      ['auction:stop'],
      ['auction:reset_timer', { durationSeconds: 30 }],
      ['auction:undo_bid'],
      ['auction:kick_bidder', { platform: 'tiktok', username: 'andi' }],
      ['auction:manual_bid', { displayName: 'Host', amount: 150000 }],
      ['connector:toggle', { platform: 'youtube', enabled: true, targetId: 'vid' }],
      ['simulator:send', { message: '!bid 150k' }],
      ['settings:update', { language: 'en' }],
    ];

    for (const [event, payload] of blockedEvents) {
      const ack =
        payload === undefined
          ? await emitAck(overlay.socket, event)
          : await emitAck(overlay.socket, event, payload);
      expect(ack).toEqual({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: expect.any(String) },
      });
    }

    expect(ctx.stateManager.getState().status).toBe('LIVE');
    expect((await ctx.repo.getSettings()).language).toBe('id');
  });

  it('accepts dashboard settings:update, broadcasts to both dashboard and overlay, and syncs live auction currency', async () => {
    const ctx = await createTestContext();
    const dashboard = await connectTestClient(ctx.url, { role: 'dashboard' });
    const overlay = await connectTestClient(ctx.url, { role: 'overlay' });

    // Immediate emit right after connect should never be dropped.
    const immediateAck = await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD);
    expect(immediateAck).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'settings:update');

    const invalidAck = await emitAck(dashboard.socket, 'settings:update', {
      language: 'jp',
    });
    expect(invalidAck).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });

    const dashFrom = dashboard.events.length;
    const overlayFrom = overlay.events.length;
    const ack = await emitAck(dashboard.socket, 'settings:update', {
      language: 'en',
      currency: {
        type: 'text',
        value: 'USD',
        position: 'prefix',
        thousandSeparator: ',',
      },
      overlay: { position: 'top', compact: true },
    });
    expect(ack.ok).toBe(true);
    expect(ack.settings).toMatchObject({
      language: 'en',
      currency: {
        type: 'text',
        value: 'USD',
        position: 'prefix',
        thousandSeparator: ',',
      },
      overlay: { position: 'top', compact: true },
      updatedAt: T0,
    });

    const dashSettings = await waitForEvent(
      dashboard,
      'settings:update',
      (s) => s.currency.value === 'USD',
      { from: dashFrom },
    );
    const overlaySettings = await waitForEvent(
      overlay,
      'settings:update',
      (s) => s.currency.value === 'USD',
      { from: overlayFrom },
    );
    expect(dashSettings).toEqual(ack.settings);
    expect(overlaySettings).toEqual(ack.settings);

    const syncedState = await waitForEvent(
      overlay,
      'state:update',
      (s) => s.currency?.value === 'USD',
      { from: overlayFrom },
    );
    expect(syncedState.currency).toEqual({
      type: 'text',
      value: 'USD',
      position: 'prefix',
      thousandSeparator: ',',
    });
    const storedAuction = await ctx.repo.getAuctionById(syncedState.auctionId);
    expect(storedAuction.currency).toEqual(syncedState.currency);

    // PUT /api/settings also broadcasts settings:update and syncs active currency.
    const restFrom = overlay.events.length;
    const putRes = await httpJson(`${ctx.url}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currency: { type: 'emoji', value: '💎', position: 'suffix', thousandSeparator: '.' },
      }),
    });
    expect(putRes.status).toBe(200);
    await waitForEvent(overlay, 'settings:update', (s) => s.currency.value === '💎', {
      from: restFrom,
    });
    await waitForEvent(overlay, 'state:update', (s) => s.currency?.value === '💎', {
      from: restFrom,
    });
  });

  it('serves CORS headers for whitelisted comma-separated CORS_ORIGIN and rejects disallowed origins', async () => {
    const ctx = await createTestContext({
      corsOrigin: ' https://app.vercel.app , https://preview.vercel.app ',
    });

    const allowed1 = await httpJson(`${ctx.url}/api/health`, {
      headers: { Origin: 'https://app.vercel.app' },
    });
    expect(allowed1.status).toBe(200);
    expect(allowed1.headers.get('access-control-allow-origin')).toBe('https://app.vercel.app');

    const allowed2 = await httpJson(`${ctx.url}/api/health`, {
      headers: { Origin: 'https://preview.vercel.app' },
    });
    expect(allowed2.status).toBe(200);
    expect(allowed2.headers.get('access-control-allow-origin')).toBe('https://preview.vercel.app');

    const denied = await httpJson(`${ctx.url}/api/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();

    const noOrigin = await httpJson(`${ctx.url}/api/health`);
    expect(noOrigin.status).toBe(200);
  });

  it('serves /uploads files with X-Content-Type-Options: nosniff', async () => {
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-uploads-'));
    const staticDir = createStaticFixture({ 'index.html': STATIC_INDEX_HTML });
    registerCleanup(() => fs.rmSync(uploadDir, { recursive: true, force: true }));

    const ctx = await createTestContext({
      env: {},
      localUploadDir: uploadDir,
      staticDir,
      hostKey: 'upload-secret',
    });

    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    const form = new FormData();
    form.append('kind', 'item');
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'test.png');

    const uploaded = await httpJson(`${ctx.url}/api/uploads`, {
      method: 'POST',
      headers: { 'x-host-key': 'upload-secret' },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.url).toMatch(/^\/uploads\/item\/.+\.png$/);

    const fetched = await fetch(`${ctx.url}${uploaded.body.url}`);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await fetched.arrayBuffer())).toEqual(pngBytes);

    // Missing file under /uploads returns 404 JSON rather than SPA index.html.
    const missing = await httpJson(`${ctx.url}/uploads/missing`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('serves JSON health response on GET / when static frontend is not configured', async () => {
    const ctx = await createTestContext({ staticDir: null });
    const res = await httpJson(`${ctx.url}/`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      service: 'multibid-live-server',
      status: 'ok',
      health: '/api/health',
    });
  });

  it('createMultiBidServer menolak tanpa repository/stateManager', () => {
    expect(() => createMultiBidServer({})).toThrow(/repository/);
    expect(() => createMultiBidServer({ repository: {} })).toThrow(/stateManager/);
  });
});

describe('createMultiBidServer — aksi auction:* & ack', () => {
  it('memetakan error validasi ke INVALID_PAYLOAD / INVALID_STATE / NO_BID_TO_UNDO', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');
    const dashFrom = dashboard.events.length;
    const overlayFrom = overlay.events.length;

    expect(await emitAck(dashboard.socket, 'auction:start', { itemName: '' })).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:start')).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:pause')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:resume')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:reset_timer', { durationSeconds: 10 })).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(await emitAck(dashboard.socket, 'auction:undo_bid')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(
      await emitAck(dashboard.socket, 'auction:kick_bidder', {
        platform: 'tiktok',
        username: 'andi_yt',
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(
      await emitAck(dashboard.socket, 'auction:manual_bid', {
        displayName: 'Budi',
        amount: 100000,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });

    await delay(50);
    expect(dashboard.events.slice(dashFrom)).toEqual([]);
    expect(overlay.events.slice(overlayFrom)).toEqual([]);
    expect(ctx.stateManager.getState().status).toBe('IDLE');
  });

  it('alur lengkap start → pause → resume → reset_timer → manual_bid → undo → kick → stop', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay, clock } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    let dashFrom = dashboard.events.length;
    let overlayFrom = overlay.events.length;

    // start
    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    const liveState = await waitForEvent(dashboard, 'state:update', (s) => s.status === 'LIVE', {
      from: dashFrom,
    });
    expect(liveState).toMatchObject({
      status: 'LIVE',
      itemName: START_PAYLOAD.itemName,
      openBid: 100000,
      bidIncrement: 10000,
      binPrice: 500000,
      durationSeconds: 20,
      currentHighestBid: null,
      minNextBid: 100000,
      remainingSeconds: 20,
      startedAt: T0,
    });
    expect(
      await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', { from: overlayFrom }),
    ).toEqual(liveState);

    // start lagi saat LIVE → INVALID_STATE
    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });

    // pause
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:pause')).toEqual({ ok: true });
    const pausedState = await waitForEvent(dashboard, 'state:update', (s) => s.status === 'PAUSED', {
      from: dashFrom,
    });
    expect(pausedState.remainingSeconds).toBe(20);
    expect(
      await waitForEvent(overlay, 'state:update', (s) => s.status === 'PAUSED', {
        from: overlayFrom,
      }),
    ).toEqual(pausedState);

    // pause lagi → INVALID_STATE
    expect(await emitAck(dashboard.socket, 'auction:pause')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });

    // resume
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:resume')).toEqual({ ok: true });
    const resumedState = await waitForEvent(dashboard, 'state:update', (s) => s.status === 'LIVE', {
      from: dashFrom,
    });
    expect(resumedState.remainingSeconds).toBe(20);
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', { from: overlayFrom });

    // reset_timer invalid → INVALID_PAYLOAD
    expect(await emitAck(dashboard.socket, 'auction:reset_timer', { durationSeconds: 0 })).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });

    // reset_timer valid
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:reset_timer', { durationSeconds: 30 })).toEqual({
      ok: true,
    });
    const resetState = await waitForEvent(dashboard, 'state:update', (s) => s.remainingSeconds === 30, {
      from: dashFrom,
    });
    expect(resetState.durationSeconds).toBe(20); // durasi awal tidak berubah
    await waitForEvent(overlay, 'state:update', (s) => s.remainingSeconds === 30, {
      from: overlayFrom,
    });

    // manual_bid invalid → INVALID_PAYLOAD
    expect(
      await emitAck(dashboard.socket, 'auction:manual_bid', { displayName: '', amount: 100000 }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });
    expect(
      await emitAck(dashboard.socket, 'auction:manual_bid', {
        displayName: 'Budi Manual',
        amount: 50000,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });

    // manual_bid valid
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:manual_bid', {
        displayName: 'Budi Manual',
        amount: 100000,
      }),
    ).toEqual({ ok: true });
    const manualAccepted = await waitForEvent(dashboard, 'bid:accepted', () => true, {
      from: dashFrom,
    });
    expect(manualAccepted).toMatchObject({
      auctionId: liveState.auctionId,
      isBin: false,
      currentHighestBid: 100000,
      bid: {
        platform: 'manual',
        username: 'budi_manual',
        displayName: 'Budi Manual',
        amount: 100000,
        rawMessage: 'manual:100000',
        serverTimestamp: T0,
      },
    });
    await waitForEvent(overlay, 'bid:accepted', (p) => p.bid.username === 'budi_manual', {
      from: overlayFrom,
    });
    expect(ctx.stateManager.getState().highestBidder).toEqual({
      username: 'budi_manual',
      displayName: 'Budi Manual',
      platform: 'manual',
    });

    // undo_bid → kembali tanpa bid
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:undo_bid')).toEqual({ ok: true });
    const undoneState = await waitForEvent(
      dashboard,
      'state:update',
      (s) => s.currentHighestBid === null,
      { from: dashFrom },
    );
    expect(undoneState.highestBidder).toBeNull();
    await waitForEvent(overlay, 'state:update', (s) => s.currentHighestBid === null, {
      from: overlayFrom,
    });

    // undo lagi → NO_BID_TO_UNDO
    expect(await emitAck(dashboard.socket, 'auction:undo_bid')).toEqual({
      ok: false,
      error: { code: 'NO_BID_TO_UNDO', message: expect.any(String) },
    });

    // kick_bidder invalid → INVALID_PAYLOAD
    expect(
      await emitAck(dashboard.socket, 'auction:kick_bidder', {
        platform: 'zoom',
        username: 'andi_yt',
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });
    expect(
      await emitAck(dashboard.socket, 'auction:kick_bidder', {
        platform: 'tiktok',
        username: '@@',
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });

    // kick_bidder valid → blacklist:update hanya dashboard
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:kick_bidder', {
        platform: ' TikTok ',
        username: '@Andi_YT',
        reason: '  spam  ',
      }),
    ).toEqual({ ok: true });
    const blacklistUpdate = await waitForEvent(dashboard, 'blacklist:update', () => true, {
      from: dashFrom,
    });
    expect(blacklistUpdate).toEqual({
      blacklist: [
        {
          id: 1,
          platform: 'tiktok',
          username: 'andi_yt',
          reason: 'spam',
          createdAt: T0,
        },
      ],
    });
    await waitForEvent(overlay, 'state:update', () => true, { from: overlayFrom });
    await delay(50);
    expect(eventsNamed(overlay, 'blacklist:update', overlayFrom)).toEqual([]);

    // stop tanpa bid → CANCELLED HOST_STOP
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    const cancelled = await waitForEvent(dashboard, 'auction:cancelled', () => true, {
      from: dashFrom,
    });
    expect(cancelled).toEqual({
      auctionId: liveState.auctionId,
      reason: 'HOST_STOP',
      endedAt: T0,
    });
    await waitForEvent(overlay, 'auction:cancelled', () => true, { from: overlayFrom });
    expect(ctx.stateManager.getState().status).toBe('CANCELLED');

    // stop lagi → INVALID_STATE
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: expect.any(String) },
    });
    expect(clock.pending.size).toBe(0);
  });

  it('ack opsional & payload-as-ack (emit tanpa payload) tetap diproses', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');

    // pause dengan callback sebagai argumen kedua (tanpa payload)
    expect(await emitAck(dashboard.socket, 'auction:pause')).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'PAUSED');

    // resume tanpa ack sama sekali
    dashboard.socket.emit('auction:resume');
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');

    // reset_timer tanpa payload: callback dianggap ack, durasi default dipakai
    expect(await emitAck(dashboard.socket, 'auction:reset_timer')).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.remainingSeconds === 20);

    // stop tanpa ack
    dashboard.socket.emit('auction:stop');
    await waitForEvent(overlay, 'auction:cancelled', (p) => p.reason === 'HOST_STOP');
    expect(ctx.stateManager.getState().status).toBe('CANCELLED');
  });
});

describe('createMultiBidServer — routing broadcast event', () => {
  it('chat: bid ditolak hanya dashboard; bid diterima, state, timer:extended, sold ke semua', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    const startPayload = {
      ...START_PAYLOAD,
      durationSeconds: 5,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    };
    expect(await emitAck(dashboard.socket, 'auction:start', startPayload)).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');

    // Pesan bukan bid → diabaikan tanpa event.
    let dashFrom = dashboard.events.length;
    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: 'halo semua, mantap!',
        platform: 'youtube',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
      }),
    ).toEqual({ ok: true });
    await delay(60);
    expect(dashboard.events.slice(dashFrom)).toEqual([]);
    expect(overlay.events.slice(overlayFrom)).toEqual([]);

    // Bid di bawah minimum → bid:rejected hanya dashboard.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 50k',
        platform: 'tiktok',
        username: '@Andi_YT',
        displayName: 'Andi YT',
      }),
    ).toEqual({ ok: true });
    const rejected = await waitForEvent(dashboard, 'bid:rejected', () => true, { from: dashFrom });
    expect(rejected).toEqual({
      platform: 'tiktok',
      username: 'andi_yt',
      displayName: 'Andi YT',
      message: '!bid 50k',
      reason: 'BID_TOO_LOW',
      serverTimestamp: T0,
    });
    await delay(60);
    expect(overlay.events.slice(overlayFrom)).toEqual([]);

    // Bid valid → state:update, bid:accepted, timer:extended ke semua (urutan deterministik).
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 100k',
        platform: 'youtube',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
      }),
    ).toEqual({ ok: true });
    const accepted = await waitForEvent(dashboard, 'bid:accepted', () => true, { from: dashFrom });
    expect(accepted).toMatchObject({
      isBin: false,
      currentHighestBid: 100000,
      remainingSeconds: 20,
      bid: {
        platform: 'youtube',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 100000,
        rawMessage: '!bid 100k',
        serverTimestamp: T0,
      },
    });
    const extended = await waitForEvent(dashboard, 'timer:extended', () => true, {
      from: dashFrom,
    });
    expect(extended).toEqual({
      auctionId: accepted.auctionId,
      addedSeconds: 15,
      remainingSeconds: 20,
      lastExtendedAt: T0,
    });
    await waitForEvent(overlay, 'timer:extended', () => true, { from: overlayFrom });
    expect(dashboard.events.slice(dashFrom).map((event) => event.name)).toEqual([
      'state:update',
      'bid:accepted',
      'timer:extended',
    ]);
    expect(overlay.events.slice(overlayFrom).map((event) => event.name)).toEqual([
      'state:update',
      'bid:accepted',
      'timer:extended',
    ]);

    // BIN → state:update, bid:accepted (isBin), auction:sold ke semua.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: 'BIN',
        platform: 'tiktok',
        username: 'citra_tw',
        displayName: 'Citra',
      }),
    ).toEqual({ ok: true });
    const sold = await waitForEvent(dashboard, 'auction:sold', () => true, { from: dashFrom });
    expect(sold).toEqual({
      auctionId: accepted.auctionId,
      itemName: START_PAYLOAD.itemName,
      itemDisplayMode: 'text',
      itemImageUrl: null,
      winner: { username: 'citra_tw', displayName: 'Citra', platform: 'tiktok' },
      finalPrice: 500000,
      reason: 'BIN',
      endedAt: T0,
    });
    await waitForEvent(overlay, 'auction:sold', () => true, { from: overlayFrom });
    expect(dashboard.events.slice(dashFrom).map((event) => event.name)).toEqual([
      'state:update',
      'bid:accepted',
      'auction:sold',
    ]);
    expect(overlay.events.slice(overlayFrom).map((event) => event.name)).toEqual([
      'state:update',
      'bid:accepted',
      'auction:sold',
    ]);
    expect(eventsNamed(overlay, 'bid:rejected')).toEqual([]);
    expect(eventsNamed(overlay, 'blacklist:update')).toEqual([]);
    expect(eventsNamed(overlay, 'connector:status')).toEqual([]);
  });

  it('timer:tick, auction:cancelled (NO_BIDS), dan auction:sold (TIMER) diteruskan ke semua', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay, clock } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    // Lelang tanpa bid → CANCELLED NO_BIDS setelah 2 detik.
    let dashFrom = dashboard.events.length;
    let overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', { ...START_PAYLOAD, durationSeconds: 2 }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', { from: overlayFrom });

    clock.advance(2000);
    const cancelled = await waitForEvent(dashboard, 'auction:cancelled', () => true, {
      from: dashFrom,
    });
    expect(cancelled).toMatchObject({ reason: 'NO_BIDS', endedAt: T0 + 2000 });
    await waitForEvent(overlay, 'auction:cancelled', () => true, { from: overlayFrom });
    expect(dashboard.events.slice(dashFrom).map((event) => event.name)).toEqual([
      'state:update',
      'timer:tick',
      'state:update',
      'auction:cancelled',
    ]);
    expect(overlay.events.slice(overlayFrom).map((event) => event.name)).toEqual([
      'state:update',
      'timer:tick',
      'state:update',
      'auction:cancelled',
    ]);
    expect(eventsNamed(dashboard, 'timer:tick', dashFrom)).toEqual([
      { auctionId: cancelled.auctionId, remainingSeconds: 1, status: 'LIVE' },
    ]);

    // Lelang dengan bid → SOLD TIMER setelah 2 detik.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'auction:start', {
        ...START_PAYLOAD,
        durationSeconds: 2,
        antiSnipeThresholdSec: 0,
        antiSnipeExtendSec: 0,
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', { from: overlayFrom });
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 100k',
        platform: 'youtube',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
      }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'bid:accepted', () => true, { from: overlayFrom });

    clock.advance(2000);
    const sold = await waitForEvent(dashboard, 'auction:sold', () => true, { from: dashFrom });
    expect(sold).toMatchObject({
      reason: 'TIMER',
      finalPrice: 100000,
      winner: { username: 'budi_santoso', platform: 'youtube' },
      endedAt: T0 + 4000,
    });
    await waitForEvent(overlay, 'auction:sold', () => true, { from: overlayFrom });
    expect(dashboard.events.slice(dashFrom).map((event) => event.name)).toEqual([
      'state:update',
      'state:update',
      'bid:accepted',
      'timer:tick',
      'state:update',
      'auction:sold',
    ]);
    expect(overlay.events.slice(overlayFrom).map((event) => event.name)).toEqual([
      'state:update',
      'state:update',
      'bid:accepted',
      'timer:tick',
      'state:update',
      'auction:sold',
    ]);
  });
});

async function httpJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, headers: response.headers, text, body };
}

function postJson(url, payload) {
  return httpJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('createMultiBidServer — connector:toggle & pipeline chat', () => {
  it('connector:toggle: validasi, CONNECTOR_ERROR, connect asinkron, ERROR, disconnect, health', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay, youtube, tiktok } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    youtube.connectMode = 'pending';
    tiktok.connectMode = 'reject';
    const dashFrom = dashboard.events.length;
    const overlayFrom = overlay.events.length;

    const invalidPayloads = [
      { platform: 'zoom', enabled: true, targetId: 'x' },
      { platform: 'youtube', enabled: 'true', targetId: 'x' },
      { platform: 'youtube', enabled: true },
      { platform: 'youtube', enabled: true, targetId: '   ' },
      { platform: 'youtube', enabled: true, targetId: 123 },
    ];
    for (const payload of invalidPayloads) {
      expect(await emitAck(dashboard.socket, 'connector:toggle', payload)).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      });
    }
    expect(await emitAck(dashboard.socket, 'connector:toggle')).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    });

    // Konektor twitch belum terdaftar di Phase 3.
    for (const payload of [
      { platform: 'twitch', enabled: true, targetId: 'channel' },
      { platform: 'twitch', enabled: false },
    ]) {
      expect(await emitAck(dashboard.socket, 'connector:toggle', payload)).toEqual({
        ok: false,
        error: { code: 'CONNECTOR_ERROR', message: expect.any(String) },
      });
    }

    // youtube: connect masih pending → ack langsung ok, status CONNECTING.
    expect(
      await emitAck(dashboard.socket, 'connector:toggle', {
        platform: ' YouTube ',
        enabled: true,
        targetId: '  dQw4w9WgXcQ  ',
      }),
    ).toEqual({ ok: true });
    expect(youtube.connectCalls).toEqual(['dQw4w9WgXcQ']);
    expect(youtube.connectDeferred).not.toBeNull();

    const connecting = await waitForEvent(
      dashboard,
      'connector:status',
      (status) => status.platform === 'youtube' && status.status === 'CONNECTING',
      { from: dashFrom },
    );
    expect(connecting).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTING',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });
    let health = await httpJson(`${ctx.url}/api/health`);
    expect(health.body.connectors.youtube).toEqual({
      enabled: true,
      status: 'CONNECTING',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });

    youtube._markConnected();
    youtube.connectDeferred.resolve();
    const connected = await waitForEvent(
      dashboard,
      'connector:status',
      (status) => status.platform === 'youtube' && status.status === 'CONNECTED',
      { from: dashFrom },
    );
    expect(connected).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTED',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });
    health = await httpJson(`${ctx.url}/api/health`);
    expect(health.body.connectors.youtube).toEqual({
      enabled: true,
      status: 'CONNECTED',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });

    // tiktok: connect reject → status ERROR dengan pesan error.
    expect(
      await emitAck(dashboard.socket, 'connector:toggle', {
        platform: 'tiktok',
        enabled: true,
        targetId: 'chan-tt',
      }),
    ).toEqual({ ok: true });
    const errorStatus = await waitForEvent(
      dashboard,
      'connector:status',
      (status) => status.platform === 'tiktok' && status.status === 'ERROR',
      { from: dashFrom },
    );
    expect(errorStatus).toEqual({
      platform: 'tiktok',
      enabled: true,
      status: 'ERROR',
      targetId: 'chan-tt',
      error: '403 Forbidden',
    });
    health = await httpJson(`${ctx.url}/api/health`);
    expect(health.body.connectors.tiktok).toEqual({
      enabled: true,
      status: 'ERROR',
      targetId: 'chan-tt',
      error: '403 Forbidden',
    });

    // youtube: disconnect → DISCONNECTED.
    expect(
      await emitAck(dashboard.socket, 'connector:toggle', { platform: 'youtube', enabled: false }),
    ).toEqual({ ok: true });
    const disconnected = await waitForEvent(
      dashboard,
      'connector:status',
      (status) => status.platform === 'youtube' && status.status === 'DISCONNECTED',
      { from: dashFrom },
    );
    expect(disconnected).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(youtube.disconnectCalls).toBe(1);
    health = await httpJson(`${ctx.url}/api/health`);
    expect(health.body.connectors.youtube).toEqual({
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });

    await delay(60);
    expect(eventsNamed(overlay, 'connector:status', overlayFrom)).toEqual([]);
  });

  it('pesan aggregator masuk pipeline chat yang sama; error pesan tidak menjatuhkan server', async () => {
    const logger = { error: vi.fn(), warn() {}, log() {} };
    const ctx = await setupDefault({ logger });
    const { dashboard, overlay, youtube, tiktok } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');
    let dashFrom = dashboard.events.length;
    let overlayFrom = overlay.events.length;

    youtube._emitMessage({
      username: '@Andi_YT',
      displayName: 'Andi YT',
      message: '!bid 100k',
    });
    const accepted = await waitForEvent(overlay, 'bid:accepted', () => true, {
      from: overlayFrom,
    });
    expect(accepted.bid).toMatchObject({
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
      amount: 100000,
      rawMessage: '!bid 100k',
      serverTimestamp: T0,
    });
    await waitForEvent(dashboard, 'bid:accepted', () => true, { from: dashFrom });

    // Pesan rusak dari aggregator → dicatat, tidak ada event, server tetap hidup.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    youtube.emit('message', { platform: 'youtube', username: '', message: '!bid 200k' });
    await waitFor(() => logger.error.mock.calls.length === 1, {
      label: 'logger.error untuk pesan aggregator invalid',
    });
    await delay(50);
    expect(dashboard.events.slice(dashFrom)).toEqual([]);
    expect(overlay.events.slice(overlayFrom)).toEqual([]);

    // Aggregator lain tetap dapat mengirim bid valid.
    tiktok._emitMessage({
      username: 'citra_tw',
      displayName: 'Citra',
      message: '!bid 110k',
    });
    const accepted2 = await waitForEvent(
      overlay,
      'bid:accepted',
      (payload) => payload.bid.username === 'citra_tw',
      { from: overlayFrom },
    );
    expect(accepted2.bid).toMatchObject({
      platform: 'tiktok',
      username: 'citra_tw',
      amount: 110000,
    });
  });

  it('simulator:send memvalidasi payload, mengacak field kosong, dan meneruskan error pipeline ke ack', async () => {
    const logger = { error: vi.fn(), warn() {}, log() {} };
    const ctx = await setupDefault({ logger });
    const { dashboard, overlay } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE');
    const overlayFrom = overlay.events.length;

    const invalidPayloads = [
      undefined,
      null,
      [],
      {},
      { message: '' },
      { message: '   ' },
      { message: 123 },
      { message: '!bid 100k', platform: 'zoom' },
      { message: '!bid 100k', platform: 123 },
      { message: '!bid 100k', username: 123 },
      { message: '!bid 100k', username: '@@' },
      { message: '!bid 100k', displayName: 123 },
    ];
    for (const payload of invalidPayloads) {
      expect(await emitAck(dashboard.socket, 'simulator:send', payload)).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      });
    }

    // Field eksplisit dinormalisasi.
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 100k',
        platform: ' TikTok ',
        username: '@@Budi_Santoso',
        displayName: ' Budi Santoso ',
      }),
    ).toEqual({ ok: true });
    const accepted = await waitForEvent(overlay, 'bid:accepted', () => true, {
      from: overlayFrom,
    });
    expect(accepted.bid).toMatchObject({
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      amount: 100000,
      rawMessage: '!bid 100k',
      serverTimestamp: T0,
    });

    // Hanya message → platform/username/displayName diacak.
    expect(
      await emitAck(dashboard.socket, 'simulator:send', { message: '!bid 110k' }),
    ).toEqual({ ok: true });
    const accepted2 = await waitForEvent(
      overlay,
      'bid:accepted',
      (payload) => payload.bid.amount === 110000,
      { from: overlayFrom },
    );
    expect(['youtube', 'tiktok', 'twitch']).toContain(accepted2.bid.platform);
    expect(accepted2.bid.username).toMatch(/^[a-z0-9_]+$/);
    expect(accepted2.bid.displayName.length).toBeGreaterThan(0);

    // Error pipeline diteruskan ke ack (bukan ditelan).
    const originalProcess = ctx.stateManager.processChatMessage;
    ctx.stateManager.processChatMessage = () => {
      throw new StateError('INVALID_STATE', 'Pipeline sedang sibuk');
    };
    expect(
      await emitAck(dashboard.socket, 'simulator:send', { message: '!bid 120k' }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: 'Pipeline sedang sibuk' },
    });

    ctx.stateManager.processChatMessage = () => {
      throw new Error('rahasia boom');
    };
    expect(
      await emitAck(dashboard.socket, 'simulator:send', { message: '!bid 120k' }),
    ).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan internal pada server' },
    });
    expect(logger.error).toHaveBeenCalled();

    ctx.stateManager.processChatMessage = originalProcess;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', { message: '!bid 120k' }),
    ).toEqual({ ok: true });
    const accepted3 = await waitForEvent(
      overlay,
      'bid:accepted',
      (payload) => payload.bid.amount === 120000,
      { from: overlayFrom },
    );
    expect(accepted3.bid.amount).toBe(120000);
  });
});

describe('createMultiBidServer — REST & lifecycle', () => {
  it('REST /api: health, blacklist CRUD + broadcast dashboard, history, export CSV, error JSON', async () => {
    const ctx = await setupDefault();
    const { dashboard, overlay, clock } = ctx;
    await waitForEvent(dashboard, 'blacklist:update');
    await waitForEvent(overlay, 'state:update');

    // health + CORS
    let health = await httpJson(`${ctx.url}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get('access-control-allow-origin')).toBe('*');
    expect(health.headers.get('content-type')).toContain('application/json');
    expect(health.body).toEqual({
      status: 'ok',
      timestamp: T0,
      uptimeSeconds: 5,
      connectors: {
        youtube: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
        tiktok: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
        twitch: { enabled: false, status: 'DISCONNECTED', targetId: null, error: null },
      },
    });
    clock.advance(2500);
    health = await httpJson(`${ctx.url}/api/health`);
    expect(health.body.timestamp).toBe(T0 + 2500);
    expect(health.body.uptimeSeconds).toBe(7);

    // POST blacklist → 201 + broadcast hanya dashboard
    let dashFrom = dashboard.events.length;
    let overlayFrom = overlay.events.length;
    const created = await postJson(`${ctx.url}/api/blacklist`, {
      platform: ' TikTok ',
      username: '@Budi_Santoso',
      reason: '  spam  ',
    });
    expect(created.status).toBe(201);
    const entry = {
      id: 1,
      platform: 'tiktok',
      username: 'budi_santoso',
      reason: 'spam',
      createdAt: T0 + 2500,
    };
    expect(created.body).toEqual(entry);
    const update1 = await waitForEvent(dashboard, 'blacklist:update', () => true, {
      from: dashFrom,
    });
    expect(update1).toEqual({ blacklist: [entry] });
    await delay(50);
    expect(eventsNamed(overlay, 'blacklist:update', overlayFrom)).toEqual([]);

    const list = await httpJson(`${ctx.url}/api/blacklist`);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ blacklist: [entry] });

    // duplikat → 409 tanpa broadcast
    dashFrom = dashboard.events.length;
    const duplicate = await postJson(`${ctx.url}/api/blacklist`, {
      platform: 'tiktok',
      username: '@BUDI_SANTOSO',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual({
      error: { code: 'BLACKLIST_DUPLICATE', message: expect.any(String) },
    });
    await delay(50);
    expect(eventsNamed(dashboard, 'blacklist:update', dashFrom)).toEqual([]);

    // payload invalid & JSON rusak → 400 format seragam
    const invalid = await postJson(`${ctx.url}/api/blacklist`, {
      platform: 'zoom',
      username: 'budi',
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_PAYLOAD');
    const malformed = await httpJson(`${ctx.url}/api/blacklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"platform":',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({
      error: { code: 'INVALID_PAYLOAD', message: 'Body JSON tidak valid' },
    });

    // route tidak dikenal → 404 JSON seragam
    const unknownApi = await httpJson(`${ctx.url}/api/tidak-ada`);
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.body.error.code).toBe('NOT_FOUND');
    const unknownRoot = await httpJson(`${ctx.url}/bukan-api`);
    expect(unknownRoot.status).toBe(404);
    expect(unknownRoot.body.error.code).toBe('NOT_FOUND');

    // Blacklist via REST memengaruhi pipeline chat (ditolak hanya dashboard).
    expect(
      await emitAck(dashboard.socket, 'auction:start', { ...START_PAYLOAD, durationSeconds: 60 }),
    ).toEqual({ ok: true });
    await waitForEvent(overlay, 'state:update', (s) => s.status === 'LIVE', {
      from: overlayFrom,
    });
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 100k',
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
      }),
    ).toEqual({ ok: true });
    const rejected = await waitForEvent(dashboard, 'bid:rejected', () => true, {
      from: dashFrom,
    });
    expect(rejected).toMatchObject({
      platform: 'tiktok',
      username: 'budi_santoso',
      reason: 'BLACKLISTED',
    });
    await delay(50);
    expect(eventsNamed(overlay, 'bid:rejected', overlayFrom)).toEqual([]);

    // DELETE → 200 + broadcast dashboard; hapus lagi → 404
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    const removed = await httpJson(`${ctx.url}/api/blacklist/tiktok/@Budi_Santoso`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true });
    const update2 = await waitForEvent(dashboard, 'blacklist:update', () => true, {
      from: dashFrom,
    });
    expect(update2).toEqual({ blacklist: [] });
    await delay(50);
    expect(eventsNamed(overlay, 'blacklist:update', overlayFrom)).toEqual([]);
    const notFound = await httpJson(`${ctx.url}/api/blacklist/tiktok/budi_santoso`, {
      method: 'DELETE',
    });
    expect(notFound.status).toBe(404);
    expect(notFound.body.error.code).toBe('NOT_FOUND');

    // Setelah dihapus, bid yang sama diterima.
    dashFrom = dashboard.events.length;
    overlayFrom = overlay.events.length;
    expect(
      await emitAck(dashboard.socket, 'simulator:send', {
        message: '!bid 100k',
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
      }),
    ).toEqual({ ok: true });
    const accepted = await waitForEvent(overlay, 'bid:accepted', () => true, {
      from: overlayFrom,
    });
    expect(accepted.bid).toMatchObject({
      platform: 'tiktok',
      username: 'budi_santoso',
      amount: 100000,
    });

    // stop → SOLD HOST_STOP, lalu cek history & export CSV.
    expect(await emitAck(dashboard.socket, 'auction:stop')).toEqual({ ok: true });
    await waitForEvent(overlay, 'auction:sold', () => true, { from: overlayFrom });

    const history = await httpJson(`${ctx.url}/api/auctions/history?limit=1&offset=0`);
    expect(history.status).toBe(200);
    expect(history.body).toHaveLength(1);
    expect(history.body[0]).toMatchObject({
      itemName: START_PAYLOAD.itemName,
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      winnerDisplayName: 'Budi Santoso',
      winnerPlatform: 'tiktok',
      endReason: 'HOST_STOP',
      bidCount: 1,
    });
    const badHistory = await httpJson(`${ctx.url}/api/auctions/history?limit=0`);
    expect(badHistory.status).toBe(400);
    expect(badHistory.body.error.code).toBe('INVALID_PAYLOAD');

    const exported = await httpJson(`${ctx.url}/api/auctions/export`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(exported.headers.get('content-disposition')).toMatch(
      /^attachment; filename="multibid-history-\d{8}-\d{6}\.csv"$/,
    );
    const lines = exported.text.split('\n');
    expect(lines[0]).toBe(
      'ID,Nama Item,Status,Pemenang,Username Pemenang,Platform,Harga Awal,Harga Akhir,Alasan Selesai,Waktu Mulai,Waktu Selesai',
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(
      'Mechanical Keyboard Custom 65%,SOLD,Budi Santoso,budi_santoso,tiktok,100000,100000,HOST_STOP,',
    );
    expect(exported.text.endsWith('\n')).toBe(false);
  });

  it('close membersihkan timer, listener, konektor, socket, dan resource; idempoten', async () => {
    const youtube = new FakeAggregator({ platform: 'youtube' });
    const tiktok = new FakeAggregator({ platform: 'tiktok' });
    let resourceClosed = false;
    const onClose = vi.fn(async () => {
      await delay(10);
      resourceClosed = true;
    });
    const ctx = await createTestContext({ connectors: { youtube, tiktok }, onClose });
    const dashboard = await connectTestClient(ctx.url, { role: 'dashboard' });
    await waitForEvent(dashboard, 'blacklist:update');

    expect(await emitAck(dashboard.socket, 'auction:start', START_PAYLOAD)).toEqual({ ok: true });
    await waitForEvent(dashboard, 'state:update', (s) => s.status === 'LIVE');
    expect(ctx.clock.pending.size).toBeGreaterThan(0);

    const disconnected = new Promise((resolve) => dashboard.socket.once('disconnect', resolve));
    const p1 = ctx.server.close();
    const p2 = ctx.server.close();
    expect(p2).toBe(p1);
    await p1;
    await Promise.race([
      disconnected,
      delay(1500).then(() => {
        throw new Error('Client tidak menerima event disconnect');
      }),
    ]);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(resourceClosed).toBe(true);
    expect(youtube.disconnectCalls).toBe(1);
    expect(tiktok.disconnectCalls).toBe(1);
    expect(ctx.clock.pending.size).toBe(0);
    for (const event of SERVER_EVENTS) {
      expect(ctx.stateManager.listenerCount(event)).toBe(0);
    }
    expect(ctx.server.registry.has('youtube')).toBe(false);
    expect(ctx.server.registry.has('tiktok')).toBe(false);
    expect(dashboard.socket.connected).toBe(false);
    await expect(fetch(`${ctx.url}/api/health`)).rejects.toThrow();

    await expect(ctx.server.close()).resolves.toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('createRuntime & startServer', () => {
  function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-server-test-'));
    registerCleanup(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('createRuntime memulihkan lelang LIVE/PAUSED stale → CANCELLED SERVER_RESTART dan menutup DB saat close', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'runtime.db');

    const seedDb = createDatabase({ dbPath });
    const seedRepo = createRepository(seedDb);
    const live = await seedRepo.createAuction({ ...START_PAYLOAD, startedAt: T0 });
    const paused = await seedRepo.createAuction({
      ...START_PAYLOAD,
      itemName: 'Item Paused',
      startedAt: T0 + 1000,
    });
    await seedRepo.updateAuctionStatus(paused.id, 'PAUSED');
    const sold = await seedRepo.createAuction({
      ...START_PAYLOAD,
      itemName: 'Item Sold',
      startedAt: T0 + 2000,
    });
    await seedRepo.insertBid({
      auctionId: sold.id,
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      amount: 100000,
      rawMessage: '!bid 100k',
      serverTimestamp: T0 + 2500,
    });
    await seedRepo.finalizeAuction(sold.id, {
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      winnerDisplayName: 'Budi Santoso',
      winnerPlatform: 'tiktok',
      endReason: 'TIMER',
      endedAt: T0 + 3000,
    });
    seedDb.close();

    const recoveryTime = T0 + 100000;
    const runtime = await createRuntime({ dbPath, now: () => recoveryTime, logger: SILENT_LOGGER });
    registerCleanup(async () => {
      await runtime.close();
    });

    expect(runtime.recovered).toBe(2);
    expect(runtime.stateManager.getState().status).toBe('IDLE');

    const history = await runtime.repository.getHistory({ limit: null });
    const byId = new Map(history.map((auction) => [auction.id, auction]));
    expect(byId.get(live.id)).toMatchObject({
      status: 'CANCELLED',
      endReason: 'SERVER_RESTART',
      endedAt: recoveryTime,
      finalPrice: null,
      winnerUsername: null,
      winnerDisplayName: null,
      winnerPlatform: null,
    });
    expect(byId.get(paused.id)).toMatchObject({
      status: 'CANCELLED',
      endReason: 'SERVER_RESTART',
      endedAt: recoveryTime,
    });
    expect(byId.get(sold.id)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      endReason: 'TIMER',
      endedAt: T0 + 3000,
    });

    const address = await runtime.listen(0, '127.0.0.1');
    const health = await httpJson(`http://127.0.0.1:${address.port}/api/health`);
    expect(health.status).toBe(200);
    expect(health.body.timestamp).toBe(recoveryTime);
    expect(health.body.uptimeSeconds).toBe(0);
    expect(health.body.connectors.youtube.status).toBe('DISCONNECTED');

    await runtime.close();
    expect(runtime.db.open).toBe(false);
    await expect(runtime.close()).resolves.toBeUndefined();

    // Hasil recovery tersimpan permanen di file DB.
    const reopened = createDatabase({ dbPath });
    const reopenedRepo = createRepository(reopened);
    expect(await reopenedRepo.getAuctionById(live.id)).toMatchObject({
      status: 'CANCELLED',
      endReason: 'SERVER_RESTART',
      endedAt: recoveryTime,
    });
    expect((await reopenedRepo.getAuctionById(paused.id)).status).toBe('CANCELLED');
    expect((await reopenedRepo.getAuctionById(sold.id)).status).toBe('SOLD');
    reopened.close();
  });

  it('createRuntime menerima database yang diinjeksi dan menutupnya saat close', async () => {
    const db = createDatabase({ dbPath: ':memory:' });
    const runtime = await createRuntime({ database: db, now: () => T0, logger: SILENT_LOGGER });
    expect(runtime.recovered).toBe(0);
    expect(runtime.db).toBe(db);
    expect(runtime.stateManager.getState().status).toBe('IDLE');

    await runtime.close();
    expect(db.open).toBe(false);
  });

  it('createRuntime menutup DB bila inisialisasi gagal (mis. recovery error)', async () => {
    const db = createDatabase({ dbPath: ':memory:' });
    await expect(
      createRuntime({ database: db, now: () => -1, logger: SILENT_LOGGER }),
    ).rejects.toThrow();
    expect(db.open).toBe(false);
  });

  it('startServer memakai env HOST/PORT, listen ephemeral, dan menutup DB saat close', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'start.db');
    const started = await startServer({
      env: { HOST: '127.0.0.1', PORT: '0' },
      dbPath,
      now: () => T0,
      logger: SILENT_LOGGER,
    });
    registerCleanup(async () => {
      await started.runtime.close();
    });

    expect(started.host).toBe('127.0.0.1');
    expect(started.port).toBeGreaterThan(0);
    expect(started.address.port).toBe(started.port);

    const health = await httpJson(`http://127.0.0.1:${started.port}/api/health`);
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.uptimeSeconds).toBe(0);

    await started.runtime.close();
    expect(started.runtime.db.open).toBe(false);
    await expect(fetch(`http://127.0.0.1:${started.port}/api/health`)).rejects.toThrow();
  });

  it('startServer menolak PORT invalid sebelum membuka DB', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'invalid.db');
    await expect(
      startServer({ env: { PORT: 'abc' }, dbPath, logger: SILENT_LOGGER }),
    ).rejects.toThrow(/PORT tidak valid/);
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('startServer menutup runtime & DB bila listen gagal (port terpakai)', async () => {
    const blocker = net.createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', resolve);
    });
    registerCleanup(
      () =>
        new Promise((resolve) => {
          blocker.close(() => resolve());
        }),
    );
    const occupiedPort = blocker.address().port;
    const db = createDatabase({ dbPath: ':memory:' });

    await expect(
      startServer({
        env: { HOST: '127.0.0.1', PORT: String(occupiedPort) },
        database: db,
        logger: SILENT_LOGGER,
      }),
    ).rejects.toThrow();
    expect(db.open).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Static frontend production & SPA fallback (Fase 6)
// ---------------------------------------------------------------------------

const STATIC_INDEX_HTML =
  '<!doctype html><html><body><div id="root">MultiBid Live</div></body></html>';

function createStaticFixture(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibid-static-'));
  registerCleanup(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
  return dir;
}

describe('Static frontend & SPA fallback (Fase 6)', () => {
  it('menyajikan build dari port yang sama: / redirect, /dashboard, /overlay, aset, SPA fallback; API & Socket.io tetap', async () => {
    const staticDir = createStaticFixture({
      'index.html': STATIC_INDEX_HTML,
      'assets/app.js': 'window.__MULTIBID__ = true;',
      'sounds/bid.wav': 'RIFF-fake-wav',
    });
    const ctx = await createTestContext({ staticDir });

    const root = await fetch(`${ctx.url}/`, { redirect: 'manual' });
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/dashboard');

    for (const route of ['/dashboard', '/overlay', '/dashboard/lelang/123?tab=riwayat']) {
      const res = await fetch(`${ctx.url}${route}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(await res.text()).toBe(STATIC_INDEX_HTML);
    }

    const script = await fetch(`${ctx.url}/assets/app.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toMatch(/javascript/);
    expect(await script.text()).toBe('window.__MULTIBID__ = true;');

    const sound = await fetch(`${ctx.url}/sounds/bid.wav`);
    expect(sound.status).toBe(200);
    expect(await sound.text()).toBe('RIFF-fake-wav');

    // File aset yang hilang tidak di-fallback ke HTML.
    const missingAsset = await httpJson(`${ctx.url}/assets/tidak-ada.js`);
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.body.error.code).toBe('NOT_FOUND');

    // API tetap JSON dan tidak diambil alih fallback SPA.
    const health = await httpJson(`${ctx.url}/api/health`);
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    const unknownApi = await httpJson(`${ctx.url}/api/tidak-ada`);
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.body.error.code).toBe('NOT_FOUND');

    // Metode selain GET/HEAD pada route non-API → 404 JSON.
    const postDashboard = await httpJson(`${ctx.url}/dashboard`, { method: 'POST' });
    expect(postDashboard.status).toBe(404);
    expect(postDashboard.body.error.code).toBe('NOT_FOUND');

    // Socket.io tetap berfungsi pada server yang sama.
    const overlay = await connectTestClient(ctx.url, { role: 'overlay' });
    const state = await waitForEvent(overlay, 'state:update');
    expect(state.status).toBe('IDLE');
  });

  it('static nonaktif bila index.html tidak ada / staticDir tidak diberikan → GET / health JSON, route non-API lain 404 JSON', async () => {
    const emptyDir = createStaticFixture({ 'assets/app.js': 'x' });
    for (const staticDir of [undefined, null, emptyDir, path.join(emptyDir, 'tidak-ada')]) {
      const ctx = await createTestContext({ staticDir });
      const root = await httpJson(`${ctx.url}/`);
      expect(root.status).toBe(200);
      expect(root.body).toEqual({
        service: 'multibid-live-server',
        status: 'ok',
        health: '/api/health',
      });
      const dashboard = await httpJson(`${ctx.url}/dashboard`);
      expect(dashboard.status).toBe(404);
      expect(dashboard.body.error.code).toBe('NOT_FOUND');
      await ctx.server.close();
    }
  });

  it('createRuntime memakai staticDir yang diberikan (default DEFAULT_STATIC_DIR) dan menghormati staticDir: null', async () => {
    expect(DEFAULT_STATIC_DIR).toBe(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist'),
    );

    const staticDir = createStaticFixture({ 'index.html': STATIC_INDEX_HTML });
    const runtime = await createRuntime({
      database: createDatabase({ dbPath: ':memory:' }),
      connectors: {},
      now: () => T0,
      logger: SILENT_LOGGER,
      staticDir,
    });
    await runtime.listen(0, '127.0.0.1');
    registerCleanup(() => runtime.close());
    const url = `http://127.0.0.1:${runtime.httpServer.address().port}`;

    const root = await fetch(`${url}/`, { redirect: 'manual' });
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/dashboard');
    const dashboard = await fetch(`${url}/dashboard`);
    expect(dashboard.status).toBe(200);
    expect(await dashboard.text()).toBe(STATIC_INDEX_HTML);
    await runtime.close();

    const noStatic = await createRuntime({
      database: createDatabase({ dbPath: ':memory:' }),
      connectors: {},
      now: () => T0,
      logger: SILENT_LOGGER,
      staticDir: null,
    });
    await noStatic.listen(0, '127.0.0.1');
    registerCleanup(() => noStatic.close());
    const url2 = `http://127.0.0.1:${noStatic.httpServer.address().port}`;
    const missing = await httpJson(`${url2}/dashboard`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
    await noStatic.close();
  });
});
