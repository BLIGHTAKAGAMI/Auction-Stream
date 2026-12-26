/**
 * Konfigurasi koneksi server, media URL, dan penyimpanan HOST_KEY di browser.
 */

const rawServerUrl =
  typeof import.meta !== 'undefined' &&
  import.meta.env &&
  typeof import.meta.env.VITE_SERVER_URL === 'string'
    ? import.meta.env.VITE_SERVER_URL
    : '';

export const SERVER_URL = rawServerUrl.trim().replace(/\/+$/, '');
export const HOST_KEY_STORAGE_KEY = 'multibid_host_key';

const MAX_MEDIA_URL_LENGTH = 1000;
const UPLOADS_PREFIX = '/uploads/';

/**
 * Validasi URL media aman pada client (selaras dengan validator backend):
 * hanya `http://`, `https://`, atau path relatif `/uploads/<non-empty>`,
 * maksimal 1000 karakter; menolak percent-encoded traversal, backslash,
 * karakter kontrol, serta skema berbahaya (`javascript:`, `data:`, `file:`, dll.).
 */
export function isValidClientMediaUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_MEDIA_URL_LENGTH) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;

  if (trimmed.startsWith(UPLOADS_PREFIX)) {
    if (trimmed.includes('\\')) return false;
    const pathname = trimmed.split(/[?#]/, 1)[0];
    if (pathname.length <= UPLOADS_PREFIX.length) return false;
    if (pathname.split('/').includes('..')) return false;

    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return false;
    }
    if (decoded.length <= UPLOADS_PREFIX.length) return false;
    if (/[\x00-\x1f\x7f]/.test(decoded)) return false;
    if (decoded.includes('\\')) return false;
    if (!decoded.startsWith(UPLOADS_PREFIX)) return false;
    if (decoded.split('/').includes('..')) return false;
    return true;
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function apiUrl(path = '') {
  const raw = typeof path === 'string' ? path.trim() : '';
  if (!raw) return SERVER_URL || '/';
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  return `${SERVER_URL}${normalized}`;
}

export function resolveMediaUrl(url) {
  if (!isValidClientMediaUrl(url)) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith(UPLOADS_PREFIX)) {
    return `${SERVER_URL}${trimmed}`;
  }
  return trimmed;
}

export function getStoredHostKey() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    return window.localStorage.getItem(HOST_KEY_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredHostKey(key) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const normalized = typeof key === 'string' ? key.trim() : '';
    if (normalized) {
      window.localStorage.setItem(HOST_KEY_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(HOST_KEY_STORAGE_KEY);
    }
  } catch {
    // Abaikan error storage (mis. private mode / kuota penuh).
  }
}

export function authHeaders(hostKey) {
  const key = typeof hostKey === 'string' ? hostKey.trim() : '';
  return key ? { 'x-host-key': key } : {};
}
