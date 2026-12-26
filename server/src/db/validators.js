export const AUCTION_STATUSES = Object.freeze(['IDLE', 'LIVE', 'PAUSED', 'SOLD', 'CANCELLED']);
export const PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch', 'manual']);
export const LANGUAGES = Object.freeze(['id', 'en']);
export const CURRENCY_TYPES = Object.freeze(['text', 'emoji', 'image']);
export const CURRENCY_POSITIONS = Object.freeze(['prefix', 'suffix']);
export const THOUSAND_SEPARATORS = Object.freeze(['.', ',']);
export const ITEM_DISPLAY_MODES = Object.freeze(['text', 'image_text', 'image_only']);
export const OVERLAY_POSITIONS = Object.freeze(['bottom', 'top', 'bottom-left', 'bottom-right']);

export const DEFAULT_CURRENCY = Object.freeze({
  type: 'text',
  value: 'Rp',
  position: 'prefix',
  thousandSeparator: '.',
});

export const DEFAULT_OVERLAY = Object.freeze({
  position: 'bottom',
  compact: false,
});

export const DEFAULT_SETTINGS = Object.freeze({
  language: 'id',
  currency: DEFAULT_CURRENCY,
  overlay: DEFAULT_OVERLAY,
});

const PLATFORM_SET = new Set(PLATFORMS);
const LANGUAGE_SET = new Set(LANGUAGES);
const CURRENCY_TYPE_SET = new Set(CURRENCY_TYPES);
const CURRENCY_POSITION_SET = new Set(CURRENCY_POSITIONS);
const THOUSAND_SEPARATOR_SET = new Set(THOUSAND_SEPARATORS);
const ITEM_DISPLAY_MODE_SET = new Set(ITEM_DISPLAY_MODES);
const OVERLAY_POSITION_SET = new Set(OVERLAY_POSITIONS);
export const TERMINAL_STATUSES = new Set(['SOLD', 'CANCELLED']);
export const MUTABLE_STATUSES = new Set(['LIVE', 'PAUSED']);

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_MEDIA_URL_LENGTH = 1000;
const MAX_CURRENCY_TEXT_LENGTH = 12;
const MAX_CURRENCY_EMOJI_LENGTH = 16;
const UPLOADS_PREFIX = '/uploads/';

export class RepositoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RepositoryError';
    this.code = code;
  }
}

