import { describe, expect, it, vi } from 'vitest';
import { BaseAggregator } from '../src/aggregators/base.js';
import {
  DEFAULT_RECONNECT,
  ReconnectBackoff,
  normalizeTikTokTarget,
  normalizeTwitchTarget,
  normalizeYouTubeTarget,
} from '../src/aggregators/connectorUtils.js';
import { TwitchAggregator } from '../src/aggregators/twitch.js';
import { YouTubeAggregator } from '../src/aggregators/youtube.js';
import { TikTokAggregator } from '../src/aggregators/tiktok.js';
import { createDefaultConnectors } from '../src/aggregators/index.js';
import { createDatabase } from '../src/db/index.js';
import { createRuntime } from '../src/index.js';

const T0 = 1_700_000_000_000;
const SILENT_LOGGER = { error() {}, warn() {}, log() {}, info() {} };

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Timer manual untuk menguji backoff tanpa menunggu waktu nyata. */
function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map();

  return {
    timers: {
      setTimeout(fn, ms) {
        const id = nextId;
        nextId += 1;
        const delay = Math.max(0, Number(ms) || 0);
        pending.set(id, { fn, at: now + delay });
        return id;
      },
      clearTimeout(id) {
        pending.delete(id);
      },
    },
    advance(ms) {
      const target = now + Math.max(0, Number(ms) || 0);
      for (;;) {
        let next = null;
        for (const [id, entry] of pending) {
          if (entry.at > target) continue;
          if (
            !next ||
            entry.at < next.entry.at ||
            (entry.at === next.entry.at && id < next.id)
          ) {
            next = { id, entry };
          }
        }
        if (!next) break;
        pending.delete(next.id);
        now = Math.max(now, next.entry.at);
        next.entry.fn();
      }
      now = target;
    },
    delays() {
      return [...pending.values()].map((entry) => entry.at - now).sort((a, b) => a - b);
    },
    get size() {
      return pending.size;
    },
    get now() {
      return now;
    },
  };
}

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

class FakeEmitter {
  constructor() {
    this._listeners = new Map();
  }

  on(event, handler) {
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    this._listeners.get(event).push(handler);
    return this;
  }

  off(event, handler) {
    const list = this._listeners.get(event);
    if (!list) return this;
    this._listeners.set(
      event,
      list.filter((item) => item !== handler),
    );
    return this;
  }

  removeListener(event, handler) {
    return this.off(event, handler);
  }

  emit(event, ...args) {
    const list = [...(this._listeners.get(event) ?? [])];
    for (const handler of list) handler(...args);
    return list.length > 0;
  }

  listenerCount(event) {
    return (this._listeners.get(event) ?? []).length;
  }

  totalListeners() {
    let total = 0;
    for (const list of this._listeners.values()) total += list.length;
    return total;
  }
}

// ---------------------------------------------------------------------------
// Normalisasi target & helper backoff
// ---------------------------------------------------------------------------

