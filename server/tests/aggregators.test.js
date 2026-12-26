import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AggregatorError,
  BaseAggregator,
  CHAT_PLATFORMS,
  CONNECTOR_STATUSES,
  createNormalizedChatMessage,
  normalizeChatUsername,
} from '../src/aggregators/base.js';
import {
  RANDOM_SIMULATOR_MESSAGES,
  SIMULATOR_PLATFORMS,
  Simulator,
  createRandomSimulatorPayload,
  createSimulator,
} from '../src/aggregators/simulator.js';

const T0 = 1_700_000_000_000;

function expectAggregatorError(fn) {
  let thrown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AggregatorError);
  expect(thrown.code).toBe('INVALID_PAYLOAD');
  return thrown;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Normalized Chat Message helper', () => {
  it('menormalisasi platform, username, displayName, timestamp, dan teks asli', () => {
    const message = createNormalizedChatMessage({
      platform: '  YouTube ',
      username: '@@Budi_Santoso',
      displayName: '  Budi Santoso  ',
      message: '  !bid 150k  ',
      timestamp: T0,
      random: () => 'abc12',
    });

    expect(message).toEqual({
      id: `msg_${T0}_abc12`,
      platform: 'youtube',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '  !bid 150k  ',
      timestamp: T0,
    });
  });

  it('id unik berformat msg_<ms>_<acak>; token acak default dari crypto', () => {
    const ids = new Set();
    for (let i = 0; i < 150; i += 1) {
      const message = createNormalizedChatMessage({
        platform: 'tiktok',
        username: 'budi_santoso',
        message: '!bid 50k',
        timestamp: T0,
      });
      expect(message.id).toMatch(new RegExp(`^msg_${T0}_[0-9a-f]+$`));
      expect(message.id.length).toBeGreaterThan(`msg_${T0}_`.length);
      ids.add(message.id);
    }
    expect(ids.size).toBe(150);
  });

  it('memakai id eksplisit bila diberikan dan fallback displayName ke username', () => {
    const explicit = createNormalizedChatMessage({
      id: 'custom-id',
      platform: 'twitch',
      username: 'citra_tw',
      displayName: '   ',
      message: 'BIN',
      timestamp: T0,
      random: () => 'unused',
    });
    expect(explicit.id).toBe('custom-id');
    expect(explicit.displayName).toBe('citra_tw');

    const noDisplayName = createNormalizedChatMessage({
      platform: 'tiktok',
      username: 'andi_yt',
      message: 'halo',
      timestamp: T0,
      random: () => 'tok',
    });
    expect(noDisplayName.displayName).toBe('andi_yt');
  });

  it('timestamp default memakai jam server (Date.now) saat tidak diberikan', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 12345);
    const message = createNormalizedChatMessage({
      platform: 'youtube',
      username: 'andi_yt',
      message: '!bid 100k',
      random: () => 'x',
    });
    expect(message.timestamp).toBe(T0 + 12345);
    expect(message.id).toBe(`msg_${T0 + 12345}_x`);
  });

  it('token acak kosong/undefined tetap menghasilkan id dengan token default', () => {
    const a = createNormalizedChatMessage({
      platform: 'youtube',
      username: 'andi_yt',
      message: 'halo',
      timestamp: T0,
      random: () => '',
    });
    const b = createNormalizedChatMessage({
      platform: 'youtube',
      username: 'andi_yt',
      message: 'halo',
      timestamp: T0,
      random: () => undefined,
    });
    expect(a.id).toMatch(new RegExp(`^msg_${T0}_[0-9a-f]+$`));
    expect(b.id).toMatch(new RegExp(`^msg_${T0}_[0-9a-f]+$`));
    expect(a.id).not.toBe(b.id);
  });

  it('menolak platform/username/message/timestamp tidak valid dengan AggregatorError', () => {
    const base = {
      platform: 'tiktok',
      username: 'budi_santoso',
      message: '!bid 100k',
      timestamp: T0,
    };
    const invalidInputs = [
      { ...base, platform: 'manual' },
      { ...base, platform: 'zoom' },
      { ...base, platform: '' },
      { ...base, platform: 123 },
      { ...base, username: '' },
      { ...base, username: '   ' },
      { ...base, username: '@@' },
      { ...base, username: null },
      { ...base, message: '' },
      { ...base, message: '   ' },
      { ...base, message: null },
      { ...base, message: 50000 },
      { ...base, timestamp: -1 },
      { ...base, timestamp: 1.5 },
      { ...base, timestamp: '1700000000000' },
      { ...base, timestamp: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const input of invalidInputs) {
      expectAggregatorError(() => createNormalizedChatMessage(input));
    }
    expectAggregatorError(() => createNormalizedChatMessage());
  });

  it('normalizeChatUsername: lowercase, trim, dan buang semua @ di depan', () => {
    expect(normalizeChatUsername('  @@Budi_Santoso ')).toBe('budi_santoso');
    expect(normalizeChatUsername('Andi_YT')).toBe('andi_yt');
    expect(normalizeChatUsername(null)).toBe('');
    expect(normalizeChatUsername(undefined)).toBe('');
    expect(normalizeChatUsername('@')).toBe('');
  });
});