export function fail(code, message) {
  throw new RepositoryError(code, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertInteger(name, value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail('INVALID_INPUT', `${name} harus integer ${min}..${max}`);
  }
  return value;
}

export function assertBoolean(name, value) {
  if (typeof value !== 'boolean') {
    fail('INVALID_INPUT', `${name} harus boolean`);
  }
  return value;
}

export function normalizePlatform(platform) {
  const value = String(platform ?? '').trim().toLowerCase();
  if (!PLATFORM_SET.has(value)) {
    fail('INVALID_PLATFORM', `Platform tidak dikenal: "${platform}"`);
  }
  return value;
}

/** Username disimpan lowercase tanpa '@' dan spasi berlebih. */
export function normalizeUsername(username) {
  return String(username ?? '').trim().replace(/^@+/, '').toLowerCase();
}

export function normalizeReason(reason) {
  if (reason === null || reason === undefined) return null;
  const value = String(reason).trim();
  return value === '' ? null : value;
}

/**
 * Menerima URL media aman: http://, https://, atau path relatif /uploads/...
 * Menolak skema berbahaya (javascript:, data:, file:, dll.), traversal, dan panjang > 1000.
 */
export function isValidMediaUrl(url) {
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
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function validateCurrencyValue(type, rawValue, fieldName = 'currency.value') {
  if (typeof rawValue !== 'string') {
    fail('INVALID_INPUT', `${fieldName} harus string`);
  }
  const value = rawValue.trim();
  if (!value) {
    fail('INVALID_INPUT', `${fieldName} wajib diisi`);
  }

  if (type === 'text') {
    if (value.length > MAX_CURRENCY_TEXT_LENGTH) {
      fail('INVALID_INPUT', `${fieldName} maksimal ${MAX_CURRENCY_TEXT_LENGTH} karakter untuk tipe text`);
    }
    return value;
  }

  if (type === 'emoji') {
    if (value.length > MAX_CURRENCY_EMOJI_LENGTH) {
      fail('INVALID_INPUT', `${fieldName} maksimal ${MAX_CURRENCY_EMOJI_LENGTH} karakter untuk tipe emoji`);
    }
    return value;
  }

  if (type === 'image') {
    if (!isValidMediaUrl(value)) {
      fail('INVALID_INPUT', `${fieldName} harus URL http(s) atau /uploads/... yang valid (maks ${MAX_MEDIA_URL_LENGTH} karakter)`);
    }
    return value;
  }

  fail('INVALID_INPUT', `currency.type tidak valid: "${type}"`);
}

export function validateCurrency(input) {
  if (input === undefined || input === null) {
    return { ...DEFAULT_CURRENCY };
  }
  if (!isPlainObject(input)) {
    fail('INVALID_INPUT', 'currency harus objek');
  }

  const type = input.type ?? DEFAULT_CURRENCY.type;
  if (!CURRENCY_TYPE_SET.has(type)) {
    fail('INVALID_INPUT', `currency.type tidak valid: "${type}"`);
  }

  const rawValue = input.value === undefined ? DEFAULT_CURRENCY.value : input.value;
  const value = validateCurrencyValue(type, rawValue, 'currency.value');

  const position = input.position === undefined ? DEFAULT_CURRENCY.position : input.position;
  if (!CURRENCY_POSITION_SET.has(position)) {
    fail('INVALID_INPUT', `currency.position tidak valid: "${position}"`);
  }

  const thousandSeparator =
    input.thousandSeparator === undefined ? DEFAULT_CURRENCY.thousandSeparator : input.thousandSeparator;
  if (!THOUSAND_SEPARATOR_SET.has(thousandSeparator)) {
    fail('INVALID_INPUT', `currency.thousandSeparator tidak valid: "${thousandSeparator}"`);
  }

  return { type, value, position, thousandSeparator };
}

export function validateRequiredCurrency(input) {
  if (!isPlainObject(input)) {
    fail('INVALID_INPUT', 'currency harus objek');
  }
  return validateCurrency(input);
}

export function validateItemMedia({ itemDisplayMode = 'text', itemImageUrl = null } = {}) {
  if (!ITEM_DISPLAY_MODE_SET.has(itemDisplayMode)) {
    fail('INVALID_INPUT', `itemDisplayMode tidak valid: "${itemDisplayMode}"`);
  }

  let normalizedUrl = null;
  if (itemImageUrl !== undefined && itemImageUrl !== null) {
    if (typeof itemImageUrl !== 'string') {
      fail('INVALID_INPUT', 'itemImageUrl harus string atau null');
    }
    const trimmed = itemImageUrl.trim();
    normalizedUrl = trimmed === '' ? null : trimmed;
  }

  if (itemDisplayMode === 'image_text' || itemDisplayMode === 'image_only') {
    if (!normalizedUrl || !isValidMediaUrl(normalizedUrl)) {
      fail(
        'INVALID_INPUT',
        `itemImageUrl wajib berupa URL http(s) atau /uploads/... yang valid untuk mode ${itemDisplayMode}`,
      );
    }
  } else if (normalizedUrl !== null && !isValidMediaUrl(normalizedUrl)) {
    fail(
      'INVALID_INPUT',
      `itemImageUrl harus berupa URL http(s) atau /uploads/... yang valid (maks ${MAX_MEDIA_URL_LENGTH} karakter)`,
    );
  }

  return { itemDisplayMode, itemImageUrl: normalizedUrl };
}

export function validateSettingsPatch(patch) {
  if (!isPlainObject(patch)) {
    fail('INVALID_INPUT', 'settings patch harus objek');
  }

  const sanitized = {};

  if (patch.language !== undefined) {
    if (!LANGUAGE_SET.has(patch.language)) {
      fail('INVALID_INPUT', `language tidak valid: "${patch.language}"`);
    }
    sanitized.language = patch.language;
  }

  if (patch.currency !== undefined) {
    if (!isPlainObject(patch.currency)) {
      fail('INVALID_INPUT', 'currency harus objek');
    }
    const currencyPatch = {};

    if (patch.currency.type !== undefined) {
      if (!CURRENCY_TYPE_SET.has(patch.currency.type)) {
        fail('INVALID_INPUT', `currency.type tidak valid: "${patch.currency.type}"`);
      }
      currencyPatch.type = patch.currency.type;
    }

    if (patch.currency.value !== undefined) {
      if (currencyPatch.type !== undefined) {
        currencyPatch.value = validateCurrencyValue(currencyPatch.type, patch.currency.value, 'currency.value');
      } else {
        if (typeof patch.currency.value !== 'string') {
          fail('INVALID_INPUT', 'currency.value harus string');
        }
        const trimmed = patch.currency.value.trim();
        if (!trimmed || trimmed.length > MAX_MEDIA_URL_LENGTH) {
          fail('INVALID_INPUT', `currency.value wajib diisi (maks ${MAX_MEDIA_URL_LENGTH} karakter)`);
        }
        currencyPatch.value = trimmed;
      }
    }

    if (patch.currency.position !== undefined) {
      if (!CURRENCY_POSITION_SET.has(patch.currency.position)) {
        fail('INVALID_INPUT', `currency.position tidak valid: "${patch.currency.position}"`);
      }
      currencyPatch.position = patch.currency.position;
    }

    if (patch.currency.thousandSeparator !== undefined) {
      if (!THOUSAND_SEPARATOR_SET.has(patch.currency.thousandSeparator)) {
        fail('INVALID_INPUT', `currency.thousandSeparator tidak valid: "${patch.currency.thousandSeparator}"`);
      }
      currencyPatch.thousandSeparator = patch.currency.thousandSeparator;
    }

    if (Object.keys(currencyPatch).length > 0) {
      sanitized.currency = currencyPatch;
    }
  }

  if (patch.overlay !== undefined) {
    if (!isPlainObject(patch.overlay)) {
      fail('INVALID_INPUT', 'overlay harus objek');
    }
    const overlayPatch = {};

    if (patch.overlay.position !== undefined) {
      if (!OVERLAY_POSITION_SET.has(patch.overlay.position)) {
        fail('INVALID_INPUT', `overlay.position tidak valid: "${patch.overlay.position}"`);
      }
      overlayPatch.position = patch.overlay.position;
    }

    if (patch.overlay.compact !== undefined) {
      overlayPatch.compact = assertBoolean('overlay.compact', patch.overlay.compact);
    }

    if (Object.keys(overlayPatch).length > 0) {
      sanitized.overlay = overlayPatch;
    }
  }

  return sanitized;
}

export function mergeSettings(current, patch, updatedAt = Date.now()) {
  const sanitized = validateSettingsPatch(patch);
  assertInteger('updatedAt', updatedAt, { min: 0 });

  const mergedCurrency = validateCurrency({
    ...current.currency,
    ...sanitized.currency,
  });

  return {
    language: sanitized.language ?? current.language,
    currency: mergedCurrency,
    overlay: {
      ...current.overlay,
      ...sanitized.overlay,
    },
    updatedAt,
  };
}

/**
 * Mengonversi nilai integer/BIGINT/COUNT(*) dari PostgreSQL (string/number/bigint)
 * menjadi JS Number aman. Melempar INVALID_INPUT jika non-finite atau melewati MAX_SAFE_INTEGER.
 */
export function toSafeNumber(value, fieldName = 'value') {
  if (typeof value === 'bigint') {
    if (value < MIN_SAFE_BIGINT || value > MAX_SAFE_BIGINT) {
      fail('INVALID_INPUT', `${fieldName} melewati batas integer aman JS`);
    }
    return Number(value);
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      fail('INVALID_INPUT', `${fieldName} bukan integer aman JS`);
    }
    return value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      fail('INVALID_INPUT', `${fieldName} harus string angka integer valid`);
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed)) {
      fail('INVALID_INPUT', `${fieldName} melewati batas integer aman JS`);
    }
    return parsed;
  }

  fail('INVALID_INPUT', `${fieldName} harus berupa angka integer valid`);
}

