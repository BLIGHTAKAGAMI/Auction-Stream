import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACK_TIMEOUT_MS,
  normalizeAck,
  SOCKET_EVENTS,
  useSocket,
} from './useSocket';
import { DEFAULT_SETTINGS, EMPTY_AUCTION_STATE } from '../utils/constants';

class FakeSocket {
  constructor() {
    this.connected = true;
    this.listeners = new Map();
    this.emitted = [];
    this.disconnected = false;
  }

  on(event, handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
  }

  off(event, handler) {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(
      event,
      list.filter((item) => item !== handler),
    );
  }

  emit(event, ...args) {
    this.emitted.push([event, ...args]);
  }

  disconnect() {
    this.disconnected = true;
    this.connected = false;
  }

  trigger(event, ...args) {
    for (const handler of [...(this.listeners.get(event) ?? [])]) {
      handler(...args);
    }
  }

  listenerCount(event) {
    return (this.listeners.get(event) ?? []).length;
  }
}

function setupHook(role = 'dashboard', options = {}) {
  const socket = new FakeSocket();
  const factory = vi.fn(() => socket);
  const handlers = options.handlers ?? {};
  const hook = renderHook(
    ({ currentRole = role, currentHandlers = handlers }) =>
      useSocket(currentRole, { socketFactory: factory, ...options, handlers: currentHandlers }),
    { initialProps: { currentRole: role, currentHandlers: handlers } },
  );
  return { socket, factory, hook };
}

function makeState(overrides = {}) {
  return {
    ...EMPTY_AUCTION_STATE,
    auctionId: 7,
    status: 'LIVE',
    itemName: 'Keyboard',
    openBid: 100000,
    bidIncrement: 10000,
    durationSeconds: 180,
    remainingSeconds: 42,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('normalizeAck', () => {
  it('mempertahankan ack sukses dan menyeragamkan ack gagal', () => {
    expect(normalizeAck({ ok: true, extra: 1 })).toEqual({ ok: true, extra: 1 });
    expect(normalizeAck({ ok: false, error: { code: 'INVALID_STATE', message: 'Salah' } })).toEqual({
      ok: false,
      error: { code: 'INVALID_STATE', message: 'Salah' },
    });
    expect(normalizeAck({ ok: false, error: {} })).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Permintaan gagal diproses server' },
    });
    expect(normalizeAck(null)).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Respons server tidak valid' },
    });
  });
});