describe('BaseAggregator', () => {
  class FakeAggregator extends BaseAggregator {
    constructor(options = {}) {
      super({ platform: 'youtube', ...options });
      this.connectCalls = [];
      this.disconnectCalls = 0;
    }

    async connect(targetId) {
      this.connectCalls.push(targetId);
      this._markConnecting(targetId);
      this._markConnected();
    }

    async disconnect() {
      this.disconnectCalls += 1;
      this._markDisconnected();
    }
  }

  it('konstanta platform & status sesuai kontrak', () => {
    expect(CHAT_PLATFORMS).toEqual(['youtube', 'tiktok', 'twitch']);
    expect(CONNECTOR_STATUSES).toEqual([
      'CONNECTED',
      'CONNECTING',
      'DISCONNECTED',
      'ERROR',
    ]);
  });

  it('status awal DISCONNECTED dan getStatus mengembalikan salinan', () => {
    const aggregator = new FakeAggregator();
    expect(aggregator).toBeInstanceOf(BaseAggregator);
    expect(aggregator.platform).toBe('youtube');
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });

    const snapshot = aggregator.getStatus();
    snapshot.status = 'CONNECTED';
    snapshot.targetId = 'diubah';
    expect(aggregator.getStatus()).toMatchObject({
      status: 'DISCONNECTED',
      targetId: null,
    });
  });

  it('menolak platform di luar youtube/tiktok/twitch', () => {
    expect(() => new BaseAggregator({ platform: 'manual' })).toThrow(AggregatorError);
    expect(() => new BaseAggregator({ platform: 'zoom' })).toThrow(AggregatorError);
    expect(() => new BaseAggregator({ platform: '' })).toThrow(AggregatorError);
    expect(() => new BaseAggregator()).toThrow(AggregatorError);
  });

  it('helper status mengirim event status berurutan dan tidak mengirim duplikat', () => {
    const aggregator = new FakeAggregator({ platform: ' Twitch ' });
    expect(aggregator.platform).toBe('twitch');

    const events = [];
    aggregator.on('status', (status) => events.push(status));

    aggregator._markDisconnected(); // sama dengan status awal → tidak emit
    expect(events).toEqual([]);

    aggregator._markConnecting('channel');
    aggregator._markConnected();
    aggregator._markError(new Error('Timeout'));
    aggregator._markError('Koneksi putus');
    aggregator._markError('   ');
    aggregator._markDisconnected();
    aggregator._markDisconnected();

    expect(events).toEqual([
      { platform: 'twitch', enabled: true, status: 'CONNECTING', targetId: 'channel', error: null },
      { platform: 'twitch', enabled: true, status: 'CONNECTED', targetId: 'channel', error: null },
      { platform: 'twitch', enabled: true, status: 'ERROR', targetId: 'channel', error: 'Timeout' },
      { platform: 'twitch', enabled: true, status: 'ERROR', targetId: 'channel', error: 'Koneksi putus' },
      {
        platform: 'twitch',
        enabled: true,
        status: 'ERROR',
        targetId: 'channel',
        error: 'Terjadi kesalahan konektor',
      },
      {
        platform: 'twitch',
        enabled: false,
        status: 'DISCONNECTED',
        targetId: null,
        error: null,
      },
    ]);
    expect(aggregator.getStatus()).toEqual(events[events.length - 1]);
  });

  it('_markError menangani Error, string, dan nilai lain', () => {
    const aggregator = new FakeAggregator();
    expect(aggregator._markError(new Error('403 Forbidden')).error).toBe('403 Forbidden');
    expect(aggregator._markError({ message: 'bukan Error' }).error).toBe('Terjadi kesalahan konektor');
    expect(aggregator._markError('').error).toBe('Terjadi kesalahan konektor');
    expect(aggregator._markError(null).error).toBe('Terjadi kesalahan konektor');
  });

  it('subclass connect/disconnect memakai helper status dan event message ternormalisasi', async () => {
    const aggregator = new FakeAggregator({ now: () => T0, random: () => 'abc' });
    const statuses = [];
    const messages = [];
    aggregator.on('status', (status) => statuses.push(status));
    aggregator.on('message', (message) => messages.push(message));

    await aggregator.connect('dQw4w9WgXcQ');
    expect(aggregator.connectCalls).toEqual(['dQw4w9WgXcQ']);
    expect(statuses.map((status) => status.status)).toEqual(['CONNECTING', 'CONNECTED']);

    const emitted = aggregator._emitMessage({
      username: '@Andi_YT',
      displayName: 'Andi YT',
      message: '!bid 100k',
    });
    expect(emitted).toEqual({
      id: `msg_${T0}_abc`,
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
      message: '!bid 100k',
      timestamp: T0,
    });
    expect(messages).toEqual([emitted]);

    // Timestamp & id dapat di-override dari pemanggil.
    const custom = aggregator.createMessage({
      username: 'andi_yt',
      message: 'BIN',
      timestamp: T0 + 500,
      id: 'msg_custom',
    });
    expect(custom.timestamp).toBe(T0 + 500);
    expect(custom.id).toBe('msg_custom');
    expect(custom.displayName).toBe('andi_yt');

    await aggregator.disconnect();
    expect(aggregator.disconnectCalls).toBe(1);
    expect(aggregator.getStatus()).toEqual({
      platform: 'youtube',
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
    expect(statuses.map((status) => status.status)).toEqual([
      'CONNECTING',
      'CONNECTED',
      'DISCONNECTED',
    ]);
  });

  it('_emitMessage menolak pesan tidak valid tanpa mengirim event', () => {
    const aggregator = new FakeAggregator({ now: () => T0 });
    const messages = [];
    aggregator.on('message', (message) => messages.push(message));

    expectAggregatorError(() => aggregator._emitMessage({ username: 'andi_yt', message: '   ' }));
    expectAggregatorError(() => aggregator._emitMessage({ username: '@', message: 'halo' }));
    expect(messages).toEqual([]);
  });

  it('method dasar connect/disconnect aman dipanggil (default no-op)', async () => {
    const aggregator = new BaseAggregator({ platform: 'tiktok' });
    await expect(aggregator.connect('some_user')).resolves.toBeUndefined();
    await expect(aggregator.disconnect()).resolves.toBeUndefined();
    expect(aggregator.getStatus()).toMatchObject({
      enabled: false,
      status: 'DISCONNECTED',
    });
  });
});

