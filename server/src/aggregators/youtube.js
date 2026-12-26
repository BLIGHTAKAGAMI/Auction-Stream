import { BaseAggregator } from './base.js';
import {
  DEFAULT_TIMERS,
  ReconnectBackoff,
  closeClientQuietly,
  detachListeners,
  getErrorMessage,
  normalizeYouTubeTarget,
} from './connectorUtils.js';

/**
 * Konektor live chat YouTube (`youtubei.js`, ARCHITECTURE §6).
 * - `targetId` = Video ID 11 karakter, URL watch?v=... / youtu.be/... / live/...,
 *   atau username/@handle channel (`@nama` / `nama` / URL youtube.com/@nama).
 * - Untuk handle, live stream aktif diresolusi lewat `resolveURL('https://www.youtube.com/@handle/live')`
 *   (fallback `getChannel(...).getLiveStreams()`), lalu `Innertube.getInfo(videoId)` → `getLiveChat()`.
 * - Event `start` → CONNECTED; `error`/`end`/kegagalan koneksi → ERROR + retry backoff.
 * - `stop()` dipanggil saat disconnect / ganti target agar polling berhenti.
 */

export const PLATFORM = 'youtube';

const CHAT_ITEM_TYPES = new Set(['LiveChatTextMessage', 'LiveChatPaidMessage']);
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function extractVideoId(endpoint) {
  const candidates = [endpoint?.payload?.videoId, endpoint?.video_id, endpoint?.payload?.video_id];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && VIDEO_ID_RE.test(candidate)) return candidate;
  }
  return null;
}

async function defaultCreateInnertube() {
  const { Innertube } = await import('youtubei.js');
  return Innertube.create({ retrieve_player: false });
}

function extractText(message) {
  if (typeof message === 'string') return message;
  if (!message || typeof message !== 'object') return '';
  if (Array.isArray(message.runs)) {
    const joined = message.runs.map((run) => (typeof run?.text === 'string' ? run.text : '')).join('');
    if (joined !== '') return joined;
  }
  if (typeof message.simpleText === 'string') return message.simpleText;
  if (typeof message.toString === 'function') {
    const text = message.toString();
    if (typeof text === 'string' && text !== '[object Object]') return text;
  }
  return '';
}

export class YouTubeAggregator extends BaseAggregator {
  constructor({
    now = Date.now,
    random,
    timers = DEFAULT_TIMERS,
    logger = console,
    createInnertube,
    reconnect = {},
  } = {}) {
    super({ platform: PLATFORM, now, ...(random ? { random } : {}) });
    this.timers = timers ?? DEFAULT_TIMERS;
    this.logger = logger;
    this.createInnertube =
      typeof createInnertube === 'function' ? createInnertube : defaultCreateInnertube;
    this._desired = false;
    this._generation = 0;
    this._target = null;
    this._client = null;
    this._innertube = null;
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
    this._innertube = null;
    this._bindings = [];
    if (!client) return Promise.resolve();
    detachListeners(client, bindings);
    return closeClientQuietly(client, 'stop');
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
      normalized = normalizeYouTubeTarget(targetId);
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

    let innertube;
    try {
      innertube = await this.createInnertube();
      if (!innertube || typeof innertube.getInfo !== 'function') {
        throw new Error('Client YouTube tidak valid');
      }
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal menginisialisasi klien YouTube');
      return;
    }
    if (!this._isCurrent(generation)) return;

    let videoId = this._target;
    if (this._target.startsWith('@')) {
      try {
        videoId = await this._resolveHandleToVideoId(innertube, this._target);
      } catch (error) {
        this._handleFailure(generation, error, 'Gagal meresolusi channel YouTube');
        return;
      }
      if (!this._isCurrent(generation)) return;
    }

    let info;
    try {
      info = await innertube.getInfo(videoId);
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal mengambil informasi live YouTube');
      return;
    }
    if (!this._isCurrent(generation)) return;

    if (info?.basic_info && info.basic_info.is_live === false) {
      const notLiveMessage = this._target.startsWith('@')
        ? `Channel YouTube ${this._target} tidak sedang live`
        : 'Video YouTube tidak sedang live';
      this._handleFailure(generation, new Error(notLiveMessage), notLiveMessage);
      return;
    }

    let chat;
    try {
      chat = info?.getLiveChat?.();
      if (!chat || typeof chat.on !== 'function' || typeof chat.start !== 'function') {
        throw new Error('Live chat YouTube tidak tersedia untuk video ini');
      }
    } catch (error) {
      this._handleFailure(generation, error, 'Live chat YouTube tidak tersedia untuk video ini');
      return;
    }

    if (!this._isCurrent(generation)) {
      closeClientQuietly(chat, 'stop');
      return;
    }

    this._client = chat;
    this._innertube = innertube;

    const bindings = [];
    const bind = (event, handler) => {
      chat.on(event, handler);
      bindings.push([event, handler]);
    };

    bind('start', () => {
      if (!this._isCurrent(generation) || this._client !== chat) return;
      this._backoff.reset();
      this._markConnected();
    });

    bind('chat-update', (action) => {
      if (!this._isCurrent(generation) || this._client !== chat) return;
      this._handleChatAction(action);
    });

    bind('error', (error) => {
      if (!this._isCurrent(generation) || this._client !== chat) return;
      this._handleFailure(generation, error, 'Terjadi kesalahan live chat YouTube');
    });

    bind('end', () => {
      if (!this._isCurrent(generation) || this._client !== chat) return;
      this._handleFailure(
        generation,
        new Error('Live chat YouTube berakhir'),
        'Live chat YouTube berakhir',
      );
    });

    this._bindings = bindings;

    try {
      chat.start();
    } catch (error) {
      this._handleFailure(generation, error, 'Gagal memulai live chat YouTube');
    }
  }

