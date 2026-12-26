/** Helper format tampilan (mata uang, waktu, timer, label domain) untuk UI. */

import { DEFAULT_CURRENCY } from './constants';

const MONTHS_ID = Object.freeze([
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
]);

export const REJECTION_REASON_LABELS = Object.freeze({
  INVALID_FORMAT: 'Format bid tidak valid',
  AUCTION_NOT_LIVE: 'Lelang tidak sedang LIVE',
  BLACKLISTED: 'Username ada di blacklist',
  BIN_NOT_AVAILABLE: 'BIN tidak tersedia',
  BID_TOO_LOW: 'Nominal di bawah minimum',
  ANTI_TYPO_CAP: 'Nominal melebihi batas anti-typo',
});

export const STATUS_LABELS = Object.freeze({
  IDLE: 'Siap',
  LIVE: 'Live',
  PAUSED: 'Jeda',
  SOLD: 'Terjual',
  CANCELLED: 'Dibatalkan',
});

export const END_REASON_LABELS = Object.freeze({
  TIMER: 'Timer habis',
  BIN: 'Beli langsung (BIN)',
  HOST_STOP: 'Dihentikan host',
  FALLBACK: 'Fallback penawar berikutnya',
  NO_BIDS: 'Tanpa bid',
  FALLBACK_EXHAUSTED: 'Bid habis setelah fallback',
  SERVER_RESTART: 'Server dimulai ulang',
});

export const PLATFORM_LABELS = Object.freeze({
  youtube: 'YouTube',
  tiktok: 'TikTok',
  twitch: 'Twitch',
  manual: 'Manual',
});

export const CONNECTOR_STATUS_LABELS = Object.freeze({
  CONNECTED: 'Connected',
  CONNECTING: 'Connecting',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Error',
});

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * Memformat angka bulat dengan pemisah ribuan `.` atau `,`.
 * Nilai null/tidak valid dikembalikan ke `fallback` (default `"—"`).
 */
export function formatNumberWithSeparator(
  value,
  separator = '.',
  { fallback = '—' } = {},
) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return fallback;
  const rounded = Math.round(numeric);
  const sign = rounded < 0 ? '-' : '';
  const sep = separator === ',' ? ',' : '.';
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${sign}${digits}`;
}

/**
 * Format nominal dengan konfigurasi mata uang (teks, emoji, atau fallback `¤` untuk gambar).
 */
export function formatAmountWithCurrency(
  value,
  currency = DEFAULT_CURRENCY,
  { fallback = '—' } = {},
) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return fallback;
  const resolved =
    currency && typeof currency === 'object' ? currency : DEFAULT_CURRENCY;
  const type = resolved.type ?? DEFAULT_CURRENCY.type;
  const position = resolved.position === 'suffix' ? 'suffix' : 'prefix';
  const separator =
    resolved.thousandSeparator ?? DEFAULT_CURRENCY.thousandSeparator;
  const rounded = Math.round(numeric);
  const sign = rounded < 0 ? '-' : '';
  const formattedAbs = formatNumberWithSeparator(Math.abs(rounded), separator);
  const rawSymbol =
    typeof resolved.value === 'string' && resolved.value.trim() !== ''
      ? resolved.value.trim()
      : DEFAULT_CURRENCY.value;
  const symbol = type === 'image' ? '¤' : rawSymbol;

  if (position === 'suffix') {
    return `${sign}${formattedAbs} ${symbol}`;
  }
  return `${sign}${symbol} ${formattedAbs}`;
}

/**
 * Format nominal rupiah tanpa desimal: `150000` → `"Rp 150.000"`.
 * Nilai null/tidak valid dikembalikan ke `fallback` (default `"—"`).
 */
export function formatRupiah(value, options) {
  return formatAmountWithCurrency(value, DEFAULT_CURRENCY, options);
}

/**
 * Format sisa waktu: `MM:SS`, atau `HH:MM:SS` bila ≥ 1 jam.
 * Nilai ≤ 0 / tidak valid → `"00:00"`.
 */
export function formatTimer(value) {
  const numeric = toFiniteNumber(value);
  if (numeric === null || numeric <= 0) return '00:00';
  const totalSeconds = Math.floor(numeric);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/** Format jam lokal `HH:mm:ss` untuk timestamp feed. */
export function formatClockTime(ms) {
  const numeric = toFiniteNumber(ms);
  if (numeric === null) return '—';
  const date = new Date(numeric);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Format tanggal & jam lokal: `"23 Des 2026, 21.05"`. */
export function formatDateTime(ms) {
  const numeric = toFiniteNumber(ms);
  if (numeric === null) return '—';
  const date = new Date(numeric);
  if (Number.isNaN(date.getTime())) return '—';
  const day = pad2(date.getDate());
  const month = MONTHS_ID[date.getMonth()];
  const year = date.getFullYear();
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  return `${day} ${month} ${year}, ${hours}.${minutes}`;
}

export function getRejectionReasonLabel(reason) {
  return REJECTION_REASON_LABELS[reason] ?? (reason ? String(reason) : 'Ditolak');
}

export function getAuctionStatusLabel(status) {
  return STATUS_LABELS[status] ?? String(status ?? '—');
}

export function getEndReasonLabel(reason) {
  if (reason === null || reason === undefined || reason === '') return '—';
  return END_REASON_LABELS[reason] ?? String(reason);
}

export function getPlatformLabel(platform) {
  return PLATFORM_LABELS[platform] ?? String(platform ?? '—');
}

export function getConnectorStatusLabel(status) {
  return CONNECTOR_STATUS_LABELS[status] ?? 'Disconnected';
}
