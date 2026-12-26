/**
 * Utilitas bersama konektor platform (Twitch, YouTube, TikTok):
 * normalisasi targetId, backoff reconnect, dan pembersihan client/library.
 */

export const DEFAULT_RECONNECT = Object.freeze({
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  factor: 2,
});

export const DEFAULT_TIMERS = Object.freeze({
  setTimeout: (fn, delayMs) => setTimeout(fn, delayMs),
  clearTimeout: (id) => clearTimeout(id),
});

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
// Handle/username YouTube: 3–30 karakter, huruf/angka/titik/underscore/hyphen.
const YOUTUBE_HANDLE_RE = /^[A-Za-z0-9._-]{3,30}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'www.youtu.be',
]);
const TWITCH_CHANNEL_RE = /^[a-z0-9_]{1,25}$/;
const TIKTOK_USERNAME_RE = /^[a-z0-9._]{1,24}$/;

const YOUTUBE_INVALID_MESSAGE =
  'Target YouTube tidak valid: gunakan username 3–30 karakter (huruf, angka, titik, underscore, hyphen; tanpa spasi), @username, Video ID 11 karakter, atau URL live YouTube';

function isPositiveFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Pesan error yang aman ditampilkan di `connector:status.error`. */
export function getErrorMessage(error, fallback = 'Terjadi kesalahan konektor') {
  if (error instanceof Error && typeof error.message === 'string' && error.message.trim() !== '') {
    return error.message.trim();
  }
  if (typeof error === 'string' && error.trim() !== '') return error.trim();
  return fallback;
}

/**
 * Menjadwalkan retry dengan exponential backoff (base × factor^(n-1), dibatasi max).
 * Satu controller hanya menyimpan satu timer; `schedule()` selalu membatalkan timer lama.
 */
export class ReconnectBackoff {
  constructor({
    timers = DEFAULT_TIMERS,
    baseDelayMs = DEFAULT_RECONNECT.baseDelayMs,
    maxDelayMs = DEFAULT_RECONNECT.maxDelayMs,
    factor = DEFAULT_RECONNECT.factor,
    onRetry,
  } = {}) {
    this.timers = timers ?? DEFAULT_TIMERS;
    this.baseDelayMs = isPositiveFinite(baseDelayMs)
      ? baseDelayMs
      : DEFAULT_RECONNECT.baseDelayMs;
    const requestedMax = isPositiveFinite(maxDelayMs) ? maxDelayMs : DEFAULT_RECONNECT.maxDelayMs;
    this.maxDelayMs = Math.max(this.baseDelayMs, requestedMax);
    this.factor = isPositiveFinite(factor) && factor >= 1 ? factor : DEFAULT_RECONNECT.factor;
    this.onRetry = onRetry;
    this._timerId = null;
    this._attempt = 0;
  }

  /** Delay (ms) untuk percobaan retry ke-`attempt` (mulai dari 1). */
  delayFor(attempt) {
    const exponent = Math.max(0, Math.max(1, Math.floor(Number(attempt) || 1)) - 1);
    return Math.min(this.maxDelayMs, Math.round(this.baseDelayMs * this.factor ** exponent));
  }

  /** Jadwalkan retry berikutnya; mengembalikan delay yang dipakai. */
  schedule() {
    this.cancel();
    this._attempt += 1;
    const delay = this.delayFor(this._attempt);
    this._timerId = this.timers.setTimeout(() => {
      this._timerId = null;
      if (typeof this.onRetry === 'function') this.onRetry();
    }, delay);
    return delay;
  }

  cancel() {
    if (this._timerId !== null) {
      try {
        this.timers.clearTimeout(this._timerId);
      } catch {
        // Abaikan error pembersihan timer.
      }
      this._timerId = null;
    }
  }

  /** Batalkan timer dan kembali ke percobaan awal (dipakai setelah connect sukses / disconnect). */
  reset() {
    this.cancel();
    this._attempt = 0;
  }

  get pending() {
    return this._timerId !== null;
  }

  get attempt() {
    return this._attempt;
  }
}

/** Melepas pasangan listener `[event, handler]` dari client EventEmitter. */
export function detachListeners(client, bindings = []) {
  if (!client || !Array.isArray(bindings)) return;
  const off =
    typeof client.off === 'function'
      ? client.off.bind(client)
      : typeof client.removeListener === 'function'
        ? client.removeListener.bind(client)
        : null;
  if (!off) return;
  for (const [event, handler] of bindings) {
    try {
      off(event, handler);
    } catch {
      // Abaikan error saat melepas listener.
    }
  }
}

