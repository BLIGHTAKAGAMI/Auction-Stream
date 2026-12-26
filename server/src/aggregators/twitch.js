import tmi from 'tmi.js';
import { BaseAggregator } from './base.js';
import {
  DEFAULT_TIMERS,
  ReconnectBackoff,
  closeClientQuietly,
  detachListeners,
  getErrorMessage,
  normalizeTwitchTarget,
} from './connectorUtils.js';

/**
 * Konektor chat Twitch (`tmi.js`, ARCHITECTURE §6).
 * - `targetId` = nama channel tanpa `#` (dinormalisasi lowercase).
 * - Mode baca anonim secara default; kredensial opsional dari env
 *   `TWITCH_USERNAME` + `TWITCH_OAUTH` (atau opsi constructor).
 * - Reconnect internal tmi.js dimatikan; konektor mengelola backoff sendiri
 *   agar tidak ada timer tersembunyi yang bocor saat dimatikan.
 */

export const PLATFORM = 'twitch';

function resolveIdentity(options = {}) {
  const env = options.env ?? process.env ?? {};
  const username = String(options.username ?? env.TWITCH_USERNAME ?? '').trim();
  const oauth = String(options.oauth ?? options.password ?? env.TWITCH_OAUTH ?? '').trim();
  if (!username || !oauth) return null;
  return { username, password: oauth };
}

/** Factory default tmi.js Client; membaca anonim bila identity null. */
export function createTwitchClient({ channel, identity = null } = {}) {
  const clientOptions = {
    connection: {
      reconnect: false,
      secure: true,
    },
    channels: [channel],
    options: {
      skipUpdatingEmotesets: true,
      debug: false,
    },
  };
  if (identity) {
    clientOptions.identity = {
      username: identity.username,
      password: identity.password,
    };
  }
  return new tmi.Client(clientOptions);
}

export class TwitchAggregator extends BaseAggregator {
  constructor({
    now = Date.now,
    random,
    timers = DEFAULT_TIMERS,
    logger = console,
    createClient,
    reconnect = {},
    username,
    oauth,
    password,
    env,
  } = {}) {
    super({ platform: PLATFORM, now, ...(random ? { random } : {}) });
    this.timers = timers ?? DEFAULT_TIMERS;
    this.logger = logger;
    this.createClient = typeof createClient === 'function' ? createClient : createTwitchClient;
    this.identity = resolveIdentity({ username, oauth, password, env });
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

  /** Melepas client aktif tanpa mengubah status (dipakai saat ganti target/error). */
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

    // Ganti target / reconnect manual: bersihkan client lama lebih dulu.
    // Generation dinaikkan sebelum await agar event lama langsung diabaikan;
    // bila connect lain masuk selama await, panggilan ini berhenti dengan aman.
    await this._detachClient();
    if (!this._isCurrent(generation)) return;

    let normalized;
    try {
      normalized = normalizeTwitchTarget(targetId);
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

  _attemptConnect(generation) {
    if (!this._isCurrent(generation) || !this._target) return;

    const channel = this._target;
    let client;
    try {
      client = this.createClient({
        channel,
        identity: this.identity,
        platform: PLATFORM,
      });
      if (!client || typeof client.on !== 'function' || typeof client.connect !== 'function') {
        throw new Error('Client Twitch tidak valid');
      }
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal membuat koneksi Twitch');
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

    bind('disconnected', () => {
      if (!this._isCurrent(generation) || this._client !== client) return;
      this._handleFailure(generation, new Error('Koneksi Twitch terputus'), 'Koneksi Twitch terputus');
    });

    bind('message', (_channel, tags, message, self) => {
      if (!this._isCurrent(generation) || this._client !== client || self) return;
      this._handleChatMessage(tags, message);
    });

    this._bindings = bindings;

    let result;
    try {
      result = client.connect();
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal terhubung ke Twitch');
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
        this._handleFailure(generation, error, 'Gagal terhubung ke Twitch');
      },
    );
  }

  _handleFailure(generation, error, fallback = 'Gagal terhubung ke Twitch') {
    if (!this._isCurrent(generation)) return;
    const message = getErrorMessage(error, fallback);
    this._detachClient();
    this._markError(message);
    this._backoff.schedule();
  }

  _handleChatMessage(tags, message) {
    if (!tags || typeof tags !== 'object') return;
    const username = tags.username ?? tags.login ?? tags['display-name'];
    const displayName = tags['display-name'] ?? tags.displayName ?? username;
    const rawId = tags.id ?? tags['message-id'];
    try {
      this._emitMessage({
        id: typeof rawId === 'string' && rawId !== '' ? `twitch_${rawId}` : undefined,
        username,
        displayName,
        message: typeof message === 'string' ? message : String(message ?? ''),
        timestamp: this.now(),
      });
    } catch (error) {
      this.logger?.warn?.(
        `[aggregator:twitch] abaikan pesan tidak valid: ${getErrorMessage(error, 'invalid')}`,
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

export function createTwitchAggregator(options = {}) {
  return new TwitchAggregator(options);
}

export default TwitchAggregator;
