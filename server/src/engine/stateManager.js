import { EventEmitter } from 'node:events';
import { createRepository, normalizeUsername, PLATFORMS, RepositoryError } from '../db/repository.js';
import { DEFAULT_CURRENCY, validateCurrency, validateItemMedia } from '../db/validators.js';
import { parseBid, validateBid, validateManualBid } from './bidParser.js';

export const STATE_MANAGER_ERROR_CODES = Object.freeze([
  'INVALID_PAYLOAD',
  'INVALID_STATE',
  'NO_BID_TO_UNDO',
  'INTERNAL_ERROR',
]);

const CHAT_PLATFORMS = new Set(['youtube', 'tiktok', 'twitch']);
const LIVE_OR_PAUSED = new Set(['LIVE', 'PAUSED']);
const UNDOABLE_STATUSES = new Set(['LIVE', 'PAUSED', 'SOLD']);

/** Error domain untuk aksi Host; `code` dipetakan langsung ke ack Socket.io. */
export class StateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StateError';
    this.code = code;
  }
}

const DEFAULT_TIMERS = {
  // Wrapper memanggil global secara dinamis agar fake timers (Vitest) tetap terdeteksi.
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIntegerInRange(value, min, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function requireInteger(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!isIntegerInRange(value, min, max)) {
    throw new StateError('INVALID_PAYLOAD', `${name} harus integer ${min}..${max}`);
  }
  return value;
}

function bidderKey(bidder) {
  return bidder ? `${bidder.platform}\u0000${bidder.username}` : null;
}

function mapRepositoryError(error) {
  if (error instanceof RepositoryError) {
    return new StateError('INVALID_PAYLOAD', error.message);
  }
  return error;
}

function cloneCurrency(currency) {
  return currency ? { ...currency } : { ...DEFAULT_CURRENCY };
}

function createIdleState() {
  return {
    auctionId: null,
    status: 'IDLE',
    itemName: null,
    itemDisplayMode: 'text',
    itemImageUrl: null,
    currency: { ...DEFAULT_CURRENCY },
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
    highestBidder: null,
    topBidders: [],
    lastExtendedAt: null,
    startedAt: null,
    endedAt: null,
  };
}

/** Validasi & normalisasi payload auction:start sesuai ARCHITECTURE §5.1. */
export function normalizeStartPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new StateError('INVALID_PAYLOAD', 'Payload auction:start harus berupa objek');
  }

  const itemName = typeof payload.itemName === 'string' ? payload.itemName.trim() : '';
  if (!itemName) throw new StateError('INVALID_PAYLOAD', 'itemName wajib diisi');
  if (itemName.length > 120) {
    throw new StateError('INVALID_PAYLOAD', 'itemName maksimal 120 karakter');
  }

  const openBid = requireInteger(payload.openBid, 'openBid', { min: 1 });
  const bidIncrement = requireInteger(payload.bidIncrement, 'bidIncrement', { min: 1 });
  const durationSeconds = requireInteger(payload.durationSeconds, 'durationSeconds', {
    min: 1,
    max: 86400,
  });

  const binPrice =
    payload.binPrice === undefined || payload.binPrice === null ? null : payload.binPrice;
  if (binPrice !== null && (!isIntegerInRange(binPrice, 1) || binPrice <= openBid)) {
    throw new StateError('INVALID_PAYLOAD', 'binPrice harus null atau integer > openBid');
  }

  const allowPlainNumber =
    payload.allowPlainNumber === undefined ? true : payload.allowPlainNumber;
  if (typeof allowPlainNumber !== 'boolean') {
    throw new StateError('INVALID_PAYLOAD', 'allowPlainNumber harus boolean');
  }

  const plainNumberMultiplier =
    payload.plainNumberMultiplier === undefined ? 1000 : payload.plainNumberMultiplier;
  if (plainNumberMultiplier !== 1 && plainNumberMultiplier !== 1000) {
    throw new StateError('INVALID_PAYLOAD', 'plainNumberMultiplier harus 1 atau 1000');
  }

  const antiTypoCapMultiplier =
    payload.antiTypoCapMultiplier === undefined ? 10 : payload.antiTypoCapMultiplier;
  requireInteger(antiTypoCapMultiplier, 'antiTypoCapMultiplier', { min: 0 });

  const antiSnipeThresholdSec =
    payload.antiSnipeThresholdSec === undefined ? 10 : payload.antiSnipeThresholdSec;
  requireInteger(antiSnipeThresholdSec, 'antiSnipeThresholdSec', { min: 0 });

  const antiSnipeExtendSec =
    payload.antiSnipeExtendSec === undefined ? 15 : payload.antiSnipeExtendSec;
  requireInteger(antiSnipeExtendSec, 'antiSnipeExtendSec', { min: 0 });

  let media;
  try {
    media = validateItemMedia({
      itemDisplayMode: payload.itemDisplayMode,
      itemImageUrl: payload.itemImageUrl,
    });
  } catch (error) {
    throw mapRepositoryError(error);
  }

  return {
    itemName,
    itemDisplayMode: media.itemDisplayMode,
    itemImageUrl: media.itemImageUrl,
    openBid,
    bidIncrement,
    binPrice,
    durationSeconds,
    allowPlainNumber,
    plainNumberMultiplier,
    antiTypoCapMultiplier,
    antiSnipeThresholdSec,
    antiSnipeExtendSec,
  };
}

function normalizeKickPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new StateError('INVALID_PAYLOAD', 'Payload auction:kick_bidder harus berupa objek');
  }
  const platform = typeof payload.platform === 'string' ? payload.platform.trim().toLowerCase() : '';
  if (!PLATFORMS.includes(platform)) {
    throw new StateError('INVALID_PAYLOAD', `platform tidak dikenal: "${payload.platform}"`);
  }
  const username = normalizeUsername(payload.username);
  if (!username) throw new StateError('INVALID_PAYLOAD', 'username wajib diisi');

  let reason = null;
  if (payload.reason !== undefined && payload.reason !== null) {
    if (typeof payload.reason !== 'string') {
      throw new StateError('INVALID_PAYLOAD', 'reason harus string');
    }
    reason = payload.reason.trim() || null;
  }
  return { platform, username, reason };
}

function normalizeManualBidPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new StateError('INVALID_PAYLOAD', 'Payload auction:manual_bid harus berupa objek');
  }
  const displayName = typeof payload.displayName === 'string' ? payload.displayName.trim() : '';
  if (!displayName) throw new StateError('INVALID_PAYLOAD', 'displayName wajib diisi');

  let username;
  if (payload.username !== undefined && payload.username !== null) {
    username = normalizeUsername(payload.username);
    if (!username) throw new StateError('INVALID_PAYLOAD', 'username tidak valid');
  } else {
    username = normalizeUsername(displayName.replace(/\s+/g, '_'));
    if (!username) throw new StateError('INVALID_PAYLOAD', 'displayName tidak dapat dijadikan username');
  }

  return { displayName, username, amount: payload.amount };
}

function normalizeChatMessage(chatMessage) {
  if (!isPlainObject(chatMessage)) {
    throw new StateError('INVALID_PAYLOAD', 'Pesan chat tidak valid');
  }
  const platform = typeof chatMessage.platform === 'string' ? chatMessage.platform.trim().toLowerCase() : '';
  if (!CHAT_PLATFORMS.has(platform)) {
    throw new StateError('INVALID_PAYLOAD', `Platform chat tidak dikenal: "${chatMessage.platform}"`);
  }
  const username = normalizeUsername(chatMessage.username);
  if (!username) throw new StateError('INVALID_PAYLOAD', 'username pesan chat wajib diisi');
  if (typeof chatMessage.message !== 'string') {
    throw new StateError('INVALID_PAYLOAD', 'message pesan chat harus string');
  }
  const displayName =
    (typeof chatMessage.displayName === 'string' ? chatMessage.displayName.trim() : '') || username;
  return { platform, username, displayName, message: chatMessage.message };
}