describe('useSocket — koneksi & langganan event', () => {
  it('dashboard: memakai auth.role dashboard dan mendaftarkan seluruh event', () => {
    const { socket, factory, hook } = setupHook('dashboard');
    expect(factory).toHaveBeenCalledWith({ auth: { role: 'dashboard' } });
    expect(hook.result.current.connected).toBe(true);
    for (const event of Object.values(SOCKET_EVENTS)) {
      expect(socket.listenerCount(event)).toBe(1);
    }
    expect(socket.listenerCount('connect')).toBe(1);
    expect(socket.listenerCount('disconnect')).toBe(1);
    expect(socket.listenerCount('connect_error')).toBe(1);
  });

  it('overlay: memakai auth.role overlay dan tidak mendaftarkan event khusus dashboard', () => {
    const { socket, factory } = setupHook('overlay');
    expect(factory).toHaveBeenCalledWith({ auth: { role: 'overlay' } });
    expect(socket.listenerCount(SOCKET_EVENTS.STATE_UPDATE)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.SETTINGS_UPDATE)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.TIMER_TICK)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.TIMER_EXTENDED)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.BID_ACCEPTED)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.AUCTION_SOLD)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.AUCTION_CANCELLED)).toBe(1);
    expect(socket.listenerCount(SOCKET_EVENTS.BID_REJECTED)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.CONNECTOR_STATUS)).toBe(0);
    expect(socket.listenerCount(SOCKET_EVENTS.BLACKLIST_UPDATE)).toBe(0);
  });

  it('role tidak dikenal diperlakukan sebagai dashboard', () => {
    const { factory } = setupHook('admin');
    expect(factory).toHaveBeenCalledWith({ auth: { role: 'dashboard' } });
  });

  it('state:update memperbarui snapshot & remainingSeconds lalu memanggil handler', () => {
    const onStateUpdate = vi.fn();
    const { socket, hook } = setupHook('dashboard', { handlers: { onStateUpdate } });
    const snapshot = makeState({ remainingSeconds: 37 });

    act(() => socket.trigger(SOCKET_EVENTS.STATE_UPDATE, snapshot));

    expect(hook.result.current.state).toEqual(snapshot);
    expect(hook.result.current.remainingSeconds).toBe(37);
    expect(onStateUpdate).toHaveBeenCalledWith(snapshot);
  });

  it('timer:tick hanya berlaku saat LIVE dan auctionId cocok', () => {
    const onTimerTick = vi.fn();
    const { socket, hook } = setupHook('dashboard', { handlers: { onTimerTick } });
    act(() => socket.trigger(SOCKET_EVENTS.STATE_UPDATE, makeState({ remainingSeconds: 42 })));

    act(() =>
      socket.trigger(SOCKET_EVENTS.TIMER_TICK, {
        auctionId: 7,
        remainingSeconds: 41,
        status: 'LIVE',
      }),
    );
    expect(hook.result.current.remainingSeconds).toBe(41);
    expect(onTimerTick).toHaveBeenCalledTimes(1);

    // auctionId berbeda → diabaikan
    act(() =>
      socket.trigger(SOCKET_EVENTS.TIMER_TICK, {
        auctionId: 99,
        remainingSeconds: 5,
        status: 'LIVE',
      }),
    );
    expect(hook.result.current.remainingSeconds).toBe(41);
    expect(onTimerTick).toHaveBeenCalledTimes(1);

    // status bukan LIVE → diabaikan
    act(() => socket.trigger(SOCKET_EVENTS.STATE_UPDATE, makeState({ status: 'PAUSED', remainingSeconds: 30 })));
    act(() =>
      socket.trigger(SOCKET_EVENTS.TIMER_TICK, {
        auctionId: 7,
        remainingSeconds: 12,
        status: 'LIVE',
      }),
    );
    expect(hook.result.current.remainingSeconds).toBe(30);
    expect(onTimerTick).toHaveBeenCalledTimes(1);
  });

  it('timer:extended memperbarui remainingSeconds dan memanggil handler', () => {
    const onTimerExtended = vi.fn();
    const { socket, hook } = setupHook('dashboard', { handlers: { onTimerExtended } });
    act(() => socket.trigger(SOCKET_EVENTS.STATE_UPDATE, makeState({ remainingSeconds: 8 })));
    const payload = { auctionId: 7, addedSeconds: 15, remainingSeconds: 23, lastExtendedAt: 123 };
    act(() => socket.trigger(SOCKET_EVENTS.TIMER_EXTENDED, payload));
    expect(hook.result.current.remainingSeconds).toBe(23);
    expect(onTimerExtended).toHaveBeenCalledWith(payload);
  });

  it('meneruskan bid:accepted, auction:sold, auction:cancelled, dan bid:rejected ke handler', () => {
    const handlers = {
      onBidAccepted: vi.fn(),
      onBidRejected: vi.fn(),
      onAuctionSold: vi.fn(),
      onAuctionCancelled: vi.fn(),
    };
    const { socket } = setupHook('dashboard', { handlers });
    const accepted = { auctionId: 7, bid: { id: 1, amount: 150000 }, isBin: false };
    const rejected = { platform: 'youtube', username: 'x', reason: 'BID_TOO_LOW' };
    const sold = { auctionId: 7, reason: 'TIMER' };
    const cancelled = { auctionId: 7, reason: 'NO_BIDS' };

    act(() => {
      socket.trigger(SOCKET_EVENTS.BID_ACCEPTED, accepted);
      socket.trigger(SOCKET_EVENTS.BID_REJECTED, rejected);
      socket.trigger(SOCKET_EVENTS.AUCTION_SOLD, sold);
      socket.trigger(SOCKET_EVENTS.AUCTION_CANCELLED, cancelled);
    });

    expect(handlers.onBidAccepted).toHaveBeenCalledWith(accepted);
    expect(handlers.onBidRejected).toHaveBeenCalledWith(rejected);
    expect(handlers.onAuctionSold).toHaveBeenCalledWith(sold);
    expect(handlers.onAuctionCancelled).toHaveBeenCalledWith(cancelled);
  });

  it('connector:status dan blacklist:update memperbarui state dashboard', () => {
    const onConnectorStatus = vi.fn();
    const onBlacklistUpdate = vi.fn();
    const { socket, hook } = setupHook('dashboard', {
      handlers: { onConnectorStatus, onBlacklistUpdate },
    });

    act(() =>
      socket.trigger(SOCKET_EVENTS.CONNECTOR_STATUS, {
        platform: 'youtube',
        enabled: true,
        status: 'CONNECTING',
        targetId: 'abc',
        error: null,
      }),
    );
    expect(hook.result.current.connectors.youtube).toMatchObject({
      platform: 'youtube',
      status: 'CONNECTING',
      targetId: 'abc',
    });
    expect(onConnectorStatus).toHaveBeenCalledTimes(1);

    const list = [{ id: 1, platform: 'tiktok', username: 'budi' }];
    act(() => socket.trigger(SOCKET_EVENTS.BLACKLIST_UPDATE, { blacklist: list }));
    expect(hook.result.current.blacklist).toEqual(list);
    expect(onBlacklistUpdate).toHaveBeenCalledWith(list);

    act(() => socket.trigger(SOCKET_EVENTS.BLACKLIST_UPDATE, {}));
    expect(hook.result.current.blacklist).toEqual([]);
  });

  it('event connect/disconnect/connect_error memperbarui status koneksi', () => {
    const { socket, hook } = setupHook('dashboard');
    act(() => socket.trigger('disconnect', 'transport close'));
    expect(hook.result.current.connected).toBe(false);
    act(() => socket.trigger('connect_error', new Error('ECONNREFUSED')));
    expect(hook.result.current.connectionError).toBe('ECONNREFUSED');
    act(() => socket.trigger('connect'));
    expect(hook.result.current.connected).toBe(true);
    expect(hook.result.current.connectionError).toBeNull();
    act(() => hook.result.current.clearConnectionError());
    expect(hook.result.current.connectionError).toBeNull();
  });

  it('memakai handler terbaru tanpa mendaftarkan ulang listener', () => {
    const first = vi.fn();
    const second = vi.fn();
    const socket = new FakeSocket();
    const factory = vi.fn(() => socket);
    const { rerender } = renderHook(
      ({ handler }) => useSocket('dashboard', { socketFactory: factory, handlers: { onBidAccepted: handler } }),
      { initialProps: { handler: first } },
    );
    rerender({ handler: second });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(socket.listenerCount(SOCKET_EVENTS.BID_ACCEPTED)).toBe(1);

    act(() => socket.trigger(SOCKET_EVENTS.BID_ACCEPTED, { bid: { id: 1 } }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ bid: { id: 1 } });
  });
  it('mengirim hostKey hanya untuk dashboard, memperbarui settings dari settings:update, dan menandai authError saat UNAUTHORIZED', () => {
    const onSettingsUpdate = vi.fn();
    const { socket: dashSocket, factory: dashFactory, hook: dashHook } = setupHook('dashboard', {
      hostKey: 'secret-host-key',
      handlers: { onSettingsUpdate },
    });

    expect(dashFactory).toHaveBeenCalledWith({
      auth: { role: 'dashboard', hostKey: 'secret-host-key' },
    });
    expect(dashHook.result.current.settings).toEqual(DEFAULT_SETTINGS);
    expect(dashHook.result.current.authError).toBe(false);

    const updatedSettings = {
      language: 'en',
      currency: { type: 'text', value: 'USD', position: 'prefix', thousandSeparator: ',' },
      overlay: { position: 'top', compact: true },
    };
    act(() => dashSocket.trigger(SOCKET_EVENTS.SETTINGS_UPDATE, updatedSettings));
    expect(dashHook.result.current.settings).toEqual(updatedSettings);
    expect(onSettingsUpdate).toHaveBeenCalledWith(updatedSettings);

    act(() => dashSocket.trigger('connect_error', new Error('UNAUTHORIZED')));
    expect(dashHook.result.current.authError).toBe(true);
    expect(dashHook.result.current.connectionError).toBe('UNAUTHORIZED');

    act(() => dashSocket.trigger('connect'));
    expect(dashHook.result.current.authError).toBe(false);
    expect(dashHook.result.current.connectionError).toBeNull();

    const { factory: overlayFactory } = setupHook('overlay', {
      hostKey: 'secret-host-key',
    });
    expect(overlayFactory).toHaveBeenCalledWith({ auth: { role: 'overlay' } });
  });
});