describe('Simulator komentar', () => {
  it('platform simulator = youtube/tiktok/twitch dan template acak tersedia', () => {
    expect(SIMULATOR_PLATFORMS).toEqual(['youtube', 'tiktok', 'twitch']);
    expect(RANDOM_SIMULATOR_MESSAGES.length).toBeGreaterThan(3);
    expect(RANDOM_SIMULATOR_MESSAGES.every((message) => typeof message === 'string' && message.trim() !== '')).toBe(true);
  });

  it('send manual: field eksplisit dinormalisasi, timestamp server, emit event message', () => {
    const simulator = new Simulator({ now: () => T0, random: () => 0 });
    const events = [];
    simulator.on('message', (message) => events.push(message));

    const message = simulator.send({
      message: '  !bid 150k  ',
      platform: '  TikTok ',
      username: '@@Budi_Santoso',
      displayName: '  Budi Santoso  ',
    });

    expect(message).toMatchObject({
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '  !bid 150k  ',
      timestamp: T0,
    });
    expect(message.id).toMatch(new RegExp(`^msg_${T0}_[0-9a-f]+$`));
    expect(events).toEqual([message]);
  });

  it('field kosong diacak: platform, username, displayName mengikuti RNG', () => {
    const lowest = new Simulator({ now: () => T0, random: () => 0 });
    const first = lowest.send({ message: '!bid 100k' });
    expect(first).toMatchObject({
      platform: 'youtube',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '!bid 100k',
      timestamp: T0,
    });

    const highest = new Simulator({ now: () => T0 + 5, random: () => 0.999999 });
    const last = highest.send({
      message: 'BIN',
      platform: '   ',
      username: '  ',
      displayName: '',
    });
    expect(last).toMatchObject({
      platform: 'twitch',
      username: 'joko_bid',
      displayName: 'Joko Bid',
      message: 'BIN',
      timestamp: T0 + 5,
    });
  });

  it('field eksplisit menimpa hasil acak sebagian', () => {
    const simulator = new Simulator({ now: () => T0, random: () => 0 });
    const message = simulator.send({
      message: 'ob 100',
      platform: 'twitch',
      username: '@Andi_YT',
    });
    expect(message).toMatchObject({
      platform: 'twitch',
      username: 'andi_yt',
      displayName: 'Budi Santoso', // displayName kosong → acak
      message: 'ob 100',
    });
  });

  it('menolak payload simulator tidak valid dengan INVALID_PAYLOAD tanpa event', () => {
    const simulator = new Simulator({ now: () => T0, random: () => 0 });
    const events = [];
    simulator.on('message', (message) => events.push(message));

    const invalidPayloads = [
      undefined,
      null,
      [],
      'halo',
      123,
      {},
      { message: '' },
      { message: '   ' },
      { message: 123 },
      { message: null },
      { message: '!bid 100k', platform: 'manual' },
      { message: '!bid 100k', platform: 'zoom' },
      { message: '!bid 100k', platform: 123 },
      { message: '!bid 100k', platform: '!bid' },
      { message: '!bid 100k', username: 123 },
      { message: '!bid 100k', username: '@' },
      { message: '!bid 100k', username: '@@' },
      { message: '!bid 100k', displayName: 123 },
      { message: '!bid 100k', displayName: ['Budi'] },
    ];
    for (const payload of invalidPayloads) {
      expectAggregatorError(() => simulator.send(payload));
    }
    expect(events).toEqual([]);
  });

  it('createRandomSimulatorPayload menghasilkan payload acak yang valid', () => {
    const low = createRandomSimulatorPayload({ random: () => 0 });
    expect(low).toEqual({
      platform: 'youtube',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: RANDOM_SIMULATOR_MESSAGES[0],
    });

    const high = createRandomSimulatorPayload({ random: () => 0.999999 });
    expect(high).toEqual({
      platform: 'twitch',
      username: 'joko_bid',
      displayName: 'Joko Bid',
      message: RANDOM_SIMULATOR_MESSAGES[RANDOM_SIMULATOR_MESSAGES.length - 1],
    });

    for (let i = 0; i < 50; i += 1) {
      const payload = createRandomSimulatorPayload();
      expect(['youtube', 'tiktok', 'twitch']).toContain(payload.platform);
      expect(payload.username).toMatch(/^[a-z0-9_]+$/);
      expect(payload.displayName.length).toBeGreaterThan(0);
      expect(RANDOM_SIMULATOR_MESSAGES).toContain(payload.message);
    }
  });

  it('sendRandom mengirim pesan acak dan dapat di-override', () => {
    const simulator = createSimulator({ now: () => T0, random: () => 0 });
    expect(simulator).toBeInstanceOf(Simulator);
    const events = [];
    simulator.on('message', (message) => events.push(message));

    const randomMessage = simulator.sendRandom();
    expect(randomMessage).toMatchObject({
      platform: 'youtube',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: RANDOM_SIMULATOR_MESSAGES[0],
      timestamp: T0,
    });

    const overridden = simulator.sendRandom({
      message: 'BIN',
      platform: 'tiktok',
      username: 'Citra_TW',
      displayName: 'Citra',
    });
    expect(overridden).toMatchObject({
      platform: 'tiktok',
      username: 'citra_tw',
      displayName: 'Citra',
      message: 'BIN',
    });
    expect(events).toEqual([randomMessage, overridden]);

    expectAggregatorError(() => simulator.sendRandom('bukan objek'));
    expect(events).toHaveLength(2);
  });
});