function manualBidErrorMessage(reason, state) {
  switch (reason) {
    case 'BID_TOO_LOW': {
      const min = state.currentHighestBid === null
        ? state.openBid
        : state.currentHighestBid + state.bidIncrement;
      return `Nominal manual di bawah minimum bid (${min})`;
    }
    case 'INVALID_FORMAT':
      return 'Nominal manual harus integer positif';
    case 'AUCTION_NOT_LIVE':
      return 'Manual bid hanya dapat dilakukan saat lelang LIVE';
    default:
      return `Manual bid ditolak: ${reason}`;
  }
}

export class StateManager extends EventEmitter {
  constructor({ repository, now = Date.now, timers = DEFAULT_TIMERS } = {}) {
    super();
    if (!repository) throw new Error('StateManager membutuhkan repository');
    this.repository = repository;
    this.now = now;
    this.timers = timers;

    this.state = createIdleState();
    this.deadlineMs = null; // aktif hanya saat LIVE
    this.frozenRemainingMs = 0; // dipakai saat PAUSED (dan nilai awal durasi)
    this.tickHandle = null;
    this._queue = Promise.resolve();
    this._shutdown = false;
  }

  /** Serialisasi seluruh mutasi state dan expiry timer secara FIFO. */
  _enqueue(task) {
    const run = this._queue.then(task, task);
    this._queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  // ---------------------------------------------------------------------------
  // Snapshot & helper internal
  // ---------------------------------------------------------------------------

  getState() {
    return this._buildSnapshot(this.now());
  }

  _remainingMs(nowMs) {
    if (this.state.status === 'LIVE' && this.deadlineMs !== null) {
      return Math.max(0, this.deadlineMs - nowMs);
    }
    if (this.state.status === 'PAUSED') {
      return Math.max(0, this.frozenRemainingMs);
    }
    return 0;
  }

  _buildSnapshot(nowMs) {
    const st = this.state;
    const isActive = st.status === 'LIVE' || st.status === 'PAUSED';
    const hasBid = st.currentHighestBid !== null && st.currentHighestBid !== undefined;
    const remainingMs = this._remainingMs(nowMs);

    return {
      auctionId: st.auctionId,
      status: st.status,
      itemName: st.itemName,
      itemDisplayMode: st.itemDisplayMode,
      itemImageUrl: st.itemImageUrl,
      currency: cloneCurrency(st.currency),
      openBid: st.openBid,
      bidIncrement: st.bidIncrement,
      binPrice: st.binPrice,
      durationSeconds: st.durationSeconds,
      allowPlainNumber: st.allowPlainNumber,
      plainNumberMultiplier: st.plainNumberMultiplier,
      antiTypoCapMultiplier: st.antiTypoCapMultiplier,
      antiSnipeThresholdSec: st.antiSnipeThresholdSec,
      antiSnipeExtendSec: st.antiSnipeExtendSec,
      currentHighestBid: st.currentHighestBid,
      minNextBid: isActive
        ? (hasBid ? st.currentHighestBid + st.bidIncrement : st.openBid)
        : null,
      highestBidder: st.highestBidder ? { ...st.highestBidder } : null,
      topBidders: st.topBidders.map((entry) => ({ ...entry })),
      remainingSeconds: isActive ? Math.ceil(remainingMs / 1000) : 0,
      lastExtendedAt: st.lastExtendedAt,
      startedAt: st.startedAt,
      endedAt: st.endedAt,
    };
  }

  _emitState(nowMs = this.now()) {
    this.emit('state:update', this._buildSnapshot(nowMs));
  }

  _applyLeaderboard(validBids) {
    const topBidders = [];
    const seen = new Set();

    for (const bid of validBids) {
      const key = `${bid.platform}\u0000${bid.username}`;
      if (seen.has(key)) continue;
      seen.add(key);
      topBidders.push({
        username: bid.username,
        displayName: bid.displayName,
        platform: bid.platform,
        amount: bid.amount,
      });
      if (topBidders.length === 3) break;
    }

    const highest = validBids[0] ?? null;
    this.state.topBidders = topBidders;
    this.state.currentHighestBid = highest ? highest.amount : null;
    this.state.highestBidder = highest
      ? {
          username: highest.username,
          displayName: highest.displayName,
          platform: highest.platform,
        }
      : null;
  }

  _toAcceptedBid(row) {
    return {
      id: row.id,
      platform: row.platform,
      username: row.username,
      displayName: row.displayName,
      amount: row.amount,
      rawMessage: row.rawMessage,
      serverTimestamp: row.serverTimestamp,
    };
  }

  // ---------------------------------------------------------------------------
  // Timer (single chained timeout; tick tiap 1 detik, expiry tepat waktu)
  // ---------------------------------------------------------------------------

  _clearTickTimer() {
    if (this.tickHandle !== null) {
      this.timers.clearTimeout(this.tickHandle);
      this.tickHandle = null;
    }
  }

  _scheduleNextTick() {
    if (
      this._shutdown ||
      this.state.status !== 'LIVE' ||
      this.deadlineMs === null ||
      this.tickHandle !== null
    ) {
      return;
    }
    const remaining = Math.max(0, this.deadlineMs - this.now());
    const delay = Math.min(1000, remaining);
    this.tickHandle = this.timers.setTimeout(() => this._onTick(), delay);
  }

  _onTick() {
    this.tickHandle = null;
    if (this._shutdown || this.state.status !== 'LIVE' || this.deadlineMs === null) return;

    const nowMs = this.now();
    const remaining = this.deadlineMs - nowMs;
    if (remaining <= 0) {
      this._enqueue(async () => {
        if (this._shutdown || this.state.status !== 'LIVE' || this.deadlineMs === null) return;
        const tickNow = this.now();
        if (tickNow < this.deadlineMs) {
          this._scheduleNextTick();
          return;
        }
        await this._handleTimerExpired(tickNow);
      }).catch((error) => {
        console.error('Gagal memproses expiry timer lelang:', error);
      });
      return;
    }

    this.emit('timer:tick', {
      auctionId: this.state.auctionId,
      remainingSeconds: Math.ceil(remaining / 1000),
      status: 'LIVE',
    });
    this._scheduleNextTick();
  }

  /** Finalisasi lelang LIVE yang sudah melewati deadline sebelum aksi lain diproses. */
  async _settleExpiredAuction(nowMs) {
    if (this.state.status !== 'LIVE' || this.deadlineMs === null) return false;
    if (nowMs < this.deadlineMs) return false;
    await this._handleTimerExpired(nowMs);
    return true;
  }

  async _handleTimerExpired(nowMs) {
    if (this.state.status !== 'LIVE' || this.deadlineMs === null) return;

    const validBids = await this.repository.getValidBids(this.state.auctionId);
    if (validBids.length > 0) {
      this._applyLeaderboard(validBids);
      const payload = await this._finishSold({ reason: 'TIMER', endedAt: nowMs });
      this._emitState(nowMs);
      this.emit('auction:sold', payload);
    } else {
      const payload = await this._finishCancelled({ reason: 'NO_BIDS', endedAt: nowMs });
      this._emitState(nowMs);
      this.emit('auction:cancelled', payload);
    }
  }

  /** Mengubah state menjadi SOLD + persist DB. Tidak meng-emit event (dilakukan pemanggil). */
  async _finishSold({ reason, endedAt }) {
    const winner = this.state.highestBidder;
    const finalPrice = this.state.currentHighestBid;
    if (!winner || finalPrice === null) {
      throw new StateError('INVALID_STATE', 'Tidak ada penawar untuk difinalisasi sebagai SOLD');
    }

    await this.repository.finalizeAuction(this.state.auctionId, {
      status: 'SOLD',
      finalPrice,
      winnerUsername: winner.username,
      winnerDisplayName: winner.displayName,
      winnerPlatform: winner.platform,
      endReason: reason,
      endedAt,
    });

    this.state.status = 'SOLD';
    this.state.endedAt = endedAt;
    this.deadlineMs = null;
    this.frozenRemainingMs = 0;
    this._clearTickTimer();

    return {
      auctionId: this.state.auctionId,
      itemName: this.state.itemName,
      itemDisplayMode: this.state.itemDisplayMode,
      itemImageUrl: this.state.itemImageUrl,
      winner: { ...winner },
      finalPrice,
      reason,
      endedAt,
    };
  }

  /** Mengubah state menjadi CANCELLED + persist DB. Tidak meng-emit event. */
  async _finishCancelled({ reason, endedAt }) {
    await this.repository.finalizeAuction(this.state.auctionId, {
      status: 'CANCELLED',
      endReason: reason,
      endedAt,
    });

    this.state.status = 'CANCELLED';
    this.state.endedAt = endedAt;
    this.state.currentHighestBid = null;
    this.state.highestBidder = null;
    this.state.topBidders = [];
    this.deadlineMs = null;
    this.frozenRemainingMs = 0;
    this._clearTickTimer();

    return { auctionId: this.state.auctionId, reason, endedAt };
  }

  // ---------------------------------------------------------------------------
  // Aksi Host
  // ---------------------------------------------------------------------------

  /**
   * Memulai lelang baru (status LIVE). Hanya dari IDLE / SOLD / CANCELLED.
   * @returns {Promise<object>} snapshot state terbaru
   */
  startAuction(payload) {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (this.state.status === 'LIVE' || this.state.status === 'PAUSED') {
        throw new StateError('INVALID_STATE', `Tidak dapat memulai lelang saat status ${this.state.status}`);
      }

      const settings = normalizeStartPayload(payload);
      const durationMs = settings.durationSeconds * 1000;

      const appSettings = await this.repository.getSettings();
      let currency = { ...DEFAULT_CURRENCY };
      if (appSettings?.currency) {
        try {
          currency = validateCurrency(appSettings.currency);
        } catch (error) {
          throw mapRepositoryError(error);
        }
      }

      let auction;
      try {
        auction = await this.repository.createAuction({
          ...settings,
          currency,
          startedAt: nowMs,
        });
      } catch (error) {
        throw mapRepositoryError(error);
      }

      this._clearTickTimer();
      this.state = {
        auctionId: auction.id,
        status: 'LIVE',
        itemName: settings.itemName,
        itemDisplayMode: auction.itemDisplayMode ?? settings.itemDisplayMode,
        itemImageUrl:
          auction.itemImageUrl !== undefined ? auction.itemImageUrl : settings.itemImageUrl,
        currency: cloneCurrency(auction.currency ?? currency),
        openBid: settings.openBid,
        bidIncrement: settings.bidIncrement,
        binPrice: settings.binPrice,
        durationSeconds: settings.durationSeconds,
        allowPlainNumber: settings.allowPlainNumber,
        plainNumberMultiplier: settings.plainNumberMultiplier,
        antiTypoCapMultiplier: settings.antiTypoCapMultiplier,
        antiSnipeThresholdSec: settings.antiSnipeThresholdSec,
        antiSnipeExtendSec: settings.antiSnipeExtendSec,
        currentHighestBid: null,
        highestBidder: null,
        topBidders: [],
        lastExtendedAt: null,
        startedAt: auction.startedAt ?? nowMs,
        endedAt: null,
      };
      this.deadlineMs = nowMs + durationMs;
      this.frozenRemainingMs = durationMs;

      this._scheduleNextTick();
      this._emitState(nowMs);
      return this._buildSnapshot(nowMs);
    });
  }

  /** Menjeda lelang LIVE; timer dibekukan. */
  pause() {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (this.state.status !== 'LIVE') {
        throw new StateError('INVALID_STATE', 'Hanya lelang berstatus LIVE yang dapat dijeda');
      }

      const remaining = this.deadlineMs - nowMs;
      if (remaining <= 0) {
        await this._handleTimerExpired(nowMs);
        throw new StateError('INVALID_STATE', 'Lelang telah berakhir');
      }

      await this.repository.updateAuctionStatus(this.state.auctionId, 'PAUSED');
      this.frozenRemainingMs = remaining;
      this.deadlineMs = null;
      this.state.status = 'PAUSED';
      this._clearTickTimer();
      this._emitState(nowMs);
      return this._buildSnapshot(nowMs);
    });
  }

  /** Melanjutkan lelang PAUSED dari sisa waktu yang dibekukan. */
  resume() {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (this.state.status !== 'PAUSED') {
        throw new StateError('INVALID_STATE', 'Hanya lelang berstatus PAUSED yang dapat dilanjutkan');
      }

      await this.repository.updateAuctionStatus(this.state.auctionId, 'LIVE');
      this.state.status = 'LIVE';
      this.deadlineMs = nowMs + this.frozenRemainingMs;
      this._emitState(nowMs);

      if (this.frozenRemainingMs <= 0) {
        await this._handleTimerExpired(nowMs);
      } else {
        this._clearTickTimer();
        this._scheduleNextTick();
      }
      return this._buildSnapshot(nowMs);
    });
  }

  /** Menghentikan lelang aktif: ada bid → SOLD (HOST_STOP), tanpa bid → CANCELLED (HOST_STOP). */
  stop() {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (!LIVE_OR_PAUSED.has(this.state.status)) {
        throw new StateError('INVALID_STATE', 'Tidak ada lelang aktif yang dapat dihentikan');
      }

      const validBids = await this.repository.getValidBids(this.state.auctionId);
      if (validBids.length > 0) {
        this._applyLeaderboard(validBids);
        const payload = await this._finishSold({ reason: 'HOST_STOP', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:sold', payload);
      } else {
        const payload = await this._finishCancelled({ reason: 'HOST_STOP', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:cancelled', payload);
      }
      return this._buildSnapshot(nowMs);
    });
  }

  /** Menyetel ulang sisa waktu (LIVE/PAUSED) tanpa mengubah durationSeconds & tanpa anti-sniping. */
  resetTimer(payload = {}) {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (!LIVE_OR_PAUSED.has(this.state.status)) {
        throw new StateError('INVALID_STATE', 'Reset timer hanya dapat dilakukan saat lelang LIVE atau PAUSED');
      }
      if (payload !== undefined && payload !== null && !isPlainObject(payload)) {
        throw new StateError('INVALID_PAYLOAD', 'Payload auction:reset_timer harus berupa objek');
      }

      const rawSeconds = payload?.durationSeconds;
      const seconds =
        rawSeconds === undefined || rawSeconds === null ? this.state.durationSeconds : rawSeconds;
      requireInteger(seconds, 'durationSeconds', { min: 1, max: 86400 });

      const nextMs = seconds * 1000;
      this.frozenRemainingMs = nextMs;

      if (this.state.status === 'LIVE') {
        this.deadlineMs = nowMs + nextMs;
        this._clearTickTimer();
        this._scheduleNextTick();
      } else {
        this.deadlineMs = null;
      }

      this._emitState(nowMs);
      return this._buildSnapshot(nowMs);
    });
  }

  /**
   * Menyinkronkan snapshot mata uang global ke lelang aktif (LIVE/PAUSED).
   * Tidak menyentuh DB atau state untuk lelang IDLE / SOLD / CANCELLED.
   */
  syncActiveCurrency(currency) {
    return this._enqueue(async () => {
      let normalizedCurrency;
      try {
        normalizedCurrency = validateCurrency(currency);
      } catch (error) {
        throw mapRepositoryError(error);
      }

      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (!LIVE_OR_PAUSED.has(this.state.status)) {
        return this._buildSnapshot(nowMs);
      }

      try {
        await this.repository.updateAuctionCurrency(this.state.auctionId, normalizedCurrency);
      } catch (error) {
        throw mapRepositoryError(error);
      }

      this.state.currency = { ...normalizedCurrency };
      this._emitState(nowMs);
      return this._buildSnapshot(nowMs);
    });
  }

  /**
   * Membatalkan bid valid tertinggi.
   * - LIVE/PAUSED: pemenang sementara mundur ke bid berikutnya, timer tetap.
   * - SOLD: fallback ke penawar berikutnya (SOLD/FALLBACK) atau CANCELLED bila habis.
   */
  undoHighestBid() {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      const status = this.state.status;
      if (!UNDOABLE_STATUSES.has(status)) {
        throw new StateError('INVALID_STATE', `Undo tidak dapat dilakukan saat status ${status}`);
      }

      const auctionId = this.state.auctionId;
      const validBids = await this.repository.getValidBids(auctionId);
      if (validBids.length === 0) {
        throw new StateError('NO_BID_TO_UNDO', 'Tidak ada bid yang dapat dibatalkan');
      }

      const highestBid = validBids[0];
      await this.repository.invalidateBid(highestBid.id);
      const remaining = await this.repository.getValidBids(auctionId);
      this._applyLeaderboard(remaining);

      if (status !== 'SOLD') {
        this._emitState(nowMs);
        return this._buildSnapshot(nowMs);
      }

      if (remaining.length > 0) {
        const payload = await this._finishSold({ reason: 'FALLBACK', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:sold', payload);
      } else {
        const payload = await this._finishCancelled({ reason: 'FALLBACK_EXHAUSTED', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:cancelled', payload);
      }
      return this._buildSnapshot(nowMs);
    });
  }

  /**
   * Mem-blacklist penawar dan membatalkan seluruh bid-nya di lelang aktif,
   * lalu menghitung ulang pemenang/leaderboard (fallback bila pemenang SOLD terkena).
   */
  kickBidder(payload) {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      const { platform, username, reason } = normalizeKickPayload(payload);
      if (!UNDOABLE_STATUSES.has(this.state.status)) {
        throw new StateError('INVALID_STATE', `Kick tidak dapat dilakukan saat status ${this.state.status}`);
      }

      const wasSold = this.state.status === 'SOLD';
      const auctionId = this.state.auctionId;
      const previousWinnerKey = bidderKey(this.state.highestBidder);

      await this.repository.upsertBlacklist({ platform, username, reason, createdAt: nowMs });
      await this.repository.invalidateBidsByBidder(auctionId, platform, username);

      const remaining = await this.repository.getValidBids(auctionId);
      this._applyLeaderboard(remaining);
      const blacklistPayload = { blacklist: await this.repository.listBlacklist() };

      if (!wasSold) {
        this._emitState(nowMs);
        this.emit('blacklist:update', blacklistPayload);
        return this._buildSnapshot(nowMs);
      }

      if (remaining.length === 0) {
        const payloadOut = await this._finishCancelled({ reason: 'FALLBACK_EXHAUSTED', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:cancelled', payloadOut);
      } else if (bidderKey(this.state.highestBidder) !== previousWinnerKey) {
        const payloadOut = await this._finishSold({ reason: 'FALLBACK', endedAt: nowMs });
        this._emitState(nowMs);
        this.emit('auction:sold', payloadOut);
      } else {
        this._emitState(nowMs);
      }
      this.emit('blacklist:update', blacklistPayload);
      return this._buildSnapshot(nowMs);
    });
  }

  /**
   * Manual bid oleh Host (platform 'manual'). Melewati blacklist & anti-typo cap;
   * wajib LIVE, memenuhi minNextBid, menghormati BIN dan anti-sniping.
   */
  manualBid(payload) {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      if (this.state.status !== 'LIVE') {
        throw new StateError('INVALID_STATE', 'Manual bid hanya dapat dilakukan saat lelang LIVE');
      }

      const { displayName, username, amount } = normalizeManualBidPayload(payload);
      const verdict = validateManualBid({ state: this.state, amount });
      if (!verdict.accepted) {
        const code = verdict.reason === 'AUCTION_NOT_LIVE' ? 'INVALID_STATE' : 'INVALID_PAYLOAD';
        throw new StateError(code, manualBidErrorMessage(verdict.reason, this.state));
      }

      await this._commitAcceptedBid({
        platform: 'manual',
        username,
        displayName,
        rawMessage: `manual:${amount}`,
        amount: verdict.effectiveAmount,
        isBin: verdict.isBin,
        nowMs,
      });
      return this._buildSnapshot(nowMs);
    });
  }

  // ---------------------------------------------------------------------------
  // Pipeline pesan chat
  // ---------------------------------------------------------------------------

  /**
   * Memproses satu Normalized Chat Message dari aggregator/simulator.
   * Pesan bukan bid diabaikan tanpa event; bid yang gagal memicu `bid:rejected`.
   *
   * @returns {Promise<{ accepted: boolean, ignored: boolean, reason?: string, bid?: object, isBin?: boolean }>}
   */
  processChatMessage(chatMessage) {
    return this._enqueue(async () => {
      const nowMs = this.now();
      await this._settleExpiredAuction(nowMs);

      const { platform, username, displayName, message } = normalizeChatMessage(chatMessage);

      const parsed = parseBid(message, {
        allowPlainNumber: this.state.allowPlainNumber ?? true,
        plainNumberMultiplier: this.state.plainNumberMultiplier ?? 1000,
      });
      if (!parsed.isBid) return { accepted: false, ignored: true };

      const isBlacklisted =
        this.state.status === 'LIVE'
          ? await this.repository.isBlacklisted(platform, username)
          : false;

      const verdict = validateBid({ parsed, state: this.state, isBlacklisted });
      if (!verdict.accepted) {
        this.emit('bid:rejected', {
          platform,
          username,
          displayName,
          message,
          reason: verdict.reason,
          serverTimestamp: nowMs,
        });
        return { accepted: false, ignored: false, reason: verdict.reason };
      }

      const committed = await this._commitAcceptedBid({
        platform,
        username,
        displayName,
        rawMessage: message,
        amount: verdict.effectiveAmount,
        isBin: verdict.isBin,
        nowMs,
      });
      return { accepted: true, ignored: false, bid: committed.bid, isBin: committed.isBin };
    });
  }

  /**
   * Simpan bid valid, hitung ulang leaderboard, terapkan BIN/anti-sniping,
   * lalu emit event dengan urutan deterministik ARCHITECTURE §4.
   */
  async _commitAcceptedBid({ platform, username, displayName, rawMessage, amount, isBin, nowMs }) {
    const auctionId = this.state.auctionId;
    const stored = await this.repository.insertBid({
      auctionId,
      platform,
      username,
      displayName,
      amount,
      rawMessage,
      serverTimestamp: nowMs,
    });
    const bid = this._toAcceptedBid(stored);

    this._applyLeaderboard(await this.repository.getValidBids(auctionId));

    if (isBin) {
      const soldPayload = await this._finishSold({ reason: 'BIN', endedAt: nowMs });
      this._emitState(nowMs);
      this.emit('bid:accepted', {
        auctionId,
        bid,
        isBin: true,
        currentHighestBid: this.state.currentHighestBid,
        remainingSeconds: 0,
      });
      this.emit('auction:sold', soldPayload);
      return { bid, isBin: true };
    }

    const remainingBefore = this.deadlineMs - nowMs;
    const thresholdMs = this.state.antiSnipeThresholdSec * 1000;
    const extendMs = this.state.antiSnipeExtendSec * 1000;
    let extended = false;

    if (thresholdMs > 0 && extendMs > 0 && remainingBefore > 0 && remainingBefore < thresholdMs) {
      this.deadlineMs += extendMs;
      this.frozenRemainingMs = Math.max(0, this.deadlineMs - nowMs);
      this.state.lastExtendedAt = nowMs;
      extended = true;
    }

    const remainingSeconds = Math.ceil(Math.max(0, this.deadlineMs - nowMs) / 1000);
    this._emitState(nowMs);
    this.emit('bid:accepted', {
      auctionId,
      bid,
      isBin: false,
      currentHighestBid: this.state.currentHighestBid,
      remainingSeconds,
    });

    if (extended) {
      this.emit('timer:extended', {
        auctionId,
        addedSeconds: this.state.antiSnipeExtendSec,
        remainingSeconds,
        lastExtendedAt: nowMs,
      });
    }
    return { bid, isBin: false };
  }

  /** Membersihkan timer aktif dan seluruh listener (dipanggil saat server shutdown). */
  shutdown() {
    this._shutdown = true;
    this._clearTickTimer();
    this.removeAllListeners();
  }
}

export function createStateManager({
  repository = createRepository(),
  now = Date.now,
  timers = DEFAULT_TIMERS,
} = {}) {
  return new StateManager({ repository, now, timers });
}

let singleton = null;

/** Singleton runtime; dibuat lazy agar import modul (mis. unit test) tidak membuka DB. */
export function getStateManager() {
  if (!singleton) singleton = createStateManager();
  return singleton;
}
