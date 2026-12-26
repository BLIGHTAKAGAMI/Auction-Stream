import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/index.js';
import { createRepository } from '../src/db/repository.js';
import { createStateManager, StateError } from '../src/engine/stateManager.js';

const T0 = 1_700_000_000_000;
const BASE_START = {
  itemName: 'Mechanical Keyboard Custom 65%',
  openBid: 100000,
  bidIncrement: 10000,
  durationSeconds: 60,
  binPrice: 500000,
};
const EVENT_NAMES = [
  'state:update',
  'bid:accepted',
  'bid:rejected',
  'timer:tick',
  'timer:extended',
  'auction:sold',
  'auction:cancelled',
  'blacklist:update',
];

let db;
let repo;
let manager;
let events;
let chatSeq;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  db = createDatabase({ dbPath: ':memory:' });
  repo = createRepository(db);
  manager = createStateManager({ repository: repo, now: () => Date.now() });
  events = [];
  chatSeq = 0;
  for (const name of EVENT_NAMES) {
    manager.on(name, (payload) => events.push({ name, payload }));
  }
});

afterEach(() => {
  manager.shutdown();
  db.close();
  vi.useRealTimers();
});

function start(overrides = {}) {
  return manager.startAuction({ ...BASE_START, ...overrides });
}

function clearEvents() {
  events.length = 0;
}

function names() {
  return events.map((event) => event.name);
}

function payloads(name) {
  return events.filter((event) => event.name === name).map((event) => event.payload);
}

function lastPayload(name) {
  const list = payloads(name);
  return list[list.length - 1];
}

function chat(
  message,
  {
    platform = 'tiktok',
    username = 'budi_santoso',
    displayName = 'Budi Santoso',
    target = manager,
  } = {},
) {
  chatSeq += 1;
  return target.processChatMessage({
    id: `msg_${chatSeq}`,
    platform,
    username,
    displayName,
    message,
    timestamp: target.now(),
  });
}

function expectStateError(fn, code) {
  let thrown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(StateError);
  expect(thrown.code).toBe(code);
  return thrown;
}