describe('useSocket — emitAction & cleanup', () => {
  it('mengirim event tanpa payload hanya dengan callback ack', async () => {
    const { socket, hook } = setupHook('dashboard');
    const promise = hook.result.current.emitAction('auction:pause');
    expect(socket.emitted).toHaveLength(1);
    expect(socket.emitted[0][0]).toBe('auction:pause');
    expect(typeof socket.emitted[0][1]).toBe('function');

    socket.emitted[0][1]({ ok: true });
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it('mengirim event dengan payload lalu menunggu ack', async () => {
    const { socket, hook } = setupHook('dashboard');
    const promise = hook.result.current.emitAction('auction:start', { itemName: 'X' });
    expect(socket.emitted[0][0]).toBe('auction:start');
    expect(socket.emitted[0][1]).toEqual({ itemName: 'X' });
    expect(typeof socket.emitted[0][2]).toBe('function');

    socket.emitted[0][2]({ ok: false, error: { code: 'INVALID_PAYLOAD', message: 'Salah' } });
    await expect(promise).resolves.toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'Salah' },
    });
  });

  it('mengembalikan SOCKET_DISCONNECTED bila socket belum terhubung', async () => {
    const { socket, hook } = setupHook('dashboard');
    socket.connected = false;
    await expect(hook.result.current.emitAction('auction:pause')).resolves.toEqual({
      ok: false,
      error: { code: 'SOCKET_DISCONNECTED', message: 'Tidak terhubung ke server' },
    });
    expect(socket.emitted).toHaveLength(0);
  });

  it('mengembalikan ACK_TIMEOUT bila server tidak membalas', async () => {
    vi.useFakeTimers();
    const { hook } = setupHook('dashboard');
    const promise = hook.result.current.emitAction('auction:pause');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
    });
    await expect(promise).resolves.toEqual({
      ok: false,
      error: { code: 'ACK_TIMEOUT', message: 'Server tidak merespons permintaan' },
    });
  });

  it('menolak permintaan tertunda dan melepas semua listener saat unmount', async () => {
    const { socket, hook, factory } = setupHook('dashboard');
    const pending = hook.result.current.emitAction('auction:pause');
    expect(socket.listenerCount(SOCKET_EVENTS.STATE_UPDATE)).toBe(1);

    hook.unmount();

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { code: 'SOCKET_DISCONNECTED', message: 'Koneksi ke server terputus' },
    });
    expect(socket.disconnected).toBe(true);
    for (const event of Object.values(SOCKET_EVENTS)) {
      expect(socket.listenerCount(event)).toBe(0);
    }
    expect(socket.listenerCount('connect')).toBe(0);
    expect(socket.listenerCount('disconnect')).toBe(0);
    expect(socket.listenerCount('connect_error')).toBe(0);
    expect(factory).toHaveBeenCalledTimes(1);
  });
});