function toNullableSafeNumber(value, fieldName) {
  if (value === null || value === undefined) return null;
  return toSafeNumber(value, fieldName);
}

export function validateCreateAuctionInput(settings = {}) {
  const {
    itemName,
    itemDisplayMode = 'text',
    itemImageUrl = null,
    currency,
    openBid,
    bidIncrement,
    durationSeconds,
    binPrice = null,
    allowPlainNumber = true,
    plainNumberMultiplier = 1000,
    antiTypoCapMultiplier = 10,
    antiSnipeThresholdSec = 10,
    antiSnipeExtendSec = 15,
    startedAt = Date.now(),
  } = settings;

  const name = typeof itemName === 'string' ? itemName.trim() : '';
  if (!name) fail('INVALID_INPUT', 'itemName wajib diisi');
  if (name.length > 120) fail('INVALID_INPUT', 'itemName maksimal 120 karakter');

  const media = validateItemMedia({ itemDisplayMode, itemImageUrl });
  const normalizedCurrency = validateCurrency(currency);

  assertInteger('openBid', openBid, { min: 1 });
  assertInteger('bidIncrement', bidIncrement, { min: 1 });
  assertInteger('durationSeconds', durationSeconds, { min: 1, max: 86400 });

  const normalizedBinPrice = binPrice === undefined ? null : binPrice;
  if (normalizedBinPrice !== null) {
    assertInteger('binPrice', normalizedBinPrice, { min: openBid + 1 });
  }

  assertBoolean('allowPlainNumber', allowPlainNumber);
  if (plainNumberMultiplier !== 1 && plainNumberMultiplier !== 1000) {
    fail('INVALID_INPUT', 'plainNumberMultiplier harus 1 atau 1000');
  }
  assertInteger('antiTypoCapMultiplier', antiTypoCapMultiplier, { min: 0 });
  assertInteger('antiSnipeThresholdSec', antiSnipeThresholdSec, { min: 0 });
  assertInteger('antiSnipeExtendSec', antiSnipeExtendSec, { min: 0 });
  assertInteger('startedAt', startedAt, { min: 0 });

  return {
    itemName: name,
    itemDisplayMode: media.itemDisplayMode,
    itemImageUrl: media.itemImageUrl,
    currency: normalizedCurrency,
    openBid,
    bidIncrement,
    binPrice: normalizedBinPrice,
    durationSeconds,
    allowPlainNumber,
    plainNumberMultiplier,
    antiTypoCapMultiplier,
    antiSnipeThresholdSec,
    antiSnipeExtendSec,
    startedAt,
  };
}

