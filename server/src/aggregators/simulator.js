import { EventEmitter } from 'node:events';
import {
  AggregatorError,
  CHAT_PLATFORMS,
  createNormalizedChatMessage,
  normalizeChatUsername,
} from './base.js';

/**
 * Simulator komentar multi-platform (ARCHITECTURE §6).
 * Menghasilkan Normalized Chat Message palsu untuk youtube/tiktok/twitch,
 * lalu memasukkannya ke pipeline chat yang sama dengan komentar asli
 * (event `message` → `stateManager.processChatMessage`).
 */

export const SIMULATOR_PLATFORMS = CHAT_PLATFORMS;

export const RANDOM_SIMULATOR_MESSAGES = Object.freeze([
  '!bid 50k',
  '!bid 100k',
  'bid 150',
  'ob 100',
  '50rb',
  '75 ribu',
  '120rb',
  '1,5jt',
  '!bid 50000',
  'BIN',
  'mantap bos',
  '!bid abc',
]);

const RANDOM_IDENTITIES = Object.freeze([
  { username: 'budi_santoso', displayName: 'Budi Santoso' },
  { username: 'andi_yt', displayName: 'Andi YT' },
  { username: 'citra_tw', displayName: 'Citra' },
  { username: 'dedi_gamer', displayName: 'Dedi Gamer' },
  { username: 'eka_shops', displayName: 'Eka Shops' },
  { username: 'fajar_88', displayName: 'Fajar 88' },
  { username: 'gita_live', displayName: 'Gita Live' },
  { username: 'hendra_kk', displayName: 'Hendra KK' },
  { username: 'intan_store', displayName: 'Intan Store' },
  { username: 'joko_bid', displayName: 'Joko Bid' },
]);

const PLATFORM_SET = new Set(CHAT_PLATFORMS);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clampRandom(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.min(0.999999, Math.max(0, numeric));
}

function pick(list, random) {
  const index = Math.floor(clampRandom(random()) * list.length);
  return list[Math.min(index, list.length - 1)];
}

function pickPlatform(random) {
  return pick(CHAT_PLATFORMS, random);
}

function pickIdentity(random) {
  return pick(RANDOM_IDENTITIES, random);
}

/**
 * Membuat payload simulator acak: platform, identitas, dan teks komentar
 * (termasuk format bid maupun pesan bukan bid).
 */
export function createRandomSimulatorPayload({ random = Math.random } = {}) {
  const identity = pickIdentity(random);
  return {
    platform: pickPlatform(random),
    username: identity.username,
    displayName: identity.displayName,
    message: pick(RANDOM_SIMULATOR_MESSAGES, random),
  };
}

export class Simulator extends EventEmitter {
  constructor({ now = Date.now, random = Math.random } = {}) {
    super();
    this.now = now;
    this.random = random;
  }

  /**
   * Memvalidasi payload `simulator:send` dan membangun Normalized Chat Message.
   * - `message` wajib (string non-kosong, teks asli dipertahankan).
   * - `platform` kosong → acak dari youtube/tiktok/twitch.
   * - `username` / `displayName` kosong → acak; `username` dinormalisasi lowercase tanpa '@'.
   */
  buildMessage(payload) {
    if (!isPlainObject(payload)) {
      throw new AggregatorError('Payload simulator:send harus berupa objek');
    }
    if (typeof payload.message !== 'string' || payload.message.trim() === '') {
      throw new AggregatorError('message wajib diisi');
    }

    // Identitas acak dipakai untuk field yang kosong.
    const fallbackIdentity =
      payload.username === undefined ||
      payload.username === null ||
      (typeof payload.username === 'string' && payload.username.trim() === '') ||
      payload.displayName === undefined ||
      payload.displayName === null ||
      (typeof payload.displayName === 'string' && payload.displayName.trim() === '')
        ? pickIdentity(this.random)
        : null;

    let platform;
    if (payload.platform === undefined || payload.platform === null) {
      platform = pickPlatform(this.random);
    } else if (typeof payload.platform === 'string') {
      const normalizedPlatform = payload.platform.trim().toLowerCase();
      platform = normalizedPlatform === '' ? pickPlatform(this.random) : normalizedPlatform;
      if (!PLATFORM_SET.has(platform)) {
        throw new AggregatorError(`Platform simulator tidak dikenal: "${payload.platform}"`);
      }
    } else {
      throw new AggregatorError('platform harus berupa string');
    }

    let username;
    if (payload.username === undefined || payload.username === null) {
      username = fallbackIdentity.username;
    } else if (typeof payload.username === 'string') {
      const trimmed = payload.username.trim();
      if (trimmed === '') {
        username = fallbackIdentity.username;
      } else {
        username = normalizeChatUsername(trimmed);
        if (!username) throw new AggregatorError('username tidak valid');
      }
    } else {
      throw new AggregatorError('username harus berupa string');
    }

    let displayName;
    if (payload.displayName === undefined || payload.displayName === null) {
      displayName = fallbackIdentity.displayName;
    } else if (typeof payload.displayName === 'string') {
      const trimmed = payload.displayName.trim();
      displayName = trimmed === '' ? fallbackIdentity.displayName : trimmed;
    } else {
      throw new AggregatorError('displayName harus berupa string');
    }

    return createNormalizedChatMessage({
      platform,
      username,
      displayName,
      message: payload.message,
      timestamp: this.now(),
    });
  }

  /**
   * Mengirim satu pesan simulasi ke pipeline chat (emit `message`).
   * @returns {object} Normalized Chat Message yang dihasilkan
   */
  send(payload) {
    const message = this.buildMessage(payload);
    this.emit('message', message);
    return message;
  }

  /** Mengirim pesan simulasi dengan teks & field acak (opsional di-override). */
  sendRandom(overrides = {}) {
    if (!isPlainObject(overrides)) {
      throw new AggregatorError('Override simulator harus berupa objek');
    }
    const randomPayload = createRandomSimulatorPayload({ random: this.random });
    return this.send({ ...randomPayload, ...overrides });
  }
}

export function createSimulator(options = {}) {
  return new Simulator(options);
}

export default Simulator;