  /**
   * Meresolusi target `@handle` ke Video ID live stream yang sedang aktif.
   * `youtubei.js` mengarahkan `youtube.com/@handle/live` ke payload `videoId` bila
   * channel sedang live; bila tidak, payload berisi `browseId` (tab live channel)
   * sehingga dipakai fallback `getChannel(browseId).getLiveStreams()`.
   */
  async _resolveHandleToVideoId(innertube, target) {
    const label = target.startsWith('@') ? target : `@${target}`;
    if (typeof innertube.resolveURL !== 'function') {
      throw new Error(`Gagal meresolusi channel YouTube ${label}: klien tidak mendukung resolveURL`);
    }

    let endpoint;
    try {
      endpoint = await innertube.resolveURL(`https://www.youtube.com/${label}/live`);
    } catch (error) {
      const detail = getErrorMessage(error, '');
      if (/status code 404|not found|tidak ditemukan/i.test(detail)) {
        throw new Error(`Channel YouTube ${label} tidak ditemukan`);
      }
      throw error;
    }

    const directVideoId = extractVideoId(endpoint);
    if (directVideoId) return directVideoId;

    const browseId = endpoint?.payload?.browseId;
    if (
      typeof browseId === 'string' &&
      browseId !== '' &&
      typeof innertube.getChannel === 'function'
    ) {
      const channel = await innertube.getChannel(browseId);
      if (channel && typeof channel.getLiveStreams === 'function') {
        const live = await channel.getLiveStreams();
        const videos = Array.isArray(live?.videos) ? live.videos : [];
        for (const video of videos) {
          const candidate = video?.content_id ?? video?.video_id ?? video?.id;
          if (typeof candidate === 'string' && VIDEO_ID_RE.test(candidate)) {
            return candidate;
          }
        }
      }
    }

    throw new Error(`Channel YouTube ${label} tidak sedang live`);
  }

  _handleFailure(generation, error, fallback = 'Gagal terhubung ke YouTube') {
    if (!this._isCurrent(generation)) return;
    const message = getErrorMessage(error, fallback);
    this._detachClient();
    this._markError(message);
    this._backoff.schedule();
  }

  _handleChatAction(action) {
    if (!action || typeof action !== 'object') return;
    if (action.type !== 'AddChatItemAction' || !action.item) return;
    const item = action.item;
    if (!CHAT_ITEM_TYPES.has(item.type)) return;

    const messageText = extractText(item.message);
    const author = typeof item.author?.name === 'string' ? item.author.name.trim() : '';
    if (messageText.trim() === '' || author === '') return;

    try {
      this._emitMessage({
        id: typeof item.id === 'string' && item.id !== '' ? `youtube_${item.id}` : undefined,
        username: author,
        displayName: author,
        message: messageText,
        timestamp: this.now(),
      });
    } catch (error) {
      this.logger?.warn?.(
        `[aggregator:youtube] abaikan pesan tidak valid: ${getErrorMessage(error, 'invalid')}`,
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

export function createYouTubeAggregator(options = {}) {
  return new YouTubeAggregator(options);
}

export default YouTubeAggregator;