export function validateFinalizeAuctionInput(auctionId, outcome = {}) {
  assertInteger('auctionId', auctionId, { min: 1 });
  const {
    status,
    finalPrice = null,
    winnerUsername = null,
    winnerDisplayName = null,
    winnerPlatform = null,
    endReason = null,
    endedAt = Date.now(),
  } = outcome;

  if (!TERMINAL_STATUSES.has(status)) {
    fail('INVALID_STATUS', `Status final harus SOLD atau CANCELLED, bukan "${status}"`);
  }
  assertInteger('endedAt', endedAt, { min: 0 });

  if (status === 'SOLD') {
    assertInteger('finalPrice', finalPrice, { min: 1 });
    const username = normalizeUsername(winnerUsername);
    const displayName = String(winnerDisplayName ?? '').trim() || username;
    if (!username) fail('INVALID_INPUT', 'winnerUsername wajib diisi untuk status SOLD');
    return {
      id: auctionId,
      status,
      finalPrice,
      winnerUsername: username,
      winnerDisplayName: displayName,
      winnerPlatform: normalizePlatform(winnerPlatform),
      endReason: normalizeReason(endReason),
      endedAt,
    };
  }

  return {
    id: auctionId,
    status,
    finalPrice: null,
    winnerUsername: null,
    winnerDisplayName: null,
    winnerPlatform: null,
    endReason: normalizeReason(endReason),
    endedAt,
  };
}

export function validateHistoryInput({ limit = 50, offset = 0 } = {}) {
  assertInteger('offset', offset, { min: 0 });
  if (limit !== null) {
    assertInteger('limit', limit, { min: 1, max: 200 });
  }
  return { limit, offset };
}

export function validateBidInput(bid = {}) {
  const {
    auctionId,
    platform,
    username,
    displayName,
    amount,
    rawMessage,
    serverTimestamp = Date.now(),
  } = bid;

  assertInteger('auctionId', auctionId, { min: 1 });
  const normalizedPlatform = normalizePlatform(platform);
  const normalizedUsername = normalizeUsername(username);
  if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
  const name = String(displayName ?? '').trim() || normalizedUsername;
  assertInteger('amount', amount, { min: 1 });
  if (typeof rawMessage !== 'string') fail('INVALID_INPUT', 'rawMessage harus string');
  assertInteger('serverTimestamp', serverTimestamp, { min: 0 });

  return {
    auctionId,
    platform: normalizedPlatform,
    username: normalizedUsername,
    displayName: name,
    amount,
    rawMessage,
    serverTimestamp,
  };
}

