import { BaseAggregator } from './base.js';
import {
  DEFAULT_TIMERS,
  ReconnectBackoff,
  closeClientQuietly,
  detachListeners,
  getErrorMessage,
  normalizeTikTokTarget,
} from './connectorUtils.js';

/**
 * Konektor live chat TikTok (`tiktok-live-connector`, ARCHITECTURE §6).
 * - `targetId` = username TikTok tanpa `@` (dinormalisasi lowercase).
 * - Event `chat` → Normalized Chat Message dengan timestamp server.
 * - `disconnected` / `streamEnd` / `error` / kegagalan connect → ERROR + retry backoff.
 * - `disconnect()` membatalkan percobaan connect yang tertunda dan melepas listener.
 */

export const PLATFORM = 'tiktok';

async function defaultCreateConnection(uniqueId) {
  const { TikTokLiveConnection } = await import('tiktok-live-connector');
  return new TikTokLiveConnection(uniqueId);
}

export class TikTokAggregator extends BaseAggregator {
  constructor({
    now = Date.now,
    random,
    timers = DEFAULT_TIMERS,
    logger = console,
    createConnection,
    reconnect = {},
  } = {}) {
    super({ platform: PLATFORM, now, ...(random ? { random } : {}) });
    this.timers = timers ?? DEFAULT_TIMERS;
    this.logger = logger;
    this.createConnection =
      typeof createConnection === 'function' ? createConnection : defaultCreateConnection;
    this._desired = false;
    this._generation = 0;
    this._target = null;
    this._client = null;
    this._bindings = [];
    this._backoff = new ReconnectBackoff({
      timers: this.timers,
      ...reconnect,
      onRetry: () => {
        if (!this._desired || !this._target) return;
        const generation = this._generation;
        this._markConnecting(this._target);
        this._attemptConnect(generation);
      },
    });
  }

  _isCurrent(generation) {
    return this._desired && generation === this._generation;
  }

  _detachClient() {
    const client = this._client;
    const bindings = this._bindings;
    this._client = null;
    this._bindings = [];
    if (!client) return Promise.resolve();
    detachListeners(client, bindings);
    return closeClientQuietly(client, 'disconnect');
  }

  async connect(targetId) {
    this._desired = true;
    this._generation += 1;
    const generation = this._generation;
    this._backoff.reset();

    await this._detachClient();
    if (!this._isCurrent(generation)) return;

    let normalized;
    try {
      normalized = normalizeTikTokTarget(targetId);
    } catch (error) {
      const raw = typeof targetId === 'string' ? targetId.trim() : '';
      this._markConnecting(raw);
      this._markError(error);
      return;
    }

    this._markConnecting(normalized);
    this._target = normalized;
    this._attemptConnect(generation);
  }

  async _attemptConnect(generation) {
    if (!this._isCurrent(generation) || !this._target) return;

    const username = this._target;
    let client;
    try {
      client = await this.createConnection(username, { platform: PLATFORM });
      if (
        !client ||
        typeof client.on !== 'function' ||
        typeof client.connect !== 'function' ||
        typeof client.disconnect !== 'function'
      ) {
        throw new Error('Client TikTok tidak valid');
      }
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal membuat koneksi TikTok');
      return;
    }

    if (!this._isCurrent(generation)) {
      closeClientQuietly(client, 'disconnect');
      return;
    }

    this._client = client;
    const bindings = [];
    const bind = (event, handler) => {
      client.on(event, handler);
      bindings.push([event, handler]);
    };

    bind('connected', () => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      this._backoff.reset();
      this._markConnected();
    });

    bind('chat', (data) => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      this._handleChatMessage(data);
    });

    bind('disconnected', (info) => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      const reason =
        typeof info?.reason === 'string' && info.reason.trim() !== ''
          ? `Koneksi TikTok terputus: ${info.reason.trim()}`
          : 'Koneksi TikTok terputus';
      this._handleFailure(generation, new Error(reason), 'Koneksi TikTok terputus');
    });

    bind('streamEnd', () => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      this._handleFailure(generation, new Error('Live TikTok berakhir'), 'Live TikTok berakhir');
    });

    bind('error', (error) => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      this._handleFailure(generation, error, 'Terjadi kesalahan koneksi TikTok');
    });

    this._bindings = bindings;

    let result;
    try {
      result = client.connect();
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal terhubung ke live TikTok');
      return;
    }

    Promise.resolve(result).then(
      () => {
        if (!this._isCurrent(generation) || this._client !== client) return;
        this._backoff.reset();
        this._markConnected();
      },
      (error) => {
        if (!this._isCurrent(generation) || this._client !== client) return;
        this._handleFailure(generation, error, 'Gagal terhubung ke live TikTok');
      },
    );
  }

  _handleFailure(generation, error, fallback = 'Gagal terhubung ke live TikTok') {
    if (!this._isCurrent(generation)) return;
    const message = getErrorMessage(error, fallback);
    this._detachClient();
    this._markError(message);
    this._backoff.schedule();
  }

  _handleChatMessage(data) {
    if (!data || typeof data !== 'object') return;
    const user = data.user && typeof data.user === 'object' ? data.user : {};
    const username = user.uniqueId ?? user.unique_id ?? user.uniqueID ?? user.id;
    const displayName = user.nickname ?? user.displayName ?? username;
    const text = data.comment ?? data.content;
    const rawId = data.common?.msgId ?? data.msgId;

    try {
      this._emitMessage({
        id: typeof rawId === 'string' && rawId !== '' ? `tiktok_${rawId}` : undefined,
        username,
        displayName,
        message: typeof text === 'string' ? text : '',
        timestamp: this.now(),
      });
    } catch (error) {
      this.logger?.warn?.(
        `[aggregator:tiktok] abaikan pesan tidak valid: ${getErrorMessage(error, 'invalid')}`,
      );
    }
  }

  async disconnect() {
    this._desired = false;
    this._generation += 1;
    this._backoff.reset();
    await this._detachClient();
    this._markDisconnected();
  }
}

export function createTikTokAggregator(options = {}) {
  return new TikTokAggregator(options);
}

export default TikTokAggregator;