describe('connectorUtils — normalisasi target & backoff', () => {
  it('menormalisasi target YouTube dari Video ID dan berbagai format URL', () => {
    const id = 'dQw4w9WgXcQ';
    expect(normalizeYouTubeTarget(id)).toBe(id);
    expect(normalizeYouTubeTarget('  dQw4w9WgXcQ  ')).toBe(id);
    expect(normalizeYouTubeTarget(`https://www.youtube.com/watch?v=${id}&t=42s`)).toBe(id);
    expect(normalizeYouTubeTarget(`https://youtu.be/${id}?si=abc`)).toBe(id);
    expect(normalizeYouTubeTarget(`youtube.com/watch?v=${id}`)).toBe(id);
    expect(normalizeYouTubeTarget(`https://m.youtube.com/live/${id}`)).toBe(id);
    expect(normalizeYouTubeTarget(`https://www.youtube.com/shorts/${id}`)).toBe(id);
    expect(normalizeYouTubeTarget(`https://www.youtube-nocookie.com/embed/${id}`)).toBe(id);
  });

  it('menormalisasi username/@handle YouTube (dengan atau tanpa @) menjadi @lowercase', () => {
    expect(normalizeYouTubeTarget('@SkyNews')).toBe('@skynews');
    expect(normalizeYouTubeTarget('SkyNews')).toBe('@skynews');
    expect(normalizeYouTubeTarget('  @@Budi_Santoso  ')).toBe('@budi_santoso');
    expect(normalizeYouTubeTarget('  My.Channel-1  ')).toBe('@my.channel-1');
    expect(normalizeYouTubeTarget('@abc')).toBe('@abc');
    expect(normalizeYouTubeTarget('a'.repeat(30))).toBe(`@${'a'.repeat(30)}`);
    // URL channel @handle (termasuk tab /live) juga dikenali sebagai handle.
    expect(normalizeYouTubeTarget('https://www.youtube.com/@SkyNews')).toBe('@skynews');
    expect(normalizeYouTubeTarget('https://www.youtube.com/@SkyNews/live')).toBe('@skynews');
    expect(normalizeYouTubeTarget('youtube.com/@Budi_88/streams')).toBe('@budi_88');
    expect(normalizeYouTubeTarget('m.youtube.com/@My.Channel/featured')).toBe('@my.channel');
  });

  it('membedakan Video ID 11 karakter dari username 11 karakter tanpa @', () => {
    // Token 11 karakter [A-Za-z0-9_-] tanpa @ tetap dianggap Video ID (kompatibel Fase 5).
    expect(normalizeYouTubeTarget('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    // Awalan @ memaksa interpretasi sebagai handle, termasuk handle 11 karakter.
    expect(normalizeYouTubeTarget('@dQw4w9WgXcQ')).toBe('@dqw4w9wgxcq');
    // Handle 11 karakter dengan titik tidak cocok pola Video ID → otomatis handle.
    expect(normalizeYouTubeTarget('my.channel1')).toBe('@my.channel1');
  });

  it('menolak target YouTube tidak valid', () => {
    for (const invalid of [
      '',
      '   ',
      null,
      undefined,
      123,
      'ab',
      '@ab',
      '@',
      '@@@',
      '@bad handle',
      '@channel!',
      '@tidak.valid/lebih',
      'a'.repeat(31),
      `@${'a'.repeat(31)}`,
      'bad handle',
      'https://youtube.com/watch?v=short',
      'https://youtube.com/watch?v=',
      'https://example.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/',
      'https://www.youtube.com/@ab',
      'https://www.youtube.com/@',
      'https://www.youtube.com/channel/UCBR8-60-B28hp2BmDPdntcQ',
      'youtube.com',
      'bukan url sama sekali',
    ]) {
      expect(() => normalizeYouTubeTarget(invalid)).toThrow(/Target YouTube/);
    }
  });

  it('menormalisasi target Twitch (tanpa #, lowercase) dan menolak yang invalid', () => {
    expect(normalizeTwitchTarget('#Budi_88')).toBe('budi_88');
    expect(normalizeTwitchTarget('  Channel_Name  ')).toBe('channel_name');
    for (const invalid of ['', '   ', '#', 'bad channel', 'chan#nel', 'a'.repeat(26), null, 42]) {
      expect(() => normalizeTwitchTarget(invalid)).toThrow();
    }
  });

  it('menormalisasi target TikTok (tanpa @, lowercase) dan menolak yang invalid', () => {
    expect(normalizeTikTokTarget('@Budi_Santoso')).toBe('budi_santoso');
    expect(normalizeTikTokTarget('  @@User.Name  ')).toBe('user.name');
    for (const invalid of ['', '  ', '@', '@@@', 'bad user', 'a'.repeat(25), null, 42]) {
      expect(() => normalizeTikTokTarget(invalid)).toThrow();
    }
  });

  it('ReconnectBackoff menghitung exponential backoff dengan batas maksimum', () => {
    const fake = createFakeTimers();
    const retries = [];
    const backoff = new ReconnectBackoff({
      timers: fake.timers,
      baseDelayMs: 100,
      maxDelayMs: 250,
      factor: 2,
      onRetry: () => retries.push(backoff.attempt),
    });

    expect(backoff.delayFor(1)).toBe(100);
    expect(backoff.delayFor(2)).toBe(200);
    expect(backoff.delayFor(3)).toBe(250);
    expect(backoff.delayFor(10)).toBe(250);

    expect(backoff.schedule()).toBe(100);
    expect(backoff.pending).toBe(true);
    expect(fake.delays()).toEqual([100]);

    // schedule ulang membatalkan timer lama (tidak menumpuk).
    expect(backoff.schedule()).toBe(200);
    expect(fake.delays()).toEqual([200]);
    fake.advance(199);
    expect(retries).toEqual([]);
    fake.advance(1);
    // schedule() kedua menaikkan attempt menjadi 2; retry membaca attempt saat timer berbunyi.
    expect(retries).toEqual([2]);

    expect(backoff.schedule()).toBe(250);
    backoff.reset();
    expect(backoff.pending).toBe(false);
    expect(backoff.attempt).toBe(0);
    expect(fake.size).toBe(0);
  });

  it('ReconnectBackoff memakai nilai default untuk konfigurasi tidak valid', () => {
    const fake = createFakeTimers();
    const backoff = new ReconnectBackoff({
      timers: fake.timers,
      baseDelayMs: -5,
      maxDelayMs: 'x',
      factor: 0,
    });
    expect(backoff.baseDelayMs).toBe(DEFAULT_RECONNECT.baseDelayMs);
    expect(backoff.maxDelayMs).toBe(DEFAULT_RECONNECT.maxDelayMs);
    expect(backoff.factor).toBe(DEFAULT_RECONNECT.factor);
    expect(backoff.delayFor(1)).toBe(DEFAULT_RECONNECT.baseDelayMs);
    expect(backoff.delayFor(2)).toBe(DEFAULT_RECONNECT.baseDelayMs * DEFAULT_RECONNECT.factor);
  });
});

// ---------------------------------------------------------------------------
// Twitch
// ---------------------------------------------------------------------------

class FakeTwitchClient extends FakeEmitter {
  constructor(options, deferred) {
    super();
    this.options = options;
    this.deferred = deferred;
    this.connectCalls = 0;
    this.disconnectCalls = 0;
  }

  connect() {
    this.connectCalls += 1;
    return this.deferred.promise;
  }

  disconnect() {
    this.disconnectCalls += 1;
    return Promise.resolve();
  }

  resolveConnect() {
    this.deferred.resolve(['irc-ws.chat.twitch.tv', 443]);
  }

  rejectConnect(error) {
    this.deferred.reject(error);
  }
}

function createTwitchHarness({ env = {}, username, oauth, reconnect } = {}) {
  const fake = createFakeTimers();
  const clients = [];
  const factoryOptions = [];
  const aggregator = new TwitchAggregator({
    now: () => T0,
    timers: fake.timers,
    logger: SILENT_LOGGER,
    env,
    username,
    oauth,
    reconnect,
    createClient: (options) => {
      factoryOptions.push(options);
      const client = new FakeTwitchClient(options, createDeferred());
      clients.push(client);
      return client;
    },
  });
  return { aggregator, fake, clients, factoryOptions };
}

describe('TwitchAggregator (tmi.js)', () => {
  it('mewarisi BaseAggregator dengan status awal DISCONNECTED', () => {
    const { aggregator } = createTwitchHarness();
    expect(aggregator).toBeInstanceOf(BaseAggregator);
    expect(aggregator).toBeInstanceOf(TwitchAggregator);
    expect(aggregator.getStatus()).toEqual({
      platform: 'twitch',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
  });

  it('connect → CONNECTING → CONNECTED dan menormalisasi pesan chat dengan timestamp server', async () => {
    const { aggregator, clients, factoryOptions, fake } = createTwitchHarness();
    const statuses = [];
    const messages = [];
    aggregator.on('status', (status) => statuses.push(status));
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('#Budi_88');
    expect(factoryOptions[0]).toMatchObject({ channel: 'budi_88', identity: null });
    expect(aggregator.getStatus()).toEqual({
      platform: 'twitch',
      enabled: true,
      status: 'CONNECTING',
      targetId: 'budi_88',
      error: null,
    });

    const client = clients[0];
    client.resolveConnect();
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      enabled: true,
      status: 'CONNECTED',
      targetId: 'budi_88',
      error: null,
    });

    client.emit(
      'message',
      '#budi_88',
      { username: 'Andi_YT', 'display-name': 'Andi YT', id: 'abc-123' },
      '!bid 150k',
      false,
    );
    expect(messages).toEqual([
      {
        id: 'twitch_abc-123',
        platform: 'twitch',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: '!bid 150k',
        timestamp: T0,
      },
    ]);

    // Pesan milik bot sendiri, kosong, atau tags tidak valid diabaikan tanpa crash.
    client.emit('message', '#budi_88', { username: 'bot' }, '!bid 999k', true);
    client.emit('message', '#budi_88', { username: 'andi_yt' }, '   ', false);
    client.emit('message', '#budi_88', null, 'halo', false);
    client.emit('message', '#budi_88', { username: 'andi_yt' }, 'tanpa id', false);
    expect(messages).toHaveLength(2);
    expect(messages[1].id).toMatch(/^msg_/);
    expect(messages[1].displayName).toBe('andi_yt');

    expect(statuses.map((status) => status.status)).toEqual(['CONNECTING', 'CONNECTED']);
    expect(fake.size).toBe(0);
  });

  it('memakai kredensial env Twitch bila tersedia; jika tidak, mode anonim', async () => {
    const withCreds = createTwitchHarness({
      env: { TWITCH_USERNAME: ' auction_bot ', TWITCH_OAUTH: ' oauth:secret ' },
    });
    await withCreds.aggregator.connect('budi_88');
    expect(withCreds.factoryOptions[0].identity).toEqual({
      username: 'auction_bot',
      password: 'oauth:secret',
    });
    withCreds.clients[0].resolveConnect();
    await flush();
    await withCreds.aggregator.disconnect();

    const partial = createTwitchHarness({ env: { TWITCH_USERNAME: 'only_user' } });
    await partial.aggregator.connect('budi_88');
    expect(partial.factoryOptions[0].identity).toBeNull();
    partial.clients[0].resolveConnect();
    await flush();
    await partial.aggregator.disconnect();

    const explicit = createTwitchHarness({
      env: { TWITCH_USERNAME: 'env_user', TWITCH_OAUTH: 'env_oauth' },
      username: 'explicit_user',
      oauth: 'explicit_oauth',
    });
    await explicit.aggregator.connect('budi_88');
    expect(explicit.factoryOptions[0].identity).toEqual({
      username: 'explicit_user',
      password: 'explicit_oauth',
    });
    explicit.clients[0].resolveConnect();
    await flush();
    await explicit.aggregator.disconnect();
  });

  it('gagal connect → ERROR lalu retry dengan exponential backoff hingga CONNECTED', async () => {
    const { aggregator, clients, factoryOptions, fake } = createTwitchHarness();
    const statuses = [];
    aggregator.on('status', (status) => statuses.push({ ...status }));

    await aggregator.connect('budi_88');
    expect(clients).toHaveLength(1);
    clients[0].rejectConnect(new Error('Tidak dapat terhubung ke Twitch'));
    await flush();

    expect(aggregator.getStatus()).toEqual({
      platform: 'twitch',
      enabled: true,
      status: 'ERROR',
      targetId: 'budi_88',
      error: 'Tidak dapat terhubung ke Twitch',
    });
    expect(fake.delays()).toEqual([1000]);
    expect(clients[0].totalListeners()).toBe(0);
    expect(clients[0].disconnectCalls).toBeGreaterThanOrEqual(1);

    fake.advance(999);
    await flush();
    expect(clients).toHaveLength(1);

    fake.advance(1);
    await flush();
    expect(clients).toHaveLength(2);
    expect(factoryOptions[1].channel).toBe('budi_88');
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTING',
      targetId: 'budi_88',
      error: null,
    });

    clients[1].rejectConnect(new Error('Masih gagal'));
    await flush();
    expect(aggregator.getStatus()).toMatchObject({ status: 'ERROR', error: 'Masih gagal' });
    expect(fake.delays()).toEqual([2000]);

    fake.advance(2000);
    await flush();
    expect(clients).toHaveLength(3);
    clients[2].resolveConnect();
    await flush();
    expect(aggregator.getStatus()).toMatchObject({ status: 'CONNECTED', error: null });
    expect(fake.size).toBe(0);

    // Putus koneksi saat CONNECTED → ERROR + retry; backoff direset ke delay awal.
    clients[2].emit('disconnected', 'Connection lost');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      enabled: true,
      targetId: 'budi_88',
      error: 'Koneksi Twitch terputus',
    });
    expect(fake.delays()).toEqual([1000]);
    expect(clients[2].totalListeners()).toBe(0);
    expect(clients[2].disconnectCalls).toBeGreaterThanOrEqual(1);

    // Event dari client lama tidak memengaruhi status baru.
    const statusCount = statuses.length;
    clients[0].emit('connected');
    await flush();
    expect(statuses).toHaveLength(statusCount);
  });

  it('menghormati batas maksimum backoff saat kegagalan berulang', async () => {
    const { aggregator, clients, fake } = createTwitchHarness({
      reconnect: { baseDelayMs: 100, maxDelayMs: 250, factor: 2 },
    });
    await aggregator.connect('budi_88');

    const expectedDelays = [100, 200, 250, 250];
    for (const expectedDelay of expectedDelays) {
      const client = clients.at(-1);
      client.rejectConnect(new Error('gagal'));
      await flush();
      expect(fake.delays()).toEqual([expectedDelay]);
      fake.advance(expectedDelay);
      await flush();
    }
    expect(clients).toHaveLength(expectedDelays.length + 1);
    await aggregator.disconnect();
  });

  it('disconnect membatalkan retry, melepas listener, dan membersihkan timer', async () => {
    const { aggregator, clients, fake } = createTwitchHarness();
    const messages = [];
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('budi_88');
    clients[0].rejectConnect(new Error('gagal'));
    await flush();
    expect(fake.size).toBe(1);

    await aggregator.disconnect();
    expect(aggregator.getStatus()).toEqual({
      platform: 'twitch',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(fake.size).toBe(0);
    expect(clients[0].totalListeners()).toBe(0);

    fake.advance(60000);
    await flush();
    expect(clients).toHaveLength(1);
    expect(aggregator.getStatus().status).toBe('DISCONNECTED');

    // Siklus kedua: putuskan saat CONNECTED, event lama harus diabaikan.
    await aggregator.connect('budi_88');
    const second = clients[1];
    second.resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    await aggregator.disconnect();
    expect(second.totalListeners()).toBe(0);
    expect(second.disconnectCalls).toBe(1);
    expect(aggregator.getStatus().status).toBe('DISCONNECTED');

    second.emit('message', '#budi_88', { username: 'andi_yt' }, '!bid 100k', false);
    second.emit('connected');
    second.emit('disconnected');
    await flush();
    expect(messages).toEqual([]);
    expect(aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(fake.size).toBe(0);
  });

  it('target invalid → ERROR tanpa retry dan tanpa membuat client', async () => {
    const { aggregator, clients, fake } = createTwitchHarness();
    const statuses = [];
    aggregator.on('status', (status) => statuses.push(status));

    await aggregator.connect('#bad channel!');
    expect(clients).toHaveLength(0);
    expect(fake.size).toBe(0);
    expect(aggregator.getStatus()).toMatchObject({
      enabled: true,
      status: 'ERROR',
      error: expect.stringMatching(/Target Twitch tidak valid/),
    });
    expect(statuses.map((status) => status.status)).toEqual(['CONNECTING', 'ERROR']);
  });

  it('mengganti target saat koneksi lama masih pending mengabaikan event client lama', async () => {
    const { aggregator, clients, fake } = createTwitchHarness();
    await aggregator.connect('channel_lama');
    await aggregator.connect('channel_baru');

    expect(clients).toHaveLength(2);
    expect(clients[0].totalListeners()).toBe(0);
    expect(clients[0].disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTING',
      targetId: 'channel_baru',
    });

    clients[0].resolveConnect();
    clients[0].emit('message', '#channel_lama', { username: 'lama' }, '!bid 50k', false);
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTING');

    clients[1].resolveConnect();
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTED',
      targetId: 'channel_baru',
    });
    expect(fake.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// YouTube
// ---------------------------------------------------------------------------

class FakeYouTubeChat extends FakeEmitter {
  constructor() {
    super();
    this.startCalls = 0;
    this.stopCalls = 0;
  }

  start() {
    this.startCalls += 1;
  }

  stop() {
    this.stopCalls += 1;
  }
}

function createYouTubeHarness({ getInfo, createInnertube } = {}) {
  const fake = createFakeTimers();
  const chats = [];
  const infoCalls = [];
  const factoryCalls = [];

  async function defaultGetInfo(id) {
    infoCalls.push(id);
    const chat = new FakeYouTubeChat();
    chats.push(chat);
    return {
      basic_info: { id, is_live: true },
      getLiveChat: () => chat,
    };
  }

  const aggregator = new YouTubeAggregator({
    now: () => T0,
    timers: fake.timers,
    logger: SILENT_LOGGER,
    createInnertube: async () => {
      factoryCalls.push(true);
      if (typeof createInnertube === 'function') return createInnertube();
      return { getInfo: getInfo ?? defaultGetInfo };
    },
  });

  return { aggregator, fake, chats, infoCalls, factoryCalls };
}

describe('YouTubeAggregator (youtubei.js)', () => {
  it('mewarisi BaseAggregator dengan status awal DISCONNECTED', () => {
    const { aggregator } = createYouTubeHarness();
    expect(aggregator).toBeInstanceOf(BaseAggregator);
    expect(aggregator).toBeInstanceOf(YouTubeAggregator);
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
  });

  it('connect via URL → Video ID, CONNECTED saat event start, dan menormalisasi chat', async () => {
    const { aggregator, chats, infoCalls, fake } = createYouTubeHarness();
    const messages = [];
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s');
    await flush();

    expect(infoCalls).toEqual(['dQw4w9WgXcQ']);
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTING',
      targetId: 'dQw4w9WgXcQ',
      error: null,
    });
    expect(chats).toHaveLength(1);
    expect(chats[0].startCalls).toBe(1);

    chats[0].emit('start', {});
    expect(aggregator.getStatus()).toMatchObject({ status: 'CONNECTED', error: null });

    const textItem = {
      type: 'LiveChatTextMessage',
      id: 'yt-1',
      author: { name: 'Andi YT' },
      message: { runs: [{ text: '!bid ' }, { text: '200k' }] },
    };
    chats[0].emit('chat-update', { type: 'AddChatItemAction', item: textItem });
    expect(messages).toEqual([
      {
        id: 'youtube_yt-1',
        platform: 'youtube',
        username: 'andi yt',
        displayName: 'Andi YT',
        message: '!bid 200k',
        timestamp: T0,
      },
    ]);

    // Superchat (LiveChatPaidMessage) dengan Text.toString() juga didukung.
    chats[0].emit('chat-update', {
      type: 'AddChatItemAction',
      item: {
        type: 'LiveChatPaidMessage',
        id: 'yt-2',
        author: { name: 'Budi Santoso' },
        message: { toString: () => 'BIN' },
      },
    });
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      id: 'youtube_yt-2',
      username: 'budi santoso',
      displayName: 'Budi Santoso',
      message: 'BIN',
    });

    // Aksi/tipe lain, pesan kosong, atau author kosong diabaikan tanpa crash.
    chats[0].emit('chat-update', { type: 'AddLiveChatTickerItemAction', item: textItem });
    chats[0].emit('chat-update', { type: 'AddChatItemAction', item: { ...textItem, type: 'LiveChatViewerEngagementMessage' } });
    chats[0].emit('chat-update', { type: 'AddChatItemAction', item: { ...textItem, id: 'yt-3', message: { runs: [] } } });
    chats[0].emit('chat-update', { type: 'AddChatItemAction', item: { ...textItem, id: 'yt-4', author: { name: '  ' } } });
    chats[0].emit('chat-update', null);
    expect(messages).toHaveLength(2);
    expect(fake.size).toBe(0);
  });

  it('getInfo gagal → ERROR + retry backoff; live chat error → ERROR + retry; sukses → CONNECTED', async () => {
    let attempt = 0;
    const chats = [];
    const getInfo = vi.fn(async (id) => {
      attempt += 1;
      if (attempt === 1) throw new Error('Video tidak ditemukan');
      if (attempt === 2) {
        return {
          basic_info: { id, is_live: true },
          getLiveChat: () => {
            throw new Error('Live Chat is not available');
          },
        };
      }
      const chat = new FakeYouTubeChat();
      chats.push(chat);
      return { basic_info: { id, is_live: true }, getLiveChat: () => chat };
    });
    const { aggregator, fake } = createYouTubeHarness({ getInfo });

    await aggregator.connect('dQw4w9WgXcQ');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Video tidak ditemukan',
      enabled: true,
      targetId: 'dQw4w9WgXcQ',
    });
    expect(fake.delays()).toEqual([1000]);

    fake.advance(1000);
    await flush();
    expect(getInfo).toHaveBeenCalledTimes(2);
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Live Chat is not available',
    });
    expect(fake.delays()).toEqual([2000]);

    fake.advance(2000);
    await flush();
    expect(chats).toHaveLength(1);
    expect(aggregator.getStatus().status).toBe('CONNECTING');
    chats[0].emit('start', {});
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    // Error saat live chat berjalan → ERROR, listener dilepas, stop dipanggil, retry dijadwalkan.
    chats[0].emit('error', new Error('Network error'));
    await flush();
    expect(aggregator.getStatus()).toMatchObject({ status: 'ERROR', error: 'Network error' });
    expect(chats[0].stopCalls).toBe(1);
    expect(chats[0].totalListeners()).toBe(0);
    expect(fake.delays()).toEqual([1000]);

    // Event lanjutan (end) dari chat lama tidak menimpa status / menjadwalkan ulang.
    chats[0].emit('end');
    chats[0].emit('error', new Error('error kedua'));
    await flush();
    expect(aggregator.getStatus().error).toBe('Network error');
    expect(fake.delays()).toEqual([1000]);

    fake.advance(1000);
    await flush();
    expect(chats).toHaveLength(2);
    chats[1].emit('start', {});
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    // Event end saat live berakhir → ERROR + retry.
    chats[1].emit('end');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Live chat YouTube berakhir',
    });
    expect(fake.delays()).toEqual([1000]);
    await aggregator.disconnect();
  });

  it('menolak video yang tidak live dan target invalid', async () => {
    const fake = createFakeTimers();
    const getInfo = vi.fn(async (id) => ({
      basic_info: { id, is_live: false },
      getLiveChat: vi.fn(),
    }));
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => ({ getInfo }),
    });

    await aggregator.connect('dQw4w9WgXcQ');
    await flush();
    expect(getInfo).toHaveBeenCalledWith('dQw4w9WgXcQ');
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Video YouTube tidak sedang live',
    });
    expect(fake.delays()).toEqual([1000]);

    await aggregator.disconnect();
    expect(fake.size).toBe(0);

    const invalid = createYouTubeHarness();
    await invalid.aggregator.connect('https://example.com/bukan-youtube');
    expect(invalid.infoCalls).toEqual([]);
    expect(invalid.factoryCalls).toEqual([]);
    expect(invalid.fake.size).toBe(0);
    expect(invalid.aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      enabled: true,
      error: expect.stringMatching(/Target YouTube tidak valid/),
    });
  });

  it('disconnect menghentikan chat, melepas listener, membatalkan timer, dan mengabaikan connect yang masih pending', async () => {
    // Kasus 1: disconnect saat CONNECTED.
    const connected = createYouTubeHarness();
    await connected.aggregator.connect('dQw4w9WgXcQ');
    await flush();
    connected.chats[0].emit('start', {});
    expect(connected.aggregator.getStatus().status).toBe('CONNECTED');

    await connected.aggregator.disconnect();
    expect(connected.aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(connected.chats[0].stopCalls).toBe(1);
    expect(connected.chats[0].totalListeners()).toBe(0);
    expect(connected.fake.size).toBe(0);

    connected.chats[0].emit('error', new Error('stale'));
    connected.chats[0].emit('end');
    connected.chats[0].emit('chat-update', {
      type: 'AddChatItemAction',
      item: { type: 'LiveChatTextMessage', id: 'x', author: { name: 'x' }, message: 'hi' },
    });
    await flush();
    expect(connected.aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(connected.fake.size).toBe(0);

    // Kasus 2: disconnect saat inisialisasi Innertube masih pending.
    const pendingFactory = createDeferred();
    const getInfo = vi.fn();
    const pending = createYouTubeHarness({
      createInnertube: () => pendingFactory.promise,
      getInfo,
    });
    await pending.aggregator.connect('dQw4w9WgXcQ');
    expect(pending.factoryCalls).toEqual([true]);
    const disconnectPromise = pending.aggregator.disconnect();
    pendingFactory.resolve({ getInfo });
    await disconnectPromise;
    await flush();

    expect(getInfo).not.toHaveBeenCalled();
    expect(pending.chats).toHaveLength(0);
    expect(pending.aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(pending.fake.size).toBe(0);

    // Kasus 3: disconnect saat getInfo pending → live chat tidak pernah dibuat/dimulai.
    const infoDeferred = createDeferred();
    let createdChat = null;
    const getLiveChat = vi.fn(() => {
      createdChat = new FakeYouTubeChat();
      return createdChat;
    });
    const inFlight = createYouTubeHarness({
      getInfo: () => infoDeferred.promise,
    });
    await inFlight.aggregator.connect('dQw4w9WgXcQ');
    await flush();
    const stopPromise = inFlight.aggregator.disconnect();
    infoDeferred.resolve({ basic_info: { is_live: true }, getLiveChat });
    await stopPromise;
    await flush();

    expect(getLiveChat).not.toHaveBeenCalled();
    expect(createdChat).toBeNull();
    expect(inFlight.aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(inFlight.fake.size).toBe(0);
  });

  it('kegagalan membuat Innertube atau memulai chat ditangani sebagai ERROR + retry', async () => {
    const fake = createFakeTimers();
    let attempt = 0;
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('Innertube gagal dibuat');
        const chat = new FakeYouTubeChat();
        chat.start = () => {
          throw new Error('start gagal');
        };
        return {
          getInfo: async () => ({
            basic_info: { is_live: true },
            getLiveChat: () => chat,
          }),
        };
      },
    });

    await aggregator.connect('dQw4w9WgXcQ');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Innertube gagal dibuat',
    });
    expect(fake.delays()).toEqual([1000]);

    fake.advance(1000);
    await flush();
    expect(attempt).toBe(2);
    expect(aggregator.getStatus()).toMatchObject({ status: 'ERROR', error: 'start gagal' });
    expect(fake.delays()).toEqual([2000]);
    await aggregator.disconnect();
  });

  it('connect via @handle / username → resolveURL /live → getInfo(videoId), targetId tetap @handle', async () => {
    const chat = new FakeYouTubeChat();
    const resolveURL = vi.fn(async () => ({ payload: { videoId: 'FX57hbfN5Vg' } }));
    const getInfo = vi.fn(async (videoId) => ({
      basic_info: { id: videoId, is_live: true },
      getLiveChat: () => chat,
    }));
    const fake = createFakeTimers();
    const messages = [];
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => ({ resolveURL, getInfo }),
    });
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('@SkyNews');
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: true,
      status: 'CONNECTING',
      targetId: '@skynews',
      error: null,
    });
    await flush();
    expect(resolveURL).toHaveBeenCalledWith('https://www.youtube.com/@skynews/live');
    expect(getInfo).toHaveBeenCalledWith('FX57hbfN5Vg');
    expect(chat.startCalls).toBe(1);

    chat.emit('start', {});
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTED',
      targetId: '@skynews',
      error: null,
    });
    chat.emit('chat-update', {
      type: 'AddChatItemAction',
      item: {
        type: 'LiveChatTextMessage',
        id: 'handle-1',
        author: { name: 'Andi YT' },
        message: '!bid 90k',
      },
    });
    expect(messages).toEqual([
      {
        id: 'youtube_handle-1',
        platform: 'youtube',
        username: 'andi yt',
        displayName: 'Andi YT',
        message: '!bid 90k',
        timestamp: T0,
      },
    ]);
    expect(fake.size).toBe(0);

    // Input tanpa @ menormalisasi ke target yang sama; chat lama dihentikan & listener dilepas.
    const chat2 = new FakeYouTubeChat();
    getInfo.mockImplementation(async (videoId) => ({
      basic_info: { id: videoId, is_live: true },
      getLiveChat: () => chat2,
    }));
    await aggregator.connect('SkyNews');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({ status: 'CONNECTING', targetId: '@skynews' });
    expect(resolveURL).toHaveBeenLastCalledWith('https://www.youtube.com/@skynews/live');
    expect(chat.stopCalls).toBe(1);
    expect(chat.totalListeners()).toBe(0);
    expect(chat2.startCalls).toBe(1);
    chat2.emit('start', {});
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    await aggregator.disconnect();
    expect(chat2.totalListeners()).toBe(0);
    expect(fake.size).toBe(0);
  });

  it('handle fallback ke getChannel(...).getLiveStreams() saat resolveURL mengembalikan browseId', async () => {
    const chat = new FakeYouTubeChat();
    const resolveURL = vi.fn(async () => ({
      payload: { browseId: 'UCBR8-60-B28hp2BmDPdntcQ', params: 'live-tab' },
    }));
    const getLiveStreams = vi.fn(async () => ({
      videos: [{ type: 'LockupView', content_id: 'abcDEF12345' }],
    }));
    const getChannel = vi.fn(async () => ({ getLiveStreams }));
    const getInfo = vi.fn(async (videoId) => ({
      basic_info: { id: videoId, is_live: true },
      getLiveChat: () => chat,
    }));
    const fake = createFakeTimers();
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => ({ resolveURL, getChannel, getInfo }),
    });

    await aggregator.connect('LofiGirl');
    await flush();
    expect(resolveURL).toHaveBeenCalledWith('https://www.youtube.com/@lofigirl/live');
    expect(getChannel).toHaveBeenCalledWith('UCBR8-60-B28hp2BmDPdntcQ');
    expect(getLiveStreams).toHaveBeenCalledTimes(1);
    expect(getInfo).toHaveBeenCalledWith('abcDEF12345');
    expect(chat.startCalls).toBe(1);
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTING',
      targetId: '@lofigirl',
      error: null,
    });

    chat.emit('start', {});
    expect(aggregator.getStatus()).toMatchObject({ status: 'CONNECTED', targetId: '@lofigirl' });
    await aggregator.disconnect();
    expect(fake.size).toBe(0);
  });

  it('handle tidak ditemukan / tidak live / video fallback tidak live → ERROR + backoff, lalu pulih saat live', async () => {
    const fake = createFakeTimers();
    let mode = '404';
    const chat = new FakeYouTubeChat();
    const resolveURL = vi.fn(async () => {
      if (mode === '404') throw new Error('Request failed with status code 404');
      if (mode === 'empty') return { payload: { browseId: 'UC-empty', params: 'x' } };
      if (mode === 'notlive') return { payload: { videoId: 'pastVideo11' } };
      return { payload: { videoId: 'liveVideo11' } };
    });
    const getLiveStreams = vi.fn(async () => ({ videos: [] }));
    const getChannel = vi.fn(async (browseId) => (browseId === 'UC-empty' ? { getLiveStreams } : {}));
    const getInfo = vi.fn(async (id) => ({
      basic_info: { id, is_live: id !== 'pastVideo11' },
      getLiveChat: () => chat,
    }));
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => ({ resolveURL, getChannel, getInfo }),
    });

    await aggregator.connect('@Hilang');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      enabled: true,
      targetId: '@hilang',
      error: 'Channel YouTube @hilang tidak ditemukan',
    });
    expect(fake.delays()).toEqual([1000]);
    expect(getInfo).not.toHaveBeenCalled();

    mode = 'empty';
    fake.advance(1000);
    await flush();
    expect(resolveURL).toHaveBeenCalledTimes(2);
    expect(getChannel).toHaveBeenCalledWith('UC-empty');
    expect(getInfo).not.toHaveBeenCalled();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      targetId: '@hilang',
      error: 'Channel YouTube @hilang tidak sedang live',
    });
    expect(fake.delays()).toEqual([2000]);

    mode = 'notlive';
    fake.advance(2000);
    await flush();
    expect(getInfo).toHaveBeenCalledWith('pastVideo11');
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Channel YouTube @hilang tidak sedang live',
    });
    expect(fake.delays()).toEqual([4000]);
    expect(chat.startCalls).toBe(0);

    mode = 'live';
    fake.advance(4000);
    await flush();
    expect(getInfo).toHaveBeenLastCalledWith('liveVideo11');
    expect(chat.startCalls).toBe(1);
    chat.emit('start', {});
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTED',
      targetId: '@hilang',
      error: null,
    });
    expect(fake.size).toBe(0);
    await aggregator.disconnect();
  });

  it('disconnect saat resolusi handle masih pending tidak memanggil getInfo/chat dan tidak menyisakan timer', async () => {
    const deferred = createDeferred();
    const resolveURL = vi.fn(() => deferred.promise);
    const getInfo = vi.fn();
    const fake = createFakeTimers();
    const aggregator = new YouTubeAggregator({
      now: () => T0,
      timers: fake.timers,
      logger: SILENT_LOGGER,
      createInnertube: async () => ({ resolveURL, getInfo }),
    });

    await aggregator.connect('@Budi_88');
    await flush();
    expect(resolveURL).toHaveBeenCalledWith('https://www.youtube.com/@budi_88/live');

    const stopping = aggregator.disconnect();
    deferred.resolve({ payload: { videoId: 'dQw4w9WgXcQ' } });
    await stopping;
    await flush();

    expect(getInfo).not.toHaveBeenCalled();
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(fake.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// TikTok
// ---------------------------------------------------------------------------

class FakeTikTokClient extends FakeEmitter {
  constructor(uniqueId, deferred = createDeferred()) {
    super();
    this.uniqueId = uniqueId;
    this.deferred = deferred;
    this.connectCalls = 0;
    this.disconnectCalls = 0;
  }

  connect() {
    this.connectCalls += 1;
    return this.deferred.promise;
  }

  disconnect() {
    this.disconnectCalls += 1;
    return Promise.resolve();
  }

  resolveConnect() {
    this.deferred.resolve({ state: 'CONNECTED' });
  }

  rejectConnect(error) {
    this.deferred.reject(error);
  }
}

function createTikTokHarness({ getClient } = {}) {
  const fake = createFakeTimers();
  const clients = [];
  const targets = [];
  let factory = getClient ?? ((uniqueId) => new FakeTikTokClient(uniqueId));

  const aggregator = new TikTokAggregator({
    now: () => T0,
    timers: fake.timers,
    logger: SILENT_LOGGER,
    createConnection: async (username) => {
      targets.push(username);
      const client = factory(username);
      if (client) clients.push(client);
      return client;
    },
  });

  return {
    aggregator,
    fake,
    clients,
    targets,
    setFactory(next) {
      factory = next;
    },
  };
}

describe('TikTokAggregator (tiktok-live-connector)', () => {
  it('mewarisi BaseAggregator dengan status awal DISCONNECTED', () => {
    const { aggregator } = createTikTokHarness();
    expect(aggregator).toBeInstanceOf(BaseAggregator);
    expect(aggregator).toBeInstanceOf(TikTokAggregator);
    expect(aggregator.getStatus()).toEqual({
      platform: 'tiktok',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
  });

  it('connect → CONNECTED dan menormalisasi event chat (comment/content)', async () => {
    const { aggregator, clients, targets, fake } = createTikTokHarness();
    const messages = [];
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('@Budi_Store');
    expect(targets).toEqual(['budi_store']);
    expect(aggregator.getStatus()).toEqual({
      platform: 'tiktok',
      enabled: true,
      status: 'CONNECTING',
      targetId: 'budi_store',
      error: null,
    });

    const client = clients[0];
    expect(client.uniqueId).toBe('budi_store');
    client.resolveConnect();
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTED',
      targetId: 'budi_store',
      error: null,
    });

    client.emit('chat', {
      comment: '!bid 180k',
      user: { uniqueId: 'Andi_YT', nickname: 'Andi YT' },
      common: { msgId: 'm-1' },
    });
    expect(messages).toEqual([
      {
        id: 'tiktok_m-1',
        platform: 'tiktok',
        username: 'andi_yt',
        displayName: 'Andi YT',
        message: '!bid 180k',
        timestamp: T0,
      },
    ]);

    // Format alternatif (content) & field opsional.
    client.emit('chat', {
      content: 'BIN',
      user: { unique_id: 'Citra_TW' },
    });
    expect(messages[1]).toMatchObject({
      platform: 'tiktok',
      username: 'citra_tw',
      displayName: 'Citra_TW',
      message: 'BIN',
      timestamp: T0,
    });

    // Data tidak valid / kosong diabaikan tanpa crash.
    client.emit('chat', null);
    client.emit('chat', { comment: '   ', user: { uniqueId: 'andi_yt' } });
    client.emit('chat', { comment: 'halo' });
    expect(messages).toHaveLength(2);
    expect(fake.size).toBe(0);
  });

  it('connect ditolak/offline → ERROR + retry, lalu retry sukses → CONNECTED', async () => {
    const { aggregator, clients, targets, fake } = createTikTokHarness();

    await aggregator.connect('budi_store');
    await flush();
    expect(clients).toHaveLength(1);

    clients[0].rejectConnect(new Error('User is offline'));
    await flush();
    expect(aggregator.getStatus()).toEqual({
      platform: 'tiktok',
      enabled: true,
      status: 'ERROR',
      targetId: 'budi_store',
      error: 'User is offline',
    });
    expect(fake.delays()).toEqual([1000]);
    expect(clients[0].totalListeners()).toBe(0);
    expect(clients[0].disconnectCalls).toBeGreaterThanOrEqual(1);

    fake.advance(1000);
    await flush();
    expect(targets).toEqual(['budi_store', 'budi_store']);
    expect(clients).toHaveLength(2);
    expect(aggregator.getStatus()).toMatchObject({
      status: 'CONNECTING',
      error: null,
      targetId: 'budi_store',
    });

    clients[1].emit('connected', { state: 'CONNECTED' });
    expect(aggregator.getStatus().status).toBe('CONNECTED');
    // Resolve promise setelah event connected tetap aman (idempoten).
    clients[1].resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');
    expect(fake.size).toBe(0);
  });

  it('disconnected, streamEnd, dan error saat live → ERROR + retry backoff', async () => {
    const { aggregator, clients, fake } = createTikTokHarness();
    await aggregator.connect('budi_store');
    clients[0].resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    clients[0].emit('disconnected', { code: 1000, reason: 'websocket closed' });
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Koneksi TikTok terputus: websocket closed',
    });
    expect(fake.delays()).toEqual([1000]);
    expect(clients[0].totalListeners()).toBe(0);

    fake.advance(1000);
    await flush();
    clients[1].resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    clients[1].emit('streamEnd');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Live TikTok berakhir',
    });
    expect(fake.delays()).toEqual([1000]);

    fake.advance(1000);
    await flush();
    clients[2].resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    clients[2].emit('error', new Error('Rate limit'));
    await flush();
    expect(aggregator.getStatus()).toMatchObject({ status: 'ERROR', error: 'Rate limit' });
    expect(fake.delays()).toEqual([1000]);

    // Event dari client lama tidak lagi memengaruhi status.
    clients[2].emit('error', new Error('error kedua'));
    clients[1].emit('streamEnd');
    await flush();
    expect(aggregator.getStatus().error).toBe('Rate limit');
    expect(fake.delays()).toEqual([1000]);
    await aggregator.disconnect();
  });

  it('factory gagal atau client tidak valid ditangani sebagai ERROR + retry', async () => {
    const { aggregator, fake, setFactory } = createTikTokHarness();
    setFactory(() => {
      throw new Error('Library gagal dimuat');
    });

    await aggregator.connect('budi_store');
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Library gagal dimuat',
    });
    expect(fake.delays()).toEqual([1000]);

    // Retry mengembalikan objek tidak valid → ERROR tanpa crash.
    setFactory(() => ({ on() {} }));
    fake.advance(1000);
    await flush();
    expect(aggregator.getStatus()).toMatchObject({
      status: 'ERROR',
      error: 'Client TikTok tidak valid',
    });
    expect(fake.delays()).toEqual([2000]);
    await aggregator.disconnect();
  });

  it('disconnect membatalkan retry, melepas listener, dan mengabaikan event lama', async () => {
    const { aggregator, clients, fake } = createTikTokHarness();
    const messages = [];
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('budi_store');
    clients[0].resolveConnect();
    await flush();
    expect(aggregator.getStatus().status).toBe('CONNECTED');

    await aggregator.disconnect();
    expect(aggregator.getStatus()).toEqual({
      platform: 'tiktok',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(clients[0].totalListeners()).toBe(0);
    expect(clients[0].disconnectCalls).toBe(1);
    expect(fake.size).toBe(0);

    clients[0].emit('chat', {
      comment: '!bid 999k',
      user: { uniqueId: 'andi_yt', nickname: 'Andi' },
    });
    clients[0].emit('error', new Error('stale'));
    clients[0].emit('disconnected', { reason: 'stale' });
    await flush();
    expect(messages).toEqual([]);
    expect(aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(fake.size).toBe(0);

    // Siklus gagal → timer retry → disconnect: timer dibatalkan.
    await aggregator.connect('budi_store');
    clients[1].rejectConnect(new Error('offline'));
    await flush();
    expect(fake.size).toBe(1);
    await aggregator.disconnect();
    expect(fake.size).toBe(0);
    fake.advance(60000);
    await flush();
    expect(clients).toHaveLength(2);
    expect(aggregator.getStatus().status).toBe('DISCONNECTED');
  });

  it('disconnect saat connect() masih pending mengabaikan resolve/reject yang terlambat', async () => {
    const { aggregator, clients, fake } = createTikTokHarness();
    await aggregator.connect('budi_store');
    expect(clients).toHaveLength(1);

    const disconnectPromise = aggregator.disconnect();
    clients[0].resolveConnect();
    await disconnectPromise;
    await flush();

    expect(aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(fake.size).toBe(0);
    expect(clients[0].totalListeners()).toBe(0);

    // Reject terlambat dari percobaan yang sudah dibatalkan tidak menjadwalkan retry.
    const late = createTikTokHarness();
    await late.aggregator.connect('budi_store');
    const promise = late.aggregator.disconnect();
    late.clients[0].rejectConnect(new Error('ConnectCancelledError'));
    await promise;
    await flush();
    expect(late.aggregator.getStatus().status).toBe('DISCONNECTED');
    expect(late.fake.size).toBe(0);
  });

  it('target invalid → ERROR tanpa retry dan tanpa memanggil factory', async () => {
    const { aggregator, targets, fake } = createTikTokHarness();
    await aggregator.connect('@bad user!');
    expect(targets).toEqual([]);
    expect(fake.size).toBe(0);
    expect(aggregator.getStatus()).toMatchObject({
      enabled: true,
      status: 'ERROR',
      error: expect.stringMatching(/Target TikTok tidak valid/),
    });
  });
});

// ---------------------------------------------------------------------------
// Factory default runtime
// ---------------------------------------------------------------------------

describe('createDefaultConnectors', () => {
  it('membuat tiga konektor platform dengan status awal DISCONNECTED dan kredensial Twitch dari env', () => {
    const fake = createFakeTimers();
    const connectors = createDefaultConnectors({
      env: { TWITCH_USERNAME: 'bot', TWITCH_OAUTH: 'oauth:token' },
      timers: fake.timers,
      logger: SILENT_LOGGER,
    });

    expect(Object.keys(connectors).sort()).toEqual(['tiktok', 'twitch', 'youtube']);
    expect(connectors.youtube).toBeInstanceOf(YouTubeAggregator);
    expect(connectors.tiktok).toBeInstanceOf(TikTokAggregator);
    expect(connectors.twitch).toBeInstanceOf(TwitchAggregator);
    expect(connectors.twitch.identity).toEqual({ username: 'bot', password: 'oauth:token' });
    for (const connector of Object.values(connectors)) {
      expect(connector.getStatus()).toMatchObject({ enabled: false, status: 'DISCONNECTED' });
    }

    const anonymous = createDefaultConnectors({
      env: {},
      timers: fake.timers,
      logger: SILENT_LOGGER,
    });
    expect(anonymous.twitch.identity).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Integrasi runtime
// ---------------------------------------------------------------------------

describe('createRuntime — registrasi konektor default', () => {
  it('mendaftarkan tiga konektor asli saat connectors tidak diinjeksi dan memproses connector:toggle', async () => {
    const fake = createFakeTimers();
    const db = createDatabase({ dbPath: ':memory:' });
    const runtime = await createRuntime({
      database: db,
      env: {},
      timers: fake.timers,
      now: () => T0,
      logger: SILENT_LOGGER,
    });

    try {
      expect(runtime.registry.getAggregator('youtube')).toBeInstanceOf(YouTubeAggregator);
      expect(runtime.registry.getAggregator('tiktok')).toBeInstanceOf(TikTokAggregator);
      expect(runtime.registry.getAggregator('twitch')).toBeInstanceOf(TwitchAggregator);

      const emptyStatus = {
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      };
      expect(runtime.registry.getSnapshot()).toEqual({
        youtube: emptyStatus,
        tiktok: emptyStatus,
        twitch: emptyStatus,
      });

      const statuses = [];
      runtime.registry.on('status', (status) => statuses.push(status));

      // Target invalid → ERROR tanpa menyentuh jaringan dan tanpa timer retry.
      expect(
        runtime.registry.toggle({
          platform: 'twitch',
          targetId: '#bad channel!',
          enabled: true,
        }),
      ).toEqual({ ok: true });
      await flush();
      expect(runtime.registry.getStatus('twitch')).toMatchObject({
        platform: 'twitch',
        enabled: true,
        status: 'ERROR',
        error: expect.stringMatching(/Target Twitch tidak valid/),
      });
      expect(fake.size).toBe(0);

      expect(
        runtime.registry.toggle({
          platform: 'youtube',
          targetId: 'https://example.com/bukan-youtube',
          enabled: true,
        }),
      ).toEqual({ ok: true });
      await flush();
      expect(runtime.registry.getStatus('youtube')).toMatchObject({
        platform: 'youtube',
        enabled: true,
        status: 'ERROR',
        error: expect.stringMatching(/Target YouTube tidak valid/),
      });
      expect(fake.size).toBe(0);

      // Toggle off mengembalikan status ke DISCONNECTED.
      runtime.registry.toggle({ platform: 'twitch', enabled: false });
      runtime.registry.toggle({ platform: 'youtube', enabled: false });
      await flush();
      expect(runtime.registry.getSnapshot()).toEqual({
        youtube: emptyStatus,
        tiktok: emptyStatus,
        twitch: emptyStatus,
      });
      expect(statuses.map((status) => `${status.platform}:${status.status}`)).toEqual([
        'twitch:CONNECTING',
        'twitch:ERROR',
        'youtube:CONNECTING',
        'youtube:ERROR',
        'twitch:DISCONNECTED',
        'youtube:DISCONNECTED',
      ]);
    } finally {
      await runtime.close();
    }

    expect(db.open).toBe(false);
    expect(fake.size).toBe(0);
  });

  it('createRuntime({ connectors: {} }) tetap menghormati injeksi objek kosong', async () => {
    const db = createDatabase({ dbPath: ':memory:' });
    const runtime = await createRuntime({
      database: db,
      connectors: {},
      env: {},
      now: () => T0,
      logger: SILENT_LOGGER,
    });
    try {
      expect(runtime.registry.getAggregator('youtube')).toBeNull();
      expect(runtime.registry.getAggregator('tiktok')).toBeNull();
      expect(runtime.registry.getAggregator('twitch')).toBeNull();
      expect(() =>
        runtime.registry.toggle({ platform: 'twitch', targetId: 'budi_88', enabled: true }),
      ).toThrow(/belum tersedia/);
    } finally {
      await runtime.close();
    }
    expect(db.open).toBe(false);
  });
});