describe('startAuction', () => {
  it('memulai dari IDLE dengan default lengkap, persist DB, timer 1, dan satu state:update', () => {
    const idle = manager.getState();
    expect(idle).toEqual({
      auctionId: null,
      status: 'IDLE',
      itemName: null,
      openBid: null,
      bidIncrement: null,
      binPrice: null,
      durationSeconds: null,
      allowPlainNumber: null,
      plainNumberMultiplier: null,
      antiTypoCapMultiplier: null,
      antiSnipeThresholdSec: null,
      antiSnipeExtendSec: null,
      currentHighestBid: null,
      minNextBid: null,
      highestBidder: null,
      topBidders: [],
      remainingSeconds: 0,
      lastExtendedAt: null,
      startedAt: null,
      endedAt: null,
    });

    const snapshot = start();

    const expected = {
      auctionId: 1,
      status: 'LIVE',
      itemName: BASE_START.itemName,
      openBid: 100000,
      bidIncrement: 10000,
      binPrice: 500000,
      durationSeconds: 60,
      allowPlainNumber: true,
      plainNumberMultiplier: 1000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
      currentHighestBid: null,
      minNextBid: 100000,
      highestBidder: null,
      topBidders: [],
      remainingSeconds: 60,
      lastExtendedAt: null,
      startedAt: T0,
      endedAt: null,
    };
    expect(snapshot).toEqual(expected);
    expect(manager.getState()).toEqual(expected);
    expect(names()).toEqual(['state:update']);
    expect(lastPayload('state:update')).toEqual(expected);
    expect(vi.getTimerCount()).toBe(1);

    expect(repo.getAuctionById(1)).toMatchObject({
      id: 1,
      itemName: BASE_START.itemName,
      openBid: 100000,
      bidIncrement: 10000,
      binPrice: 500000,
      durationSeconds: 60,
      allowPlainNumber: true,
      plainNumberMultiplier: 1000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
      status: 'LIVE',
      finalPrice: null,
      winnerUsername: null,
      startedAt: T0,
      endedAt: null,
      bidCount: 0,
    });
  });

  it('menerima pengaturan kustom dan menyimpannya ke state + DB', () => {
    const snapshot = start({
      itemName: '  Mouse Wireless  ',
      openBid: 50000,
      bidIncrement: 5000,
      durationSeconds: 30,
      binPrice: null,
      allowPlainNumber: false,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 0,
    });

    expect(snapshot).toMatchObject({
      itemName: 'Mouse Wireless',
      openBid: 50000,
      bidIncrement: 5000,
      durationSeconds: 30,
      binPrice: null,
      allowPlainNumber: false,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 0,
      minNextBid: 50000,
      remainingSeconds: 30,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      itemName: 'Mouse Wireless',
      binPrice: null,
      allowPlainNumber: false,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 0,
    });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['array', []],
    ['string', 'start'],
    ['itemName kosong', { ...BASE_START, itemName: '   ' }],
    ['itemName bukan string', { ...BASE_START, itemName: 123 }],
    ['itemName > 120 karakter', { ...BASE_START, itemName: 'a'.repeat(121) }],
    ['openBid 0', { ...BASE_START, openBid: 0 }],
    ['openBid negatif', { ...BASE_START, openBid: -1000 }],
    ['openBid pecahan', { ...BASE_START, openBid: 1000.5 }],
    ['openBid string', { ...BASE_START, openBid: '100000' }],
    ['openBid hilang', { ...BASE_START, openBid: undefined }],
    ['bidIncrement 0', { ...BASE_START, bidIncrement: 0 }],
    ['bidIncrement pecahan', { ...BASE_START, bidIncrement: 0.5 }],
    ['durationSeconds 0', { ...BASE_START, durationSeconds: 0 }],
    ['durationSeconds 86401', { ...BASE_START, durationSeconds: 86401 }],
    ['durationSeconds pecahan', { ...BASE_START, durationSeconds: 1.5 }],
    ['durationSeconds string', { ...BASE_START, durationSeconds: '60' }],
    ['binPrice sama dengan openBid', { ...BASE_START, binPrice: 100000 }],
    ['binPrice di bawah openBid', { ...BASE_START, binPrice: 50000 }],
    ['binPrice 0', { ...BASE_START, binPrice: 0 }],
    ['binPrice pecahan', { ...BASE_START, binPrice: 500000.5 }],
    ['binPrice string', { ...BASE_START, binPrice: '500000' }],
    ['allowPlainNumber bukan boolean', { ...BASE_START, allowPlainNumber: 'true' }],
    ['plainNumberMultiplier 500', { ...BASE_START, plainNumberMultiplier: 500 }],
    ['plainNumberMultiplier 0', { ...BASE_START, plainNumberMultiplier: 0 }],
    ['antiTypoCapMultiplier negatif', { ...BASE_START, antiTypoCapMultiplier: -1 }],
    ['antiTypoCapMultiplier pecahan', { ...BASE_START, antiTypoCapMultiplier: 1.5 }],
    ['antiSnipeThresholdSec negatif', { ...BASE_START, antiSnipeThresholdSec: -1 }],
    ['antiSnipeExtendSec pecahan', { ...BASE_START, antiSnipeExtendSec: 1.2 }],
  ])('menolak payload tidak valid: %s → INVALID_PAYLOAD tanpa efek samping', (_label, payload) => {
    expectStateError(() => manager.startAuction(payload), 'INVALID_PAYLOAD');

    expect(manager.getState().status).toBe('IDLE');
    expect(events).toEqual([]);
    expect(repo.getHistory()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('menolak start saat LIVE/PAUSED dan menerima start baru setelah CANCELLED', () => {
    start();
    clearEvents();

    expectStateError(() => start({ itemName: 'Lain' }), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(manager.getState()).toMatchObject({
      auctionId: 1,
      status: 'LIVE',
      itemName: BASE_START.itemName,
      remainingSeconds: 60,
    });
    expect(repo.getHistory()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    manager.pause();
    clearEvents();
    expectStateError(() => start({ itemName: 'Lain' }), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(manager.getState()).toMatchObject({ auctionId: 1, status: 'PAUSED', remainingSeconds: 60 });
    expect(vi.getTimerCount()).toBe(0);

    manager.resume();
    manager.stop(); // tanpa bid → CANCELLED HOST_STOP
    clearEvents();

    const second = start({ itemName: 'Mouse', openBid: 50000, bidIncrement: 5000, durationSeconds: 30, binPrice: null });
    expect(second).toMatchObject({ auctionId: 2, status: 'LIVE', itemName: 'Mouse', remainingSeconds: 30 });
    expect(names()).toEqual(['state:update']);
    expect(repo.getHistory().map((row) => row.id)).toEqual([2, 1]);
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'CANCELLED', endReason: 'HOST_STOP' });
    expect(vi.getTimerCount()).toBe(1);
  });

  it('start baru setelah SOLD membuat sesi baru tanpa mengubah riwayat lelang lama', () => {
    start({ binPrice: null });
    chat('!bid 100k');
    manager.stop(); // SOLD HOST_STOP
    clearEvents();

    const second = start({
      itemName: 'Mouse Wireless',
      openBid: 50000,
      bidIncrement: 5000,
      durationSeconds: 30,
      binPrice: null,
    });

    expect(second).toMatchObject({ auctionId: 2, status: 'LIVE', itemName: 'Mouse Wireless', startedAt: T0 });
    expect(second.currentHighestBid).toBeNull();
    expect(second.topBidders).toEqual([]);
    expect(names()).toEqual(['state:update']);
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      endReason: 'HOST_STOP',
      bidCount: 1,
    });
    expect(repo.getAuctionById(2)).toMatchObject({ status: 'LIVE', bidCount: 0 });
    expect(repo.getValidBids(1)).toHaveLength(1);
    expect(repo.getValidBids(2)).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe('timer, pause, resume, stop, resetTimer', () => {
  it('timer:tick tiap detik saat LIVE; tanpa bid → CANCELLED NO_BIDS saat habis', () => {
    start({ durationSeconds: 5, binPrice: null });
    clearEvents();

    vi.advanceTimersByTime(1000);
    expect(names()).toEqual(['timer:tick']);
    expect(lastPayload('timer:tick')).toEqual({ auctionId: 1, remainingSeconds: 4, status: 'LIVE' });
    expect(manager.getState().remainingSeconds).toBe(4);

    vi.advanceTimersByTime(3000);
    expect(payloads('timer:tick').map((tick) => tick.remainingSeconds)).toEqual([4, 3, 2, 1]);
    expect(payloads('state:update')).toEqual([]); // tick bukan mutasi state
    expect(manager.getState()).toMatchObject({ status: 'LIVE', remainingSeconds: 1 });

    clearEvents();
    vi.advanceTimersByTime(1000); // tepat jatuh tempo

    expect(names()).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('state:update')).toMatchObject({
      auctionId: 1,
      status: 'CANCELLED',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: T0 + 5000,
    });
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'NO_BIDS',
      endedAt: T0 + 5000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'CANCELLED',
      finalPrice: null,
      winnerUsername: null,
      winnerDisplayName: null,
      winnerPlatform: null,
      endReason: 'NO_BIDS',
      endedAt: T0 + 5000,
      bidCount: 0,
    });
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    vi.advanceTimersByTime(10000);
    expect(events).toEqual([]);
  });

  it('timer habis dengan bid → SOLD TIMER; bid setelahnya ditolak AUCTION_NOT_LIVE', () => {
    start({ durationSeconds: 5, binPrice: null, antiSnipeThresholdSec: 0 });
    expect(chat('!bid 100k').accepted).toBe(true);
    clearEvents();

    vi.advanceTimersByTime(4000);
    expect(payloads('timer:tick').map((tick) => tick.remainingSeconds)).toEqual([4, 3, 2, 1]);
    expect(manager.getState()).toMatchObject({ status: 'LIVE', remainingSeconds: 1 });

    vi.advanceTimersByTime(999);
    expect(manager.getState().status).toBe('LIVE');
    clearEvents();

    vi.advanceTimersByTime(1);
    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('state:update')).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 100000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: T0 + 5000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'TIMER',
      endedAt: T0 + 5000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      winnerDisplayName: 'Budi Santoso',
      winnerPlatform: 'tiktok',
      endReason: 'TIMER',
      endedAt: T0 + 5000,
      bidCount: 1,
    });
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    const late = chat('!bid 110k', { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' });
    expect(late).toEqual({ accepted: false, ignored: false, reason: 'AUCTION_NOT_LIVE' });
    expect(names()).toEqual(['bid:rejected']);
    expect(lastPayload('bid:rejected')).toEqual({
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
      message: '!bid 110k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0 + 5000,
    });
    expect(manager.getState().currentHighestBid).toBe(100000);
    expect(repo.getValidBids(1)).toHaveLength(1);
  });

  it('PAUSE membekukan timer tanpa tick; RESUME melanjutkan dan expiry tepat waktu', () => {
    start({ durationSeconds: 5, binPrice: null });
    clearEvents();

    vi.advanceTimersByTime(2200);
    expect(payloads('timer:tick').map((tick) => tick.remainingSeconds)).toEqual([4, 3]);
    clearEvents();

    const paused = manager.pause();
    expect(paused).toMatchObject({
      status: 'PAUSED',
      remainingSeconds: 3, // ceil(2800ms / 1000)
      minNextBid: 100000,
      endedAt: null,
    });
    expect(names()).toEqual(['state:update']);
    expect(repo.getAuctionById(1).status).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    vi.advanceTimersByTime(10000);
    expect(events).toEqual([]);
    expect(manager.getState()).toMatchObject({ status: 'PAUSED', remainingSeconds: 3 });

    const resumed = manager.resume(); // sekarang T0 + 12200 → deadline T0 + 15000
    expect(resumed).toMatchObject({ status: 'LIVE', remainingSeconds: 3, minNextBid: 100000 });
    expect(names()).toEqual(['state:update']);
    expect(repo.getAuctionById(1).status).toBe('LIVE');
    expect(vi.getTimerCount()).toBe(1);

    clearEvents();
    vi.advanceTimersByTime(1000); // remaining 1800ms
    expect(lastPayload('timer:tick')).toEqual({ auctionId: 1, remainingSeconds: 2, status: 'LIVE' });
    vi.advanceTimersByTime(1000); // remaining 800ms
    expect(lastPayload('timer:tick')).toEqual({ auctionId: 1, remainingSeconds: 1, status: 'LIVE' });

    vi.advanceTimersByTime(800); // tepat T0 + 15000
    expect(names().slice(-2)).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({ auctionId: 1, reason: 'NO_BIDS', endedAt: T0 + 15000 });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'CANCELLED', endedAt: T0 + 15000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pause/resume menolak transisi status yang salah tanpa efek samping', () => {
    expectStateError(() => manager.pause(), 'INVALID_STATE');
    expectStateError(() => manager.resume(), 'INVALID_STATE');
    expect(events).toEqual([]);

    start();
    clearEvents();
    expectStateError(() => manager.resume(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);

    manager.pause();
    clearEvents();
    expectStateError(() => manager.pause(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    manager.resume();
    manager.stop();
    clearEvents();
    expectStateError(() => manager.pause(), 'INVALID_STATE');
    expectStateError(() => manager.resume(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(manager.getState().status).toBe('CANCELLED');
  });

  it('STOP tanpa bid → CANCELLED HOST_STOP; dengan bid → SOLD HOST_STOP; timer dibersihkan', () => {
    start();
    clearEvents();
    manager.stop();

    expect(names()).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({ auctionId: 1, reason: 'HOST_STOP', endedAt: T0 });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'CANCELLED', endReason: 'HOST_STOP', endedAt: T0 });
    expect(vi.getTimerCount()).toBe(0);

    const second = start({ binPrice: null });
    expect(second.auctionId).toBe(2);
    chat('!bid 100k');
    clearEvents();
    vi.advanceTimersByTime(5000);
    clearEvents();
    manager.stop();

    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 2,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'HOST_STOP',
      endedAt: T0 + 5000,
    });
    expect(manager.getState()).toMatchObject({ status: 'SOLD', remainingSeconds: 0, endedAt: T0 + 5000 });
    expect(repo.getAuctionById(2)).toMatchObject({ status: 'SOLD', finalPrice: 100000, endReason: 'HOST_STOP' });
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    vi.advanceTimersByTime(5000);
    expect(events).toEqual([]);

    expectStateError(() => manager.stop(), 'INVALID_STATE');
    expectStateError(() => manager.startAuction({ ...BASE_START, itemName: '' }), 'INVALID_PAYLOAD');
  });

  it('STOP saat PAUSED tetap memfinalisasi berdasarkan bid yang ada', () => {
    start({ binPrice: null });
    chat('!bid 100k');
    vi.advanceTimersByTime(3000);
    manager.pause();
    clearEvents();
    vi.advanceTimersByTime(7000); // waktu pause tidak dihitung ke timer, tapi endedAt pakai now
    manager.stop();

    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('auction:sold')).toMatchObject({
      reason: 'HOST_STOP',
      finalPrice: 100000,
      endedAt: T0 + 10000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'SOLD', endReason: 'HOST_STOP', endedAt: T0 + 10000 });
    expect(vi.getTimerCount()).toBe(0);
    expectStateError(() => manager.stop(), 'INVALID_STATE');
  });

  it('RESET TIMER (LIVE) menyetel sisa waktu tanpa mengubah durationSeconds dan tanpa menumpuk timer', () => {
    start({ durationSeconds: 60 });
    clearEvents();
    vi.advanceTimersByTime(2000);
    clearEvents();

    const snapshot = manager.resetTimer({ durationSeconds: 10 });
    expect(snapshot).toMatchObject({ status: 'LIVE', durationSeconds: 60, remainingSeconds: 10 });
    expect(names()).toEqual(['state:update']);
    expect(repo.getAuctionById(1).durationSeconds).toBe(60);
    expect(vi.getTimerCount()).toBe(1);

    clearEvents();
    vi.advanceTimersByTime(1000);
    expect(lastPayload('timer:tick')).toEqual({ auctionId: 1, remainingSeconds: 9, status: 'LIVE' });

    clearEvents();
    vi.advanceTimersByTime(9000); // T0 + 2000 + 10000 = T0 + 12000
    expect(names().slice(-2)).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({ auctionId: 1, reason: 'NO_BIDS', endedAt: T0 + 12000 });
    expect(vi.getTimerCount()).toBe(0);

    const second = start({ durationSeconds: 60, binPrice: null });
    expect(second.auctionId).toBe(2);
    vi.advanceTimersByTime(3000);
    clearEvents();
    const resetDefault = manager.resetTimer(); // default = durationSeconds lelang (60)
    expect(resetDefault).toMatchObject({ status: 'LIVE', durationSeconds: 60, remainingSeconds: 60 });
    expect(lastPayload('state:update').remainingSeconds).toBe(60);
    expect(vi.getTimerCount()).toBe(1);

    // Argumen null/{} juga memakai default.
    vi.advanceTimersByTime(5000);
    expect(manager.resetTimer({}).remainingSeconds).toBe(60);
    vi.advanceTimersByTime(5000);
    expect(manager.resetTimer(null).remainingSeconds).toBe(60);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('RESET TIMER saat PAUSED: nilai beku berubah, timer tetap 0, resume memakai nilai baru', () => {
    start({ durationSeconds: 60 });
    vi.advanceTimersByTime(5000);
    manager.pause();
    expect(manager.getState()).toMatchObject({ status: 'PAUSED', remainingSeconds: 55 });

    clearEvents();
    const reset = manager.resetTimer({ durationSeconds: 12 });
    expect(reset).toMatchObject({ status: 'PAUSED', durationSeconds: 60, remainingSeconds: 12 });
    expect(names()).toEqual(['state:update']);
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    vi.advanceTimersByTime(5000);
    expect(events).toEqual([]);
    expect(manager.getState().remainingSeconds).toBe(12);

    manager.resume(); // T0 + 10000 → deadline T0 + 22000
    clearEvents();
    vi.advanceTimersByTime(12000);
    expect(lastPayload('auction:cancelled')).toEqual({ auctionId: 1, reason: 'NO_BIDS', endedAt: T0 + 22000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('RESET TIMER menolak payload/status tidak valid tanpa mengubah state', () => {
    expectStateError(() => manager.resetTimer(), 'INVALID_STATE');

    start({ durationSeconds: 60 });
    vi.advanceTimersByTime(2000);
    clearEvents();

    for (const payload of [
      { durationSeconds: 0 },
      { durationSeconds: -5 },
      { durationSeconds: 86401 },
      { durationSeconds: 1.5 },
      { durationSeconds: '10' },
      'x',
      [],
    ]) {
      expectStateError(() => manager.resetTimer(payload), 'INVALID_PAYLOAD');
      expect(events).toEqual([]);
      expect(manager.getState()).toMatchObject({ status: 'LIVE', remainingSeconds: 58 });
      expect(vi.getTimerCount()).toBe(1);
    }

    manager.stop();
    clearEvents();
    expectStateError(() => manager.resetTimer(), 'INVALID_STATE');
    expect(events).toEqual([]);
  });
});

describe('processChatMessage & bid acceptance', () => {
  it('menerima bid valid: persist, update state, emit state:update → bid:accepted', () => {
    start({ binPrice: null, antiSnipeThresholdSec: 0 });
    clearEvents();

    const result = chat('!bid 100k');

    expect(result).toEqual({
      accepted: true,
      ignored: false,
      isBin: false,
      bid: {
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 100000,
        rawMessage: '!bid 100k',
        serverTimestamp: T0,
      },
    });
    expect(names()).toEqual(['state:update', 'bid:accepted']);

    const expectedState = {
      auctionId: 1,
      status: 'LIVE',
      itemName: BASE_START.itemName,
      openBid: 100000,
      bidIncrement: 10000,
      binPrice: null,
      durationSeconds: 60,
      allowPlainNumber: true,
      plainNumberMultiplier: 1000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 15,
      currentHighestBid: 100000,
      minNextBid: 110000,
      highestBidder: {
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        platform: 'tiktok',
      },
      topBidders: [
        {
          username: 'budi_santoso',
          displayName: 'Budi Santoso',
          platform: 'tiktok',
          amount: 100000,
        },
      ],
      remainingSeconds: 60,
      lastExtendedAt: null,
      startedAt: T0,
      endedAt: null,
    };
    expect(lastPayload('state:update')).toEqual(expectedState);
    expect(manager.getState()).toEqual(expectedState);
    expect(lastPayload('bid:accepted')).toEqual({
      auctionId: 1,
      bid: result.bid,
      isBin: false,
      currentHighestBid: 100000,
      remainingSeconds: 60,
    });

    expect(repo.getAuctionById(1)).toMatchObject({ status: 'LIVE', bidCount: 1, endedAt: null });
    expect(repo.getValidBids(1)).toEqual([
      {
        id: 1,
        auctionId: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 100000,
        rawMessage: '!bid 100k',
        isValid: true,
        serverTimestamp: T0,
      },
    ]);
  });

  it('leaderboard Top 3 unik per (platform, username), urut amount DESC, termasuk penawar dengan banyak bid', () => {
    start({
      binPrice: null,
      antiSnipeThresholdSec: 0,
      antiTypoCapMultiplier: 0,
    });

    expect(chat('!bid 100k').accepted).toBe(true); // budi tiktok #1
    expect(chat('!bid 110k').accepted).toBe(true); // budi tiktok #2
    expect(
      chat('!bid 120k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' })
        .accepted,
    ).toBe(true);
    expect(
      chat('!bid 130k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' })
        .accepted,
    ).toBe(true);
    expect(
      chat('!bid 140k', { platform: 'youtube', username: 'dedi_yt', displayName: 'Dedi' }).accepted,
    ).toBe(true);

    // 5 bid valid: hanya 4 penawar unik, Top 3 = Dedi 140k, Citra 130k, Andi 120k.
    let snapshot = manager.getState();
    expect(snapshot.currentHighestBid).toBe(140000);
    expect(snapshot.minNextBid).toBe(150000);
    expect(snapshot.topBidders).toEqual([
      { username: 'dedi_yt', displayName: 'Dedi', platform: 'youtube', amount: 140000 },
      { username: 'citra_tw', displayName: 'Citra', platform: 'twitch', amount: 130000 },
      { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 120000 },
    ]);

    // Budi naik lagi: entri Budi memakai bid tertingginya (150k), bukan 110k.
    clearEvents();
    expect(chat('!bid 150k').accepted).toBe(true);
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    snapshot = manager.getState();
    expect(snapshot.topBidders).toEqual([
      { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 150000 },
      { username: 'dedi_yt', displayName: 'Dedi', platform: 'youtube', amount: 140000 },
      { username: 'citra_tw', displayName: 'Citra', platform: 'twitch', amount: 130000 },
    ]);

    // Username sama di platform berbeda = penawar berbeda.
    clearEvents();
    expect(
      chat('!bid 160k', { platform: 'youtube', username: 'budi_santoso' }).accepted,
    ).toBe(true);
    snapshot = manager.getState();
    expect(snapshot.topBidders).toEqual([
      { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'youtube', amount: 160000 },
      { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 150000 },
      { username: 'dedi_yt', displayName: 'Dedi', platform: 'youtube', amount: 140000 },
    ]);
    expect(snapshot.minNextBid).toBe(170000);

    // Bid di bawah minimum ditolak dan tidak mengubah state/DB.
    clearEvents();
    const rejected = chat('!bid 160k', {
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
    });
    expect(rejected).toEqual({ accepted: false, ignored: false, reason: 'BID_TOO_LOW' });
    expect(names()).toEqual(['bid:rejected']);
    expect(manager.getState().topBidders).toEqual(snapshot.topBidders);
    expect(manager.getState().currentHighestBid).toBe(160000);

    expect(repo.getValidBids(1).map((bid) => bid.amount)).toEqual([
      160000, 150000, 140000, 130000, 120000, 110000, 100000,
    ]);
    expect(repo.getAuctionById(1).bidCount).toBe(7);
  });

  it('menerapkan allowPlainNumber dan plainNumberMultiplier dari konfigurasi lelang', () => {
    start({
      openBid: 100000,
      bidIncrement: 10000,
      durationSeconds: 60,
      binPrice: null,
      allowPlainNumber: false,
      plainNumberMultiplier: 1000,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    clearEvents();

    expect(chat('150k')).toEqual({ accepted: false, ignored: true });
    expect(chat('200')).toEqual({ accepted: false, ignored: true });
    expect(events).toEqual([]);
    expect(repo.getValidBids(1)).toEqual([]);

    expect(chat('!bid 150k')).toMatchObject({ accepted: true, bid: { amount: 150000 } });
    expect(
      chat('ob 200', { username: 'andi_yt', platform: 'youtube', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { amount: 200000 } });
    expect(manager.getState()).toMatchObject({
      currentHighestBid: 200000,
      minNextBid: 210000,
      allowPlainNumber: false,
      plainNumberMultiplier: 1000,
    });

    manager.stop(); // SOLD HOST_STOP
    clearEvents();
    manager.startAuction({
      itemName: 'Mouse Wireless',
      openBid: 100,
      bidIncrement: 10,
      durationSeconds: 60,
      binPrice: null,
      allowPlainNumber: true,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    clearEvents();

    expect(chat('150')).toMatchObject({ accepted: true, bid: { amount: 150 } });
    expect(chat('160')).toMatchObject({ accepted: true, bid: { amount: 160 } });
    expect(chat('50k')).toMatchObject({ accepted: true, bid: { amount: 50000 } });
    expect(manager.getState()).toMatchObject({
      auctionId: 2,
      currentHighestBid: 50000,
      minNextBid: 50010,
      plainNumberMultiplier: 1,
    });
  });

  it('pesan bukan bid diabaikan; format salah & penolakan validasi hanya emit bid:rejected tanpa menyimpan bid', () => {
    start({ binPrice: null, antiSnipeThresholdSec: 0 });
    clearEvents();

    expect(chat('mantap bos')).toEqual({ accepted: false, ignored: true });
    expect(chat('halo semua')).toEqual({ accepted: false, ignored: true });
    expect(events).toEqual([]);

    expect(chat('  !bid abc  ')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'INVALID_FORMAT',
    });
    expect(lastPayload('bid:rejected')).toEqual({
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '  !bid abc  ',
      reason: 'INVALID_FORMAT',
      serverTimestamp: T0,
    });

    expect(chat('!bid 50k')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'BID_TOO_LOW',
    });
    // Tanpa BIN, nominal 900k melampaui anti-typo cap 100k + 10×10k = 200k.
    expect(chat('!bid 900k')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'ANTI_TYPO_CAP',
    });

    expect(names()).toEqual(['bid:rejected', 'bid:rejected', 'bid:rejected']);
    expect(payloads('bid:rejected').map((rejected) => rejected.reason)).toEqual([
      'INVALID_FORMAT',
      'BID_TOO_LOW',
      'ANTI_TYPO_CAP',
    ]);
    expect(repo.getValidBids(1)).toEqual([]);
    expect(repo.getAuctionById(1).bidCount).toBe(0);
    expect(manager.getState()).toMatchObject({
      status: 'LIVE',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: 100000,
    });
  });

  it('batas minimum bid & anti-typo cap dihitung dari konfigurasi lelang (tepat di batas lulus)', () => {
    start({
      binPrice: null,
      antiSnipeThresholdSec: 0,
      antiTypoCapMultiplier: 10,
    });

    // Bid pertama: cap = openBid + 10×increment = 200k (tepat di batas lulus).
    expect(chat('!bid 200k')).toMatchObject({ accepted: true, bid: { amount: 200000 } });
    // Di bawah minNext 210k → BID_TOO_LOW (bukan anti-typo).
    expect(
      chat('!bid 200001', { username: 'andi_yt', platform: 'youtube', displayName: 'Andi YT' }),
    ).toEqual({ accepted: false, ignored: false, reason: 'BID_TOO_LOW' });
    // Di atas cap 300k & di atas minNext 210k → ANTI_TYPO_CAP.
    expect(
      chat('!bid 300001', { username: 'andi_yt', platform: 'youtube', displayName: 'Andi YT' }),
    ).toEqual({ accepted: false, ignored: false, reason: 'ANTI_TYPO_CAP' });
    // Tepat di batas cap 300k lulus.
    expect(
      chat('!bid 300k', { username: 'andi_yt', platform: 'youtube', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { amount: 300000 } });
    expect(manager.getState()).toMatchObject({
      currentHighestBid: 300000,
      minNextBid: 310000,
    });

    // Undo mengembalikan referensi cap ke bid sebelumnya.
    manager.undoHighestBid();
    expect(chat('!bid 300001')).toEqual({ accepted: false, ignored: false, reason: 'ANTI_TYPO_CAP' });
    expect(chat('!bid 300k')).toMatchObject({ accepted: true, bid: { amount: 300000 } });
  });

  it('reason ordering: INVALID_FORMAT → AUCTION_NOT_LIVE → BLACKLISTED → BIN → minimum → anti-typo', () => {
    start({ binPrice: null, antiSnipeThresholdSec: 0 });
    repo.addBlacklist({
      platform: 'tiktok',
      username: 'budi_santoso',
      reason: 'spam',
      createdAt: T0 - 1000,
    });
    clearEvents();

    // Format salah menang atas blacklist.
    expect(chat('!bid abc')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'INVALID_FORMAT',
    });
    // Username dinormalisasi (lowercase, tanpa @) sebelum cek blacklist.
    expect(chat('!bid 100k', { username: '@Budi_Santoso', displayName: 'Budi Santoso' })).toEqual({
      accepted: false,
      ignored: false,
      reason: 'BLACKLISTED',
    });
    // Blacklist menang atas BIN & anti-typo.
    expect(chat('BIN')).toEqual({ accepted: false, ignored: false, reason: 'BLACKLISTED' });
    expect(chat('!bid 10jt')).toEqual({ accepted: false, ignored: false, reason: 'BLACKLISTED' });

    // Non-bid tetap diabaikan tanpa event.
    expect(chat('mantap bos')).toEqual({ accepted: false, ignored: true });

    expect(names()).toEqual([
      'bid:rejected',
      'bid:rejected',
      'bid:rejected',
      'bid:rejected',
    ]);
    expect(payloads('bid:rejected').map((rejected) => rejected.reason)).toEqual([
      'INVALID_FORMAT',
      'BLACKLISTED',
      'BLACKLISTED',
      'BLACKLISTED',
    ]);
    expect(repo.getValidBids(1)).toEqual([]);

    // Non-live menang atas blacklist; format salah tetap INVALID_FORMAT.
    manager.pause();
    clearEvents();
    expect(chat('!bid 100k')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'AUCTION_NOT_LIVE',
    });
    expect(chat('!bid abc')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'INVALID_FORMAT',
    });
    expect(chat('halo')).toEqual({ accepted: false, ignored: true });
    expect(names()).toEqual(['bid:rejected', 'bid:rejected']);
  });

  it('dua bid cepat diproses berurutan; bid tepat saat expiry ditolak setelah finalisasi timer', () => {
    let clock = T0;
    let nextHandle = 1;
    const pending = new Map();
    const timers = {
      setTimeout(fn, delay) {
        const id = nextHandle++;
        pending.set(id, { fn, dueAt: clock + delay });
        return id;
      },
      clearTimeout(id) {
        pending.delete(id);
      },
    };
    const race = createStateManager({ repository: repo, now: () => clock, timers });
    const raceEvents = [];
    for (const name of EVENT_NAMES) {
      race.on(name, (payload) => raceEvents.push({ name, payload }));
    }
    const raceNames = () => raceEvents.map((event) => event.name);

    race.startAuction({
      ...BASE_START,
      durationSeconds: 5,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    raceEvents.length = 0;

    // Dua (tiga) bid pada timestamp server yang sama, tanpa await.
    const first = chat('!bid 100k', { target: race });
    expect(first).toMatchObject({ accepted: true, ignored: false, bid: { id: 1, amount: 100000 } });
    expect(
      chat('!bid 100k', {
        target: race,
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
      }),
    ).toEqual({ accepted: false, ignored: false, reason: 'BID_TOO_LOW' });
    const second = chat('!bid 110k', {
      target: race,
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
    });
    expect(second).toMatchObject({ accepted: true, ignored: false, bid: { id: 2, amount: 110000 } });

    expect(raceNames()).toEqual([
      'state:update',
      'bid:accepted',
      'bid:rejected',
      'state:update',
      'bid:accepted',
    ]);
    expect(race.getState()).toMatchObject({
      auctionId: 1,
      status: 'LIVE',
      currentHighestBid: 110000,
      minNextBid: 120000,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
    });
    // Bid yang ditolak tidak mendapat id / tidak tersimpan.
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([2, 1]);

    // 1 ms sebelum expiry: masih LIVE dan bid diterima.
    raceEvents.length = 0;
    clock = T0 + 4999;
    const beforeExpiry = chat('!bid 120k', { target: race });
    expect(beforeExpiry).toMatchObject({
      accepted: true,
      ignored: false,
      isBin: false,
      bid: { id: 3, amount: 120000, serverTimestamp: T0 + 4999 },
    });
    expect(raceNames()).toEqual(['state:update', 'bid:accepted']);
    expect(race.getState().status).toBe('LIVE');

    // Tepat di deadline (timer callback belum jalan): expiry diselesaikan lebih dulu,
    // lalu bid ditolak AUCTION_NOT_LIVE. Urutan event deterministik.
    raceEvents.length = 0;
    clock = T0 + 5000;
    const atExpiry = chat('!bid 130k', {
      target: race,
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
    });

    expect(atExpiry).toEqual({ accepted: false, ignored: false, reason: 'AUCTION_NOT_LIVE' });
    expect(raceNames()).toEqual(['state:update', 'auction:sold', 'bid:rejected']);
    expect(raceEvents[0].payload).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 120000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      remainingSeconds: 0,
      endedAt: T0 + 5000,
    });
    expect(raceEvents[1].payload).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 120000,
      reason: 'TIMER',
      endedAt: T0 + 5000,
    });
    expect(raceEvents[2].payload).toMatchObject({
      username: 'andi_yt',
      message: '!bid 130k',
      reason: 'AUCTION_NOT_LIVE',
      serverTimestamp: T0 + 5000,
    });
    expect(pending.size).toBe(0);
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 120000,
      winnerUsername: 'budi_santoso',
      endReason: 'TIMER',
      endedAt: T0 + 5000,
      bidCount: 3,
    });
    expect(repo.getValidBids(1).map((bid) => bid.amount)).toEqual([120000, 110000, 100000]);
    race.shutdown();
  });
});

describe('anti-sniping', () => {
  it('di dalam threshold memperpanjang timer sekali, emit state → accepted → extended, dan expiry ikut bergeser', () => {
    start({
      durationSeconds: 20,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(12000); // sisa 8000 ms (< 10 detik)
    clearEvents();

    const result = chat('!bid 100k');
    expect(result).toMatchObject({ accepted: true, bid: { amount: 100000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'timer:extended']);

    const extendedAt = T0 + 12000;
    expect(lastPayload('state:update')).toMatchObject({
      currentHighestBid: 100000,
      minNextBid: 110000,
      remainingSeconds: 23, // (8000 + 15000) / 1000
      lastExtendedAt: extendedAt,
    });
    expect(lastPayload('bid:accepted')).toEqual({
      auctionId: 1,
      bid: result.bid,
      isBin: false,
      currentHighestBid: 100000,
      remainingSeconds: 23,
    });
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 23,
      lastExtendedAt: extendedAt,
    });
    expect(repo.getAuctionById(1).durationSeconds).toBe(20);

    // Tick berikutnya mengikuti deadline baru (bukan deadline lama).
    clearEvents();
    vi.advanceTimersByTime(1000);
    expect(lastPayload('timer:tick')).toEqual({
      auctionId: 1,
      remainingSeconds: 22,
      status: 'LIVE',
    });

    clearEvents();
    vi.advanceTimersByTime(22000); // T0 + 35000 = deadline baru
    expect(names().slice(-2)).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('state:update')).toMatchObject({
      status: 'SOLD',
      remainingSeconds: 0,
      endedAt: T0 + 35000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'TIMER',
      endedAt: T0 + 35000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      endReason: 'TIMER',
      endedAt: T0 + 35000,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('batas: remainingMs tepat di threshold TIDAK memperpanjang, 1 ms di dalamnya memperpanjang', () => {
    start({
      durationSeconds: 25,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(15000); // sisa tepat 10000 ms
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { amount: 100000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(lastPayload('state:update')).toMatchObject({
      remainingSeconds: 10,
      lastExtendedAt: null,
    });
    expect(lastPayload('bid:accepted').remainingSeconds).toBe(10);
    expect(payloads('timer:extended')).toEqual([]);

    // 1 ms kemudian: 9999 ms < 10000 ms → extend.
    vi.advanceTimersByTime(1);
    clearEvents();
    const acceptedAt = T0 + 15001;
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { amount: 110000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'timer:extended']);
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 25, // ceil(24999 / 1000)
      lastExtendedAt: acceptedAt,
    });
    expect(manager.getState()).toMatchObject({
      currentHighestBid: 110000,
      remainingSeconds: 25,
      lastExtendedAt: acceptedAt,
    });
  });

  it('di luar threshold (sisa > threshold) tidak memperpanjang timer', () => {
    start({
      durationSeconds: 30,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(19000); // sisa 11000 ms (> 10000 ms)
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { amount: 100000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(manager.getState()).toMatchObject({
      remainingSeconds: 11,
      lastExtendedAt: null,
    });
    expect(payloads('timer:extended')).toEqual([]);
  });

  it('perpanjangan dapat terjadi berulang pada setiap bid valid di dalam jendela', () => {
    start({
      durationSeconds: 10,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(500); // deadline T0+10000 → sisa 9500 ms
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'timer:extended']);
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 25, // deadline T0+25000
      lastExtendedAt: T0 + 500,
    });

    // 16 detik kemudian (T0+16500): sisa 8500 ms → masih di dalam jendela.
    clearEvents();
    vi.advanceTimersByTime(16000);
    clearEvents();
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { amount: 110000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'timer:extended']);
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 24, // deadline T0+40000 - (T0+16500) = 23500 ms
      lastExtendedAt: T0 + 16500,
    });
    expect(manager.getState()).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 110000,
      lastExtendedAt: T0 + 16500,
    });

    // Expiry tepat di deadline hasil perpanjangan kedua.
    clearEvents();
    vi.advanceTimersByTime(23499);
    expect(manager.getState().status).toBe('LIVE');
    expect(payloads('auction:sold')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(names().slice(-2)).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('auction:sold')).toMatchObject({
      finalPrice: 110000,
      reason: 'TIMER',
      endedAt: T0 + 40000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      endReason: 'TIMER',
      endedAt: T0 + 40000,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('nonaktif bila threshold = 0 atau extend = 0', () => {
    // threshold = 0
    start({
      durationSeconds: 5,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 15,
    });
    clearEvents();
    vi.advanceTimersByTime(1000); // sisa 4 detik
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(manager.getState()).toMatchObject({ remainingSeconds: 4, lastExtendedAt: null });
    expect(payloads('timer:extended')).toEqual([]);

    clearEvents();
    vi.advanceTimersByTime(4000); // tetap expires di T0+5000
    expect(lastPayload('auction:sold')).toMatchObject({ reason: 'TIMER', endedAt: T0 + 5000 });

    // extend = 0 (threshold aktif)
    clearEvents();
    start({
      durationSeconds: 20,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 0,
    });
    expect(manager.getState().auctionId).toBe(2);
    vi.advanceTimersByTime(12000); // sisa 8 detik (< 10 detik)
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(manager.getState()).toMatchObject({
      auctionId: 2,
      remainingSeconds: 8,
      lastExtendedAt: null,
    });
    expect(payloads('timer:extended')).toEqual([]);
  });

  it('undo tidak membatalkan perpanjangan yang sudah terjadi', () => {
    start({
      durationSeconds: 12,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(5000); // sisa 7000 ms
    clearEvents();
    expect(chat('!bid 100k')).toMatchObject({ accepted: true });
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 22,
      lastExtendedAt: T0 + 5000,
    });

    clearEvents();
    manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(lastPayload('state:update')).toMatchObject({
      status: 'LIVE',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: 100000,
      remainingSeconds: 22,
      lastExtendedAt: T0 + 5000,
    });
    expect(repo.getValidBids(1)).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);

    // Timer tetap berakhir di deadline hasil perpanjangan (T0+27000), bukan T0+12000.
    clearEvents();
    vi.advanceTimersByTime(21999);
    expect(manager.getState().status).toBe('LIVE');
    expect(payloads('auction:cancelled')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(names().slice(-2)).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'NO_BIDS',
      endedAt: T0 + 27000,
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('BIN', () => {
  it('nominal >= binPrice: cap ke binPrice, lewati anti-typo & anti-sniping, emit state → accepted → sold', () => {
    start({
      durationSeconds: 12,
      binPrice: 500000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(5000); // sisa 7 detik (di dalam jendela anti-sniping)
    clearEvents();

    // 900k akan kena ANTI_TYPO_CAP jika bukan BIN; BIN dievaluasi lebih dulu.
    const result = chat('!bid 900k');
    const soldAt = T0 + 5000;

    expect(result).toMatchObject({
      accepted: true,
      ignored: false,
      isBin: true,
      bid: { id: 1, amount: 500000, rawMessage: '!bid 900k' },
    });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'auction:sold']);
    expect(payloads('timer:extended')).toEqual([]);

    expect(lastPayload('state:update')).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 500000,
      minNextBid: null,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        {
          username: 'budi_santoso',
          displayName: 'Budi Santoso',
          platform: 'tiktok',
          amount: 500000,
        },
      ],
      remainingSeconds: 0,
      lastExtendedAt: null,
      endedAt: soldAt,
    });
    expect(manager.getState()).toEqual(lastPayload('state:update'));

    expect(lastPayload('bid:accepted')).toEqual({
      auctionId: 1,
      bid: {
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        displayName: 'Budi Santoso',
        amount: 500000,
        rawMessage: '!bid 900k',
        serverTimestamp: soldAt,
      },
      isBin: true,
      currentHighestBid: 500000,
      remainingSeconds: 0,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 500000,
      reason: 'BIN',
      endedAt: soldAt,
    });

    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 500000,
      winnerUsername: 'budi_santoso',
      winnerDisplayName: 'Budi Santoso',
      winnerPlatform: 'tiktok',
      endReason: 'BIN',
      endedAt: soldAt,
      bidCount: 1,
    });
    expect(repo.getValidBids(1)).toEqual([
      expect.objectContaining({
        id: 1,
        amount: 500000,
        rawMessage: '!bid 900k',
        isValid: true,
      }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('kata kunci BIN (dan !bid bin): amount = binPrice, rawMessage asli, tanpa anti-sniping', () => {
    start({
      durationSeconds: 12,
      binPrice: 500000,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    clearEvents();

    vi.advanceTimersByTime(5000); // sisa 7 detik
    clearEvents();

    const result = chat('BIN', {
      platform: 'youtube',
      username: 'andi_yt',
      displayName: 'Andi YT',
    });
    const soldAt = T0 + 5000;

    expect(result).toMatchObject({
      accepted: true,
      ignored: false,
      isBin: true,
      bid: {
        platform: 'youtube',
        username: 'andi_yt',
        displayName: 'Andi YT',
        amount: 500000,
        rawMessage: 'BIN',
      },
    });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'auction:sold']);
    expect(payloads('timer:extended')).toEqual([]);
    expect(lastPayload('state:update')).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 500000,
      minNextBid: null,
      lastExtendedAt: null,
      endedAt: soldAt,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      finalPrice: 500000,
      reason: 'BIN',
      endedAt: soldAt,
    });
    expect(repo.getValidBids(1)[0]).toMatchObject({
      amount: 500000,
      rawMessage: 'BIN',
      isValid: true,
    });

    // Auction baru: !bid bin juga dikenali sebagai BIN.
    clearEvents();
    start({
      durationSeconds: 60,
      binPrice: 300000,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    clearEvents();
    const second = chat('!bid bin');
    expect(second).toMatchObject({
      accepted: true,
      isBin: true,
      bid: { amount: 300000, rawMessage: '!bid bin' },
    });
    expect(names()).toEqual(['state:update', 'bid:accepted', 'auction:sold']);
    expect(lastPayload('auction:sold')).toMatchObject({
      auctionId: 2,
      finalPrice: 300000,
      reason: 'BIN',
    });
  });

  it('BIN_NOT_AVAILABLE saat binPrice null (keyword BIN maupun !bid bin)', () => {
    start({ binPrice: null, antiSnipeThresholdSec: 0 });
    clearEvents();

    expect(chat('BIN')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'BIN_NOT_AVAILABLE',
    });
    expect(chat('!bid bin')).toEqual({
      accepted: false,
      ignored: false,
      reason: 'BIN_NOT_AVAILABLE',
    });
    expect(names()).toEqual(['bid:rejected', 'bid:rejected']);
    expect(payloads('bid:rejected').map((event) => event.reason)).toEqual([
      'BIN_NOT_AVAILABLE',
      'BIN_NOT_AVAILABLE',
    ]);
    expect(manager.getState()).toMatchObject({
      status: 'LIVE',
      currentHighestBid: null,
      minNextBid: 100000,
    });
    expect(repo.getValidBids(1)).toEqual([]);
  });
});

describe('undoHighestBid', () => {
  it('LIVE: undo berulang termasuk penawar yang sama punya beberapa bid; timer & anti-sniping tidak berubah', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    vi.advanceTimersByTime(5000);
    clearEvents();

    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1, amount: 100000 } });
    expect(chat('!bid 110k')).toMatchObject({ accepted: true, bid: { id: 2, amount: 110000 } });
    expect(
      chat('!bid 120k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 3, amount: 120000 } });
    expect(
      chat('!bid 130k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, bid: { id: 4, amount: 130000 } });
    clearEvents();

    // Undo #1: Citra (130k) → Andi (120k).
    let snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(snapshot).toEqual(lastPayload('state:update'));
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 120000,
      minNextBid: 130000,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      topBidders: [
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 120000 },
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 110000 },
      ],
      remainingSeconds: 55,
    });
    expect(repo.getBidById(4).isValid).toBe(false);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([3, 2, 1]);
    expect(repo.getAuctionById(1).bidCount).toBe(3);
    expect(vi.getTimerCount()).toBe(1);

    // Undo #2: Andi (120k) → Budi bid tertinggi (110k).
    clearEvents();
    snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 110000,
      minNextBid: 120000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 110000 },
      ],
      remainingSeconds: 55,
    });
    expect(repo.getBidById(3).isValid).toBe(false);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([2, 1]);
    expect(repo.getAuctionById(1).bidCount).toBe(2);

    // Undo #3: Budi (110k) → bid lain milik Budi sendiri (100k), pemenang tetap Budi.
    clearEvents();
    snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 100000,
      minNextBid: 110000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      remainingSeconds: 55,
    });
    expect(repo.getBidById(2).isValid).toBe(false);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([1]);
    expect(repo.getAuctionById(1).bidCount).toBe(1);

    // Undo #4: bid terakhir dihapus → tidak ada pemenang, status tetap LIVE.
    clearEvents();
    snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: null,
      minNextBid: 100000,
      highestBidder: null,
      topBidders: [],
      remainingSeconds: 55,
    });
    expect(repo.getBidById(1).isValid).toBe(false);
    expect(repo.getValidBids(1)).toEqual([]);
    expect(repo.getAuctionById(1).bidCount).toBe(0);
    expect(vi.getTimerCount()).toBe(1);

    // Tidak ada bid tersisa → NO_BID_TO_UNDO tanpa efek samping.
    clearEvents();
    expectStateError(() => manager.undoHighestBid(), 'NO_BID_TO_UNDO');
    expect(events).toEqual([]);
    expect(manager.getState().status).toBe('LIVE');
    expect(vi.getTimerCount()).toBe(1);

    // Timer awal tetap berjalan sampai T0 + 60000 dan berakhir CANCELLED NO_BIDS.
    vi.advanceTimersByTime(55000);
    expect(names().slice(-2)).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'NO_BIDS',
      endedAt: T0 + 60000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'CANCELLED',
      endReason: 'NO_BIDS',
      endedAt: T0 + 60000,
      bidCount: 0,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('PAUSED: undo menghitung ulang pemenang, status & timer beku dipertahankan, resume memakai sisa waktu', () => {
    start({
      durationSeconds: 30,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });

    vi.advanceTimersByTime(4000);
    manager.pause();
    expect(manager.getState()).toMatchObject({ status: 'PAUSED', remainingSeconds: 26 });
    expect(vi.getTimerCount()).toBe(0);
    clearEvents();

    const snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update']);
    expect(snapshot).toMatchObject({
      status: 'PAUSED',
      currentHighestBid: 100000,
      minNextBid: 110000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      remainingSeconds: 26,
      endedAt: null,
    });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'PAUSED', bidCount: 1 });
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([1]);
    expect(repo.getBidById(2).isValid).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Bid saat PAUSED tetap ditolak.
    clearEvents();
    expect(
      chat('!bid 120k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toEqual({ accepted: false, ignored: false, reason: 'AUCTION_NOT_LIVE' });
    expect(names()).toEqual(['bid:rejected']);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([1]);

    clearEvents();
    const resumed = manager.resume(); // T0+4000 + 26000 = deadline T0+30000
    expect(resumed).toMatchObject({ status: 'LIVE', remainingSeconds: 26 });
    clearEvents();
    vi.advanceTimersByTime(26000);
    expect(names().slice(-2)).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'TIMER',
      endedAt: T0 + 30000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      endReason: 'TIMER',
      endedAt: T0 + 30000,
      bidCount: 1,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SOLD: undo fallback ke #2 lalu #3, ended_at & DB di-update FALLBACK; habis → CANCELLED FALLBACK_EXHAUSTED', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(
      chat('!bid 120k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, bid: { id: 3 } });
    manager.stop(); // SOLD HOST_STOP Citra 120k @T0
    expect(manager.getState()).toMatchObject({ status: 'SOLD', endedAt: T0, currentHighestBid: 120000 });
    vi.advanceTimersByTime(5000);
    clearEvents();

    // Undo #1 @T0+5000: Citra → Andi.
    const first = manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(first).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 110000,
      minNextBid: null,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      topBidders: [
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 110000 },
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      remainingSeconds: 0,
      endedAt: T0 + 5000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      finalPrice: 110000,
      reason: 'FALLBACK',
      endedAt: T0 + 5000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 110000,
      winnerUsername: 'andi_yt',
      winnerDisplayName: 'Andi YT',
      winnerPlatform: 'youtube',
      endReason: 'FALLBACK',
      endedAt: T0 + 5000,
      bidCount: 2,
    });
    expect(repo.getBidById(3).isValid).toBe(false);

    // Undo #2 @T0+7000: Andi → Budi.
    vi.advanceTimersByTime(2000);
    clearEvents();
    const second = manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(second).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 100000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      endedAt: T0 + 7000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'FALLBACK',
      endedAt: T0 + 7000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      winnerPlatform: 'tiktok',
      endReason: 'FALLBACK',
      endedAt: T0 + 7000,
      bidCount: 1,
    });
    expect(repo.getBidById(2).isValid).toBe(false);

    // Undo #3 @T0+8000: Budi → tidak ada bid → CANCELLED FALLBACK_EXHAUSTED.
    vi.advanceTimersByTime(1000);
    clearEvents();
    const third = manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:cancelled']);
    expect(third).toMatchObject({
      status: 'CANCELLED',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: T0 + 8000,
    });
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'FALLBACK_EXHAUSTED',
      endedAt: T0 + 8000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'CANCELLED',
      finalPrice: null,
      winnerUsername: null,
      winnerDisplayName: null,
      winnerPlatform: null,
      endReason: 'FALLBACK_EXHAUSTED',
      endedAt: T0 + 8000,
      bidCount: 0,
    });
    expect(repo.getValidBids(1)).toEqual([]);
    expect(repo.getBidById(1).isValid).toBe(false);

    clearEvents();
    expectStateError(() => manager.undoHighestBid(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SOLD karena BIN: undo pemenang BIN fallback ke penawar tertinggi berikutnya', () => {
    start({
      durationSeconds: 60,
      binPrice: 500000,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(
      chat('BIN', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, isBin: true, bid: { id: 3, amount: 500000 } });
    expect(manager.getState()).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 500000,
      minNextBid: null,
    });

    vi.advanceTimersByTime(3000);
    clearEvents();
    const snapshot = manager.undoHighestBid();

    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(snapshot).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 110000,
      minNextBid: null,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      topBidders: [
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 110000 },
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      endedAt: T0 + 3000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      finalPrice: 110000,
      reason: 'FALLBACK',
      endedAt: T0 + 3000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 110000,
      winnerUsername: 'andi_yt',
      endReason: 'FALLBACK',
      endedAt: T0 + 3000,
      bidCount: 2,
    });
    expect(repo.getBidById(3)).toMatchObject({ isValid: false, amount: 500000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SOLD: undo tetap emit FALLBACK saat pemenang turun ke bid lebih rendah miliknya sendiri', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(chat('!bid 110k')).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(
      chat('!bid 120k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 3 } });
    manager.stop(); // SOLD HOST_STOP: Andi 120k
    expect(manager.getState()).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 120000,
      highestBidder: { username: 'andi_yt', platform: 'youtube' },
    });

    // Undo Andi → Budi 110k.
    vi.advanceTimersByTime(1000);
    clearEvents();
    manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(lastPayload('auction:sold')).toMatchObject({
      winner: { username: 'budi_santoso', platform: 'tiktok' },
      finalPrice: 110000,
      reason: 'FALLBACK',
      endedAt: T0 + 1000,
    });

    // Undo Budi 110k → masih Budi dengan bid 100k: tetap SOLD + event FALLBACK.
    vi.advanceTimersByTime(1000);
    clearEvents();
    const snapshot = manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:sold']);
    expect(snapshot).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 100000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      endedAt: T0 + 2000,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'FALLBACK',
      endedAt: T0 + 2000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      endReason: 'FALLBACK',
      endedAt: T0 + 2000,
      bidCount: 1,
    });

    // Undo bid terakhir → CANCELLED FALLBACK_EXHAUSTED.
    vi.advanceTimersByTime(1000);
    clearEvents();
    manager.undoHighestBid();
    expect(names()).toEqual(['state:update', 'auction:cancelled']);
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'FALLBACK_EXHAUSTED',
      endedAt: T0 + 3000,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'CANCELLED',
      finalPrice: null,
      winnerUsername: null,
      endReason: 'FALLBACK_EXHAUSTED',
      endedAt: T0 + 3000,
      bidCount: 0,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('menolak status IDLE/CANCELLED dengan INVALID_STATE dan lelang tanpa bid dengan NO_BID_TO_UNDO', () => {
    expectStateError(() => manager.undoHighestBid(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(repo.getHistory()).toEqual([]);

    start({ durationSeconds: 60, binPrice: null, antiSnipeThresholdSec: 0 });
    clearEvents();
    expectStateError(() => manager.undoHighestBid(), 'NO_BID_TO_UNDO');
    expect(events).toEqual([]);
    expect(manager.getState().status).toBe('LIVE');
    expect(vi.getTimerCount()).toBe(1);

    manager.stop(); // tanpa bid → CANCELLED HOST_STOP
    clearEvents();
    expectStateError(() => manager.undoHighestBid(), 'INVALID_STATE');
    expect(events).toEqual([]);
    expect(manager.getState().status).toBe('CANCELLED');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('kickBidder', () => {
  it('LIVE: blacklist + batalkan SEMUA bid user di platform tsb, hitung ulang Top 3, lalu bid user ditolak BLACKLISTED', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(chat('!bid 120k')).toMatchObject({ accepted: true, bid: { id: 3 } });
    expect(
      chat('!bid 130k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, bid: { id: 4 } });
    expect(
      chat('!bid 140k', { platform: 'youtube', username: 'budi_santoso' }),
    ).toMatchObject({ accepted: true, bid: { id: 5, amount: 140000 } });

    vi.advanceTimersByTime(5000); // T0+5000, sisa 55 detik
    clearEvents();

    const snapshot = manager.kickBidder({
      platform: 'tiktok',
      username: '@Budi_Santoso',
      reason: 'spam bid',
    });
    const kickedAt = T0 + 5000;
    const expectedBlacklist = [
      {
        id: 1,
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: 'spam bid',
        createdAt: kickedAt,
      },
    ];

    expect(names()).toEqual(['state:update', 'blacklist:update']);
    expect(snapshot).toEqual(lastPayload('state:update'));
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 140000,
      minNextBid: 150000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'youtube' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'youtube', amount: 140000 },
        { username: 'citra_tw', displayName: 'Citra', platform: 'twitch', amount: 130000 },
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 110000 },
      ],
      remainingSeconds: 55,
      endedAt: null,
    });
    expect(lastPayload('blacklist:update')).toEqual({ blacklist: expectedBlacklist });
    expect(repo.listBlacklist()).toEqual(expectedBlacklist);
    expect(repo.getBidById(1).isValid).toBe(false);
    expect(repo.getBidById(3).isValid).toBe(false);
    expect(repo.getBidById(2).isValid).toBe(true);
    expect(repo.getBidById(4).isValid).toBe(true);
    expect(repo.getBidById(5).isValid).toBe(true);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([5, 4, 2]);
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'LIVE', bidCount: 3 });
    expect(vi.getTimerCount()).toBe(1);

    // Bid baru dari user ter-blacklist di platform yang sama ditolak.
    clearEvents();
    expect(chat('!bid 200k', { platform: 'tiktok', username: 'budi_santoso' })).toEqual({
      accepted: false,
      ignored: false,
      reason: 'BLACKLISTED',
    });
    expect(lastPayload('bid:rejected')).toEqual({
      platform: 'tiktok',
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      message: '!bid 200k',
      reason: 'BLACKLISTED',
      serverTimestamp: kickedAt,
    });
    expect(repo.getValidBids(1)).toHaveLength(3);

    // Identitas blacklist = (platform, username); platform lain tetap boleh.
    clearEvents();
    expect(
      chat('!bid 150k', { platform: 'youtube', username: 'budi_santoso' }),
    ).toMatchObject({ accepted: true, bid: { id: 6, amount: 150000 } });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(manager.getState()).toMatchObject({
      currentHighestBid: 150000,
      minNextBid: 160000,
      topBidders: [
        { username: 'budi_santoso', platform: 'youtube', amount: 150000 },
        { username: 'citra_tw', platform: 'twitch', amount: 130000 },
        { username: 'andi_yt', platform: 'youtube', amount: 110000 },
      ],
    });
    expect(repo.getAuctionById(1).bidCount).toBe(4);
  });

  it('SOLD: kick pemenang → fallback #2 → #3, lalu habis → CANCELLED; selalu emit blacklist:update', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(
      chat('!bid 120k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, bid: { id: 3 } });
    manager.stop(); // SOLD HOST_STOP Citra 120k @T0

    vi.advanceTimersByTime(3000);
    clearEvents();
    const kickedAt = T0 + 3000;

    // Kick pemenang Citra → fallback ke Andi.
    const first = manager.kickBidder({
      platform: 'twitch',
      username: 'citra_tw',
      reason: 'kabur',
    });
    expect(names()).toEqual(['state:update', 'auction:sold', 'blacklist:update']);
    expect(first).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 110000,
      minNextBid: null,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      topBidders: [
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 110000 },
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      remainingSeconds: 0,
      endedAt: kickedAt,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
      finalPrice: 110000,
      reason: 'FALLBACK',
      endedAt: kickedAt,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 110000,
      winnerUsername: 'andi_yt',
      winnerDisplayName: 'Andi YT',
      winnerPlatform: 'youtube',
      endReason: 'FALLBACK',
      endedAt: kickedAt,
      bidCount: 2,
    });
    expect(repo.getBidById(3).isValid).toBe(false);
    expect(lastPayload('blacklist:update')).toEqual({
      blacklist: [
        {
          id: 1,
          platform: 'twitch',
          username: 'citra_tw',
          reason: 'kabur',
          createdAt: kickedAt,
        },
      ],
    });

    // Kick pemenang baru Andi (reason null) → fallback ke Budi.
    clearEvents();
    const second = manager.kickBidder({ platform: 'youtube', username: 'andi_yt' });
    expect(names()).toEqual(['state:update', 'auction:sold', 'blacklist:update']);
    expect(second).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 100000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      endedAt: kickedAt,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      finalPrice: 100000,
      reason: 'FALLBACK',
      endedAt: kickedAt,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 100000,
      winnerUsername: 'budi_santoso',
      winnerPlatform: 'tiktok',
      endReason: 'FALLBACK',
      endedAt: kickedAt,
      bidCount: 1,
    });
    expect(repo.getBidById(2).isValid).toBe(false);
    expect(lastPayload('blacklist:update')).toEqual({
      blacklist: [
        {
          id: 2,
          platform: 'youtube',
          username: 'andi_yt',
          reason: null,
          createdAt: kickedAt,
        },
        {
          id: 1,
          platform: 'twitch',
          username: 'citra_tw',
          reason: 'kabur',
          createdAt: kickedAt,
        },
      ],
    });

    // Kick pemenang terakhir Budi → tidak ada bid → CANCELLED FALLBACK_EXHAUSTED.
    clearEvents();
    const third = manager.kickBidder({
      platform: 'tiktok',
      username: 'budi_santoso',
      reason: 'tidak bayar',
    });
    expect(names()).toEqual(['state:update', 'auction:cancelled', 'blacklist:update']);
    expect(third).toMatchObject({
      status: 'CANCELLED',
      currentHighestBid: null,
      highestBidder: null,
      topBidders: [],
      minNextBid: null,
      remainingSeconds: 0,
      endedAt: kickedAt,
    });
    expect(lastPayload('auction:cancelled')).toEqual({
      auctionId: 1,
      reason: 'FALLBACK_EXHAUSTED',
      endedAt: kickedAt,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'CANCELLED',
      finalPrice: null,
      winnerUsername: null,
      winnerDisplayName: null,
      winnerPlatform: null,
      endReason: 'FALLBACK_EXHAUSTED',
      endedAt: kickedAt,
      bidCount: 0,
    });
    expect(repo.getValidBids(1)).toEqual([]);
    expect(repo.getBidById(1).isValid).toBe(false);
    expect(lastPayload('blacklist:update')).toEqual({
      blacklist: [
        {
          id: 3,
          platform: 'tiktok',
          username: 'budi_santoso',
          reason: 'tidak bayar',
          createdAt: kickedAt,
        },
        {
          id: 2,
          platform: 'youtube',
          username: 'andi_yt',
          reason: null,
          createdAt: kickedAt,
        },
        {
          id: 1,
          platform: 'twitch',
          username: 'citra_tw',
          reason: 'kabur',
          createdAt: kickedAt,
        },
      ],
    });
    expect(repo.listBlacklist()).toHaveLength(3);

    clearEvents();
    expectStateError(
      () => manager.kickBidder({ platform: 'tiktok', username: 'ghost', reason: 'x' }),
      'INVALID_STATE',
    );
    expect(events).toEqual([]);
    expect(repo.listBlacklist()).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SOLD: kick non-pemenang tidak memicu fallback, hanya state:update → blacklist:update', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    expect(
      chat('!bid 120k', { platform: 'twitch', username: 'citra_tw', displayName: 'Citra' }),
    ).toMatchObject({ accepted: true, bid: { id: 3 } });
    manager.stop(); // SOLD HOST_STOP Citra 120k @T0
    vi.advanceTimersByTime(5000);
    clearEvents();

    const snapshot = manager.kickBidder({
      platform: 'youtube',
      username: 'andi_yt',
      reason: 'spam',
    });
    expect(names()).toEqual(['state:update', 'blacklist:update']);
    expect(snapshot).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 120000,
      minNextBid: null,
      highestBidder: { username: 'citra_tw', displayName: 'Citra', platform: 'twitch' },
      topBidders: [
        { username: 'citra_tw', displayName: 'Citra', platform: 'twitch', amount: 120000 },
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      endedAt: T0,
    });
    expect(payloads('auction:sold')).toEqual([]);
    expect(payloads('auction:cancelled')).toEqual([]);
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 120000,
      winnerUsername: 'citra_tw',
      winnerDisplayName: 'Citra',
      winnerPlatform: 'twitch',
      endReason: 'HOST_STOP',
      endedAt: T0,
      bidCount: 2,
    });
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([3, 1]);
    expect(repo.getBidById(2).isValid).toBe(false);
    expect(repo.listBlacklist()).toEqual([
      {
        id: 1,
        platform: 'youtube',
        username: 'andi_yt',
        reason: 'spam',
        createdAt: T0 + 5000,
      },
    ]);
    expect(lastPayload('blacklist:update')).toEqual({ blacklist: repo.listBlacklist() });
  });

  it('PAUSED: kick membatalkan bid tanpa mengakhiri lelang; jika semua bid habis status tetap PAUSED', () => {
    start({
      durationSeconds: 30,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(chat('!bid 100k')).toMatchObject({ accepted: true, bid: { id: 1 } });
    expect(
      chat('!bid 110k', { platform: 'youtube', username: 'andi_yt', displayName: 'Andi YT' }),
    ).toMatchObject({ accepted: true, bid: { id: 2 } });
    vi.advanceTimersByTime(5000);
    manager.pause();
    expect(manager.getState()).toMatchObject({ status: 'PAUSED', remainingSeconds: 25 });
    expect(vi.getTimerCount()).toBe(0);
    clearEvents();

    let snapshot = manager.kickBidder({
      platform: 'youtube',
      username: 'andi_yt',
      reason: 'spam',
    });
    expect(names()).toEqual(['state:update', 'blacklist:update']);
    expect(snapshot).toMatchObject({
      status: 'PAUSED',
      currentHighestBid: 100000,
      minNextBid: 110000,
      highestBidder: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
      topBidders: [
        { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 100000 },
      ],
      remainingSeconds: 25,
      endedAt: null,
    });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'PAUSED', bidCount: 1 });
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([1]);
    expect(vi.getTimerCount()).toBe(0);

    clearEvents();
    snapshot = manager.kickBidder({ platform: 'tiktok', username: 'budi_santoso' });
    expect(names()).toEqual(['state:update', 'blacklist:update']);
    expect(payloads('auction:cancelled')).toEqual([]);
    expect(payloads('auction:sold')).toEqual([]);
    expect(snapshot).toMatchObject({
      status: 'PAUSED',
      currentHighestBid: null,
      minNextBid: 100000,
      highestBidder: null,
      topBidders: [],
      remainingSeconds: 25,
      endedAt: null,
    });
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'PAUSED', bidCount: 0 });
    expect(repo.getValidBids(1)).toEqual([]);
    expect(repo.listBlacklist()).toEqual([
      {
        id: 2,
        platform: 'tiktok',
        username: 'budi_santoso',
        reason: null,
        createdAt: T0 + 5000,
      },
      {
        id: 1,
        platform: 'youtube',
        username: 'andi_yt',
        reason: 'spam',
        createdAt: T0 + 5000,
      },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('memvalidasi payload dan status tanpa efek samping saat gagal', () => {
    expectStateError(
      () => manager.kickBidder({ platform: 'tiktok', username: 'budi_santoso' }),
      'INVALID_STATE',
    );
    expect(events).toEqual([]);
    expect(repo.listBlacklist()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    clearEvents();

    const invalidPayloads = [
      undefined,
      null,
      [],
      'x',
      {},
      { platform: 'zoom', username: 'budi_santoso' },
      { platform: 'tiktok', username: '   ' },
      { platform: 'tiktok', username: '@' },
      { platform: 'tiktok', username: 'budi_santoso', reason: 123 },
      { platform: 'tiktok', username: 'budi_santoso', reason: [] },
    ];
    for (const payload of invalidPayloads) {
      expectStateError(() => manager.kickBidder(payload), 'INVALID_PAYLOAD');
      expect(events).toEqual([]);
      expect(manager.getState().status).toBe('LIVE');
      expect(repo.listBlacklist()).toEqual([]);
      expect(repo.getValidBids(1)).toEqual([]);
      expect(vi.getTimerCount()).toBe(1);
    }
  });
});

describe('manualBid', () => {
  it('menerima manual bid: platform manual, username default dari displayName, raw_message manual:<amount>', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 0,
    });
    clearEvents();

    const snapshot = manager.manualBid({ displayName: '  VIP   Buyer  ', amount: 250000 });

    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(snapshot).toEqual(lastPayload('state:update'));
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 250000,
      minNextBid: 260000,
      highestBidder: { username: 'vip_buyer', displayName: 'VIP   Buyer', platform: 'manual' },
      topBidders: [
        { username: 'vip_buyer', displayName: 'VIP   Buyer', platform: 'manual', amount: 250000 },
      ],
      remainingSeconds: 60,
      lastExtendedAt: null,
    });
    expect(lastPayload('bid:accepted')).toEqual({
      auctionId: 1,
      bid: {
        id: 1,
        platform: 'manual',
        username: 'vip_buyer',
        displayName: 'VIP   Buyer',
        amount: 250000,
        rawMessage: 'manual:250000',
        serverTimestamp: T0,
      },
      isBin: false,
      currentHighestBid: 250000,
      remainingSeconds: 60,
    });
    expect(repo.getValidBids(1)).toEqual([
      expect.objectContaining({
        platform: 'manual',
        username: 'vip_buyer',
        displayName: 'VIP   Buyer',
        amount: 250000,
        rawMessage: 'manual:250000',
        isValid: true,
      }),
    ]);
    expect(repo.getAuctionById(1).bidCount).toBe(1);
  });

  it('melewati blacklist & anti-typo cap, serta memakai username eksplisit yang dinormalisasi', () => {
    start({
      durationSeconds: 60,
      binPrice: null,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 0,
    });
    repo.addBlacklist({
      platform: 'manual',
      username: 'vip_buyer',
      reason: 'manual ban',
      createdAt: T0 - 1000,
    });
    expect(repo.isBlacklisted('manual', 'vip_buyer')).toBe(true);
    clearEvents();

    // Nominal 250k > cap 200k dan username ada di blacklist: manual override tetap diterima.
    const snapshot = manager.manualBid({
      displayName: 'VIP Buyer',
      username: '@VIP_Buyer',
      amount: 250000,
    });
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 250000,
      minNextBid: 260000,
      highestBidder: { username: 'vip_buyer', displayName: 'VIP Buyer', platform: 'manual' },
    });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(lastPayload('bid:accepted').bid).toMatchObject({
      id: 1,
      platform: 'manual',
      username: 'vip_buyer',
      displayName: 'VIP Buyer',
      amount: 250000,
      rawMessage: 'manual:250000',
    });
  });

  it('BIN manual: nominal >= binPrice di-cap ke binPrice, lewati anti-typo & anti-sniping', () => {
    start({
      durationSeconds: 12,
      binPrice: 500000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    vi.advanceTimersByTime(5000); // sisa 7 detik
    clearEvents();

    const snapshot = manager.manualBid({ displayName: 'Andi YT', amount: 900000 });
    const soldAt = T0 + 5000;

    expect(names()).toEqual(['state:update', 'bid:accepted', 'auction:sold']);
    expect(payloads('timer:extended')).toEqual([]);
    expect(snapshot).toEqual(lastPayload('state:update'));
    expect(snapshot).toMatchObject({
      status: 'SOLD',
      currentHighestBid: 500000,
      minNextBid: null,
      highestBidder: { username: 'andi_yt', displayName: 'Andi YT', platform: 'manual' },
      topBidders: [
        { username: 'andi_yt', displayName: 'Andi YT', platform: 'manual', amount: 500000 },
      ],
      remainingSeconds: 0,
      lastExtendedAt: null,
      endedAt: soldAt,
    });
    expect(lastPayload('bid:accepted')).toEqual({
      auctionId: 1,
      bid: {
        id: 1,
        platform: 'manual',
        username: 'andi_yt',
        displayName: 'Andi YT',
        amount: 500000,
        rawMessage: 'manual:900000',
        serverTimestamp: soldAt,
      },
      isBin: true,
      currentHighestBid: 500000,
      remainingSeconds: 0,
    });
    expect(lastPayload('auction:sold')).toEqual({
      auctionId: 1,
      itemName: BASE_START.itemName,
      winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'manual' },
      finalPrice: 500000,
      reason: 'BIN',
      endedAt: soldAt,
    });
    expect(repo.getAuctionById(1)).toMatchObject({
      status: 'SOLD',
      finalPrice: 500000,
      winnerUsername: 'andi_yt',
      winnerDisplayName: 'Andi YT',
      winnerPlatform: 'manual',
      endReason: 'BIN',
      endedAt: soldAt,
      bidCount: 1,
    });
    expect(repo.getValidBids(1)[0]).toMatchObject({
      amount: 500000,
      rawMessage: 'manual:900000',
      isValid: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('non-BIN manual bid tetap memicu anti-sniping di dalam threshold', () => {
    start({
      durationSeconds: 20,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 10,
      antiSnipeExtendSec: 15,
    });
    vi.advanceTimersByTime(12000); // sisa 8 detik
    clearEvents();

    const snapshot = manager.manualBid({ displayName: 'VIP Buyer', amount: 100000 });
    const extendedAt = T0 + 12000;

    expect(names()).toEqual(['state:update', 'bid:accepted', 'timer:extended']);
    expect(snapshot).toEqual(lastPayload('state:update'));
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 100000,
      minNextBid: 110000,
      remainingSeconds: 23,
      lastExtendedAt: extendedAt,
    });
    expect(lastPayload('bid:accepted')).toMatchObject({
      isBin: false,
      currentHighestBid: 100000,
      remainingSeconds: 23,
      bid: { platform: 'manual', username: 'vip_buyer', amount: 100000 },
    });
    expect(lastPayload('timer:extended')).toEqual({
      auctionId: 1,
      addedSeconds: 15,
      remainingSeconds: 23,
      lastExtendedAt: extendedAt,
    });
  });

  it('menolak status non-LIVE, nominal < minimum, dan payload tidak valid dengan error yang sesuai', () => {
    expectStateError(
      () => manager.manualBid({ displayName: 'VIP Buyer', amount: 100000 }),
      'INVALID_STATE',
    );
    expect(events).toEqual([]);
    expect(repo.getHistory()).toEqual([]);

    start({
      durationSeconds: 60,
      binPrice: 500000,
      antiTypoCapMultiplier: 10,
      antiSnipeThresholdSec: 0,
    });

    const invalidAmounts = [
      0,
      -1,
      1.5,
      '100000',
      null,
      undefined,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ];
    for (const amount of invalidAmounts) {
      clearEvents();
      expectStateError(
        () => manager.manualBid({ displayName: 'VIP Buyer', amount }),
        'INVALID_PAYLOAD',
      );
      expect(events).toEqual([]);
      expect(repo.getValidBids(1)).toEqual([]);
    }

    const invalidPayloads = [
      null,
      undefined,
      [],
      'manual',
      {},
      { displayName: '   ', amount: 100000 },
      { displayName: 123, amount: 100000 },
      { displayName: 'VIP Buyer', username: '   ', amount: 100000 },
      { displayName: 'VIP Buyer', username: '@', amount: 100000 },
    ];
    for (const payload of invalidPayloads) {
      clearEvents();
      expectStateError(() => manager.manualBid(payload), 'INVALID_PAYLOAD');
      expect(events).toEqual([]);
      expect(manager.getState()).toMatchObject({
        status: 'LIVE',
        currentHighestBid: null,
        minNextBid: 100000,
      });
      expect(repo.getValidBids(1)).toEqual([]);
    }

    // Di bawah openBid → BID_TOO_LOW (dipetakan ke INVALID_PAYLOAD).
    clearEvents();
    expectStateError(
      () => manager.manualBid({ displayName: 'VIP Buyer', amount: 99999 }),
      'INVALID_PAYLOAD',
    );
    expect(events).toEqual([]);

    // Tepat di batas minimum pertama → diterima.
    clearEvents();
    expect(
      manager.manualBid({ displayName: 'VIP Buyer', amount: 100000 }),
    ).toMatchObject({
      status: 'LIVE',
      currentHighestBid: 100000,
      minNextBid: 110000,
    });
    expect(names()).toEqual(['state:update', 'bid:accepted']);
    expect(repo.getValidBids(1).map((bid) => bid.id)).toEqual([1]);

    // Di bawah minNext 110k → ditolak tanpa mengubah state.
    clearEvents();
    expectStateError(
      () => manager.manualBid({ displayName: 'Andi YT', amount: 109999 }),
      'INVALID_PAYLOAD',
    );
    expect(events).toEqual([]);
    expect(manager.getState()).toMatchObject({ currentHighestBid: 100000, minNextBid: 110000 });

    // PAUSED → INVALID_STATE.
    manager.pause();
    clearEvents();
    expectStateError(
      () => manager.manualBid({ displayName: 'Andi YT', amount: 110000 }),
      'INVALID_STATE',
    );
    expect(events).toEqual([]);
    expect(manager.getState()).toMatchObject({ status: 'PAUSED', currentHighestBid: 100000 });
    expect(vi.getTimerCount()).toBe(0);

    // SOLD → INVALID_STATE.
    manager.resume();
    manager.stop(); // ada bid → SOLD HOST_STOP
    clearEvents();
    expectStateError(
      () => manager.manualBid({ displayName: 'Andi YT', amount: 110000 }),
      'INVALID_STATE',
    );
    expect(events).toEqual([]);
    expect(manager.getState().status).toBe('SOLD');
    expect(repo.getAuctionById(1)).toMatchObject({ status: 'SOLD', bidCount: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('factory, timer injection & shutdown', () => {
  it('createStateManager memakai timers & now yang diinjeksi, serta membersihkan timer/listener saat shutdown', () => {
    let clock = T0;
    let nextHandle = 1;
    const pending = new Map();
    const timers = {
      setTimeout: vi.fn((fn, delay) => {
        const id = nextHandle++;
        pending.set(id, { fn, delay, dueAt: clock + delay });
        return id;
      }),
      clearTimeout: vi.fn((id) => {
        pending.delete(id);
      }),
    };
    const custom = createStateManager({ repository: repo, now: () => clock, timers });
    const customEvents = [];
    for (const name of EVENT_NAMES) {
      custom.on(name, (payload) => customEvents.push({ name, payload }));
    }

    const snapshot = custom.startAuction({
      ...BASE_START,
      durationSeconds: 10,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });
    expect(snapshot).toMatchObject({
      status: 'LIVE',
      startedAt: T0,
      remainingSeconds: 10,
    });
    expect(timers.setTimeout).toHaveBeenCalledTimes(1);
    expect(timers.setTimeout.mock.calls[0][1]).toBe(1000);
    expect(pending.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0); // tidak memakai timer global

    // Jalankan tick pertama pada T0+1000.
    const [firstId, firstTimer] = [...pending.entries()][0];
    pending.delete(firstId);
    clock = T0 + 1000;
    firstTimer.fn();

    expect(customEvents.map((event) => event.name)).toEqual(['state:update', 'timer:tick']);
    expect(customEvents[1].payload).toEqual({
      auctionId: 1,
      remainingSeconds: 9,
      status: 'LIVE',
    });
    expect(custom.getState().remainingSeconds).toBe(9);
    expect(timers.setTimeout).toHaveBeenCalledTimes(2);
    expect(timers.setTimeout.mock.calls[1][1]).toBe(1000);
    expect(pending.size).toBe(1);

    // Pause pada T0+1200 membekukan sisa 8800 ms dan membersihkan timer.
    clock = T0 + 1200;
    custom.pause();
    expect(pending.size).toBe(0);
    expect(timers.clearTimeout).toHaveBeenCalledTimes(1);
    expect(custom.getState()).toMatchObject({
      status: 'PAUSED',
      remainingSeconds: 9, // ceil(8800 / 1000)
    });
    expect(vi.getTimerCount()).toBe(0);

    // Resume pada T0+5000 menetapkan deadline baru T0+13800 dan menjadwalkan timer baru.
    clock = T0 + 5000;
    custom.resume();
    expect(custom.getState()).toMatchObject({
      status: 'LIVE',
      remainingSeconds: 9,
    });
    expect(timers.setTimeout).toHaveBeenCalledTimes(3);
    expect(timers.setTimeout.mock.calls[2][1]).toBe(1000);
    expect(pending.size).toBe(1);
    const [lastId, lastTimer] = [...pending.entries()][0];
    expect(lastTimer.dueAt).toBe(T0 + 6000);

    // Shutdown membersihkan timer & listener.
    custom.shutdown();
    expect(pending.size).toBe(0);
    expect(timers.clearTimeout).toHaveBeenCalledTimes(2);
    expect(timers.clearTimeout).toHaveBeenLastCalledWith(lastId);
    for (const name of EVENT_NAMES) {
      expect(custom.listenerCount(name)).toBe(0);
    }
    expect(customEvents.map((event) => event.name)).toEqual([
      'state:update',
      'timer:tick',
      'state:update',
      'state:update',
    ]);
  });

  it('factory membuat instance terisolasi dengan now masing-masing', () => {
    const other = createStateManager({ repository: repo, now: () => T0 + 5000 });
    const otherEvents = [];
    other.on('state:update', (payload) => otherEvents.push(payload));

    expect(manager.getState().status).toBe('IDLE');
    const snapshot = other.startAuction({
      ...BASE_START,
      durationSeconds: 30,
      binPrice: null,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
    });

    expect(snapshot).toMatchObject({
      auctionId: 1,
      status: 'LIVE',
      startedAt: T0 + 5000,
      remainingSeconds: 30,
    });
    expect(manager.getState().status).toBe('IDLE');
    expect(events).toEqual([]);
    expect(otherEvents).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    other.shutdown();
    expect(vi.getTimerCount()).toBe(0);
    expect(other.listenerCount('state:update')).toBe(0);
    expect(events).toEqual([]);
  });

  it('shutdown membersihkan timer aktif dan seluruh listener tanpa event lanjutan', () => {
    start({ durationSeconds: 60, binPrice: null });
    const eventCountBefore = events.length;
    expect(eventCountBefore).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    for (const name of EVENT_NAMES) {
      expect(manager.listenerCount(name)).toBe(1);
    }

    manager.shutdown();
    manager.shutdown(); // idempoten

    expect(vi.getTimerCount()).toBe(0);
    for (const name of EVENT_NAMES) {
      expect(manager.listenerCount(name)).toBe(0);
    }

    vi.advanceTimersByTime(65000);
    expect(events).toHaveLength(eventCountBefore);
  });
});