export function validateBlacklistEntryInput({ platform, username, reason = null, createdAt = Date.now() } = {}) {
  const normalizedPlatform = normalizePlatform(platform);
  const normalizedUsername = normalizeUsername(username);
  if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
  assertInteger('createdAt', createdAt, { min: 0 });

  return {
    platform: normalizedPlatform,
    username: normalizedUsername,
    reason: normalizeReason(reason),
    createdAt,
  };
}

export function mapAuction(row) {
  if (!row) return null;
  return {
    id: toSafeNumber(row.id, 'id'),
    itemName: row.item_name,
    itemDisplayMode: row.item_display_mode ?? 'text',
    itemImageUrl: row.item_image_url ?? null,
    currency: {
      type: row.currency_type ?? DEFAULT_CURRENCY.type,
      value: row.currency_value ?? DEFAULT_CURRENCY.value,
      position: row.currency_position ?? DEFAULT_CURRENCY.position,
      thousandSeparator: row.thousand_separator ?? DEFAULT_CURRENCY.thousandSeparator,
    },
    openBid: toSafeNumber(row.open_bid, 'openBid'),
    bidIncrement: toSafeNumber(row.bid_increment, 'bidIncrement'),
    binPrice: toNullableSafeNumber(row.bin_price, 'binPrice'),
    durationSeconds: toSafeNumber(row.duration_seconds, 'durationSeconds'),
    allowPlainNumber: Boolean(row.allow_plain_number),
    plainNumberMultiplier: toSafeNumber(row.plain_number_multiplier, 'plainNumberMultiplier'),
    antiTypoCapMultiplier: toSafeNumber(row.anti_typo_cap_multiplier, 'antiTypoCapMultiplier'),
    antiSnipeThresholdSec: toSafeNumber(row.anti_snipe_threshold_sec, 'antiSnipeThresholdSec'),
    antiSnipeExtendSec: toSafeNumber(row.anti_snipe_extend_sec, 'antiSnipeExtendSec'),
    status: row.status,
    finalPrice: toNullableSafeNumber(row.final_price, 'finalPrice'),
    winnerUsername: row.winner_username ?? null,
    winnerDisplayName: row.winner_display_name ?? null,
    winnerPlatform: row.winner_platform ?? null,
    endReason: row.end_reason ?? null,
    startedAt: toNullableSafeNumber(row.started_at, 'startedAt'),
    endedAt: toNullableSafeNumber(row.ended_at, 'endedAt'),
    bidCount:
      row.bid_count === null || row.bid_count === undefined ? 0 : toSafeNumber(row.bid_count, 'bidCount'),
  };
}

export function mapBid(row) {
  if (!row) return null;
  return {
    id: toSafeNumber(row.id, 'id'),
    auctionId: toSafeNumber(row.auction_id, 'auctionId'),
    platform: row.platform,
    username: row.username,
    displayName: row.display_name,
    amount: toSafeNumber(row.amount, 'amount'),
    rawMessage: row.raw_message,
    isValid: Boolean(row.is_valid),
    serverTimestamp: toSafeNumber(row.server_timestamp, 'serverTimestamp'),
  };
}

export function mapBlacklistEntry(row) {
  if (!row) return null;
  return {
    id: toSafeNumber(row.id, 'id'),
    platform: row.platform,
    username: row.username,
    reason: row.reason ?? null,
    createdAt: toSafeNumber(row.created_at, 'createdAt'),
  };
}

export function mapSettings(row) {
  if (!row) return null;
  return {
    language: row.language,
    currency: {
      type: row.currency_type,
      value: row.currency_value,
      position: row.currency_position,
      thousandSeparator: row.thousand_separator,
    },
    overlay: {
      position: row.overlay_position,
      compact: Boolean(row.overlay_compact),
    },
    updatedAt: toSafeNumber(row.updated_at, 'updatedAt'),
  };
}