/**
 * Memanggil method pembersihan library (disconnect/stop/close) tanpa pernah melempar
 * atau meninggalkan unhandled rejection. Mengembalikan Promise yang selalu resolve.
 */
export function closeClientQuietly(client, method) {
  if (!client || typeof client[method] !== 'function') return Promise.resolve();
  try {
    return Promise.resolve(client[method]()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/** Target Twitch: nama channel tanpa `#`, lowercase. */
export function normalizeTwitchTarget(targetId) {
  const raw = typeof targetId === 'string' ? targetId.trim() : '';
  const channel = raw.replace(/^#+/, '').trim().toLowerCase();
  if (!channel) throw new Error('Target Twitch wajib diisi (nama channel tanpa #)');
  if (!TWITCH_CHANNEL_RE.test(channel)) {
    throw new Error(
      'Target Twitch tidak valid: gunakan nama channel 1–25 karakter (huruf, angka, underscore; tanpa #)',
    );
  }
  return channel;
}

/** Target TikTok: username tanpa `@`, lowercase. */
export function normalizeTikTokTarget(targetId) {
  const raw = typeof targetId === 'string' ? targetId.trim() : '';
  const username = raw.replace(/^@+/, '').trim().toLowerCase();
  if (!username) throw new Error('Target TikTok wajib diisi (username tanpa @)');
  if (!TIKTOK_USERNAME_RE.test(username)) {
    throw new Error(
      'Target TikTok tidak valid: gunakan username 1–24 karakter (huruf, angka, titik, underscore; tanpa @)',
    );
  }
  return username;
}

/** Menormalisasi handle YouTube menjadi `@handle` lowercase. */
function normalizeYouTubeHandle(rawHandle) {
  const handle = String(rawHandle ?? '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  if (!handle) {
    throw new Error('Target YouTube tidak valid: username/@handle wajib diisi');
  }
  if (!YOUTUBE_HANDLE_RE.test(handle)) {
    throw new Error(YOUTUBE_INVALID_MESSAGE);
  }
  return `@${handle}`;
}

/**
 * Target YouTube menerima:
 * - Handle/username: `@NamaChannel` atau `NamaChannel` (tanpa @), dinormalisasi
 *   menjadi `@namachannel` (lowercase). URL `youtube.com/@NamaChannel[/live]` juga diterima.
 * - Video ID 11 karakter atau URL `watch?v=...`, `youtu.be/...`, `/live/...`,
 *   `/shorts/...`, `/embed/...` → mengembalikan Video ID.
 *
 * Catatan ambiguitas: token 11 karakter `[A-Za-z0-9_-]` tanpa `@` selalu dianggap
 * Video ID (kompatibilitas Fase 5). Untuk memaksa handle 11 karakter, awali dengan `@`.
 */
export function normalizeYouTubeTarget(targetId) {
  const raw = typeof targetId === 'string' ? targetId.trim() : '';
  if (!raw) {
    throw new Error('Target YouTube wajib diisi (username/@handle, Video ID, atau URL live)');
  }

  // Handle eksplisit dengan @.
  if (raw.startsWith('@')) return normalizeYouTubeHandle(raw);

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const hasSlash = raw.includes('/');

  // Token tanpa skema/garis miring: Video ID 11 karakter atau handle tanpa @.
  if (!hasScheme && !hasSlash) {
    if (YOUTUBE_VIDEO_ID_RE.test(raw)) return raw;
    const lower = raw.toLowerCase().replace(/\.$/, '');
    if (!YOUTUBE_HOSTS.has(lower) && YOUTUBE_HANDLE_RE.test(raw)) {
      return normalizeYouTubeHandle(raw);
    }
    throw new Error(YOUTUBE_INVALID_MESSAGE);
  }

  let url;
  try {
    const candidate = hasScheme ? raw : `https://${raw}`;
    url = new URL(candidate);
  } catch {
    throw new Error(YOUTUBE_INVALID_MESSAGE);
  }

  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let videoId = null;
  let handle = null;

  if (host === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length === 0 && url.searchParams.has('v')) {
      videoId = url.searchParams.get('v');
    } else if (segments[0] === 'watch') {
      videoId = url.searchParams.get('v');
    } else if (['live', 'embed', 'shorts', 'v'].includes(segments[0])) {
      videoId = segments[1] ?? null;
    } else if (typeof segments[0] === 'string' && segments[0].startsWith('@')) {
      handle = segments[0].slice(1);
    }
  }

  if (typeof videoId === 'string' && YOUTUBE_VIDEO_ID_RE.test(videoId)) return videoId;
  if (typeof handle === 'string' && handle !== '') return normalizeYouTubeHandle(handle);
  throw new Error(YOUTUBE_INVALID_MESSAGE);
}
