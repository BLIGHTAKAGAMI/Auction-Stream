import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';

/**
 * Kontrak dasar seluruh Chat Aggregator (ARCHITECTURE §6).
 * Aggregator hanya mengeluarkan event `message` (Normalized Chat Message) dan `status`.
 */

export const CHAT_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch']);
export const CONNECTOR_STATUSES = Object.freeze([
  'CONNECTED',
  'CONNECTING',
  'DISCONNECTED',
  'ERROR',
]);

const CHAT_PLATFORM_SET = new Set(CHAT_PLATFORMS);

/** Error domain aggregator; `code` dipetakan ke error REST/socket. */
export class AggregatorError extends Error {
  constructor(message, code = 'INVALID_PAYLOAD') {
    super(message);
    this.name = 'AggregatorError';
    this.code = code;
  }
}

/** Username chat selalu lowercase, tanpa '@', tanpa spasi berlebih. */
export function normalizeChatUsername(username) {
  return String(username ?? '').trim().replace(/^@+/, '').toLowerCase();
}

function defaultRandomToken() {
  return crypto.randomBytes(4).toString('hex');
}

/**
 * Membuat Normalized Chat Message (ARCHITECTURE §3.A):
 * `{ id, platform, username, displayName, message, timestamp }`.
 * `id` unik berformat `msg_<ms>_<acak>`, `username` lowercase tanpa '@',
 * `timestamp` = server timestamp saat pesan diterima, `message` = teks asli.
 */
export function createNormalizedChatMessage({
  id,
  platform,
  username,
  displayName,
  message,
  timestamp = Date.now(),
  random = defaultRandomToken,
} = {}) {
  const normalizedPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  if (!CHAT_PLATFORM_SET.has(normalizedPlatform)) {
    throw new AggregatorError(`Platform chat tidak dikenal: "${platform}"`);
  }

  const normalizedUsername = normalizeChatUsername(username);
  if (!normalizedUsername) {
    throw new AggregatorError('username pesan chat wajib diisi');
  }

  if (typeof message !== 'string' || message.trim() === '') {
    throw new AggregatorError('message pesan chat wajib diisi');
  }

  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new AggregatorError('timestamp pesan chat tidak valid');
  }

  const token = typeof random === 'function' ? String(random() ?? '') : '';
  const messageId = typeof id === 'string' && id.trim() !== ''
    ? id
    : `msg_${timestamp}_${token || defaultRandomToken()}`;

  const normalizedDisplayName =
    (typeof displayName === 'string' ? displayName.trim() : '') || normalizedUsername;

  return {
    id: messageId,
    platform: normalizedPlatform,
    username: normalizedUsername,
    displayName: normalizedDisplayName,
    message,
    timestamp,
  };
}

/**
 * Basis semua konektor platform (YouTube, TikTok, Twitch).
 *
 * Subclass wajib meng-override `connect(targetId)` dan `disconnect()`, menangkap
 * semua error koneksi, serta memperbarui status lewat helper `_markConnecting`,
 * `_markConnected`, `_markError`, `_markDisconnected` (otomatis mengirim event
 * `status`). Kedua method tidak boleh melempar error ke server.
 *
 * Event:
 * - `'message'` → Normalized Chat Message
 * - `'status'`  → `{ platform, enabled, status, targetId, error }`
 */
export class BaseAggregator extends EventEmitter {
  constructor({ platform, now = Date.now, random = defaultRandomToken } = {}) {
    super();
    const normalizedPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    if (!CHAT_PLATFORM_SET.has(normalizedPlatform)) {
      throw new AggregatorError(`Platform aggregator tidak dikenal: "${platform}"`);
    }

    this.platform = normalizedPlatform;
    this.now = now;
    this.random = random;
    this._status = {
      platform: this.platform,
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    };
  }

  /** Mulai koneksi ke platform. Diimplementasikan subclass; tidak boleh melempar error. */
  async connect(_targetId) {}

  /** Hentikan koneksi & bersihkan listener/timer. Diimplementasikan subclass. */
  async disconnect() {}

  /** Snapshot status konektor (salinan, aman dimutasi pemanggil). */
  getStatus() {
    return { ...this._status };
  }

  /**
   * Mengubah sebagian field status dan meng-emit event `status` bila berubah.
   * Field `platform` tidak dapat diubah.
   */
  _setStatus(patch = {}) {
    const next = { ...this._status };
    for (const key of ['enabled', 'status', 'targetId', 'error']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
    }
    next.platform = this.platform;

    const changed = ['enabled', 'status', 'targetId', 'error'].some(
      (key) => next[key] !== this._status[key],
    );
    this._status = next;
    if (changed) this.emit('status', this.getStatus());
    return this.getStatus();
  }

  _markConnecting(targetId) {
    return this._setStatus({
      enabled: true,
      status: 'CONNECTING',
      targetId: typeof targetId === 'string' ? targetId : String(targetId ?? ''),
      error: null,
    });
  }

  _markConnected() {
    return this._setStatus({ enabled: true, status: 'CONNECTED', error: null });
  }

  _markError(error) {
    const message =
      error instanceof Error
        ? error.message || 'Terjadi kesalahan konektor'
        : typeof error === 'string' && error.trim() !== ''
          ? error.trim()
          : 'Terjadi kesalahan konektor';
    return this._setStatus({ enabled: true, status: 'ERROR', error: message });
  }

  _markDisconnected() {
    return this._setStatus({
      enabled: false,
      status: 'DISCONNECTED',
      targetId: null,
      error: null,
    });
  }

  /** Membangun Normalized Chat Message untuk platform aggregator ini. */
  createMessage({ username, displayName, message, timestamp = this.now(), id } = {}) {
    return createNormalizedChatMessage({
      id,
      platform: this.platform,
      username,
      displayName,
      message,
      timestamp,
      random: this.random,
    });
  }

  /** Helper subclass: normalisasi lalu emit event `message`. */
  _emitMessage(chat = {}) {
    const normalized = this.createMessage(chat);
    this.emit('message', normalized);
    return normalized;
  }
}

export default BaseAggregator;
