import { Router } from 'express';
import { PLATFORMS, RepositoryError, normalizeUsername } from '../db/repository.js';

/**
 * REST API MultiBid Live (ARCHITECTURE §4.A).
 * Hanya untuk health, riwayat/export, dan blacklist. Aksi lelang sepenuhnya via Socket.io.
 */

export const CONNECTOR_HEALTH_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch']);
export const CONNECTOR_STATUS_VALUES = Object.freeze([
  'CONNECTED',
  'CONNECTING',
  'DISCONNECTED',
  'ERROR',
]);

export const CSV_COLUMNS = Object.freeze([
  'ID',
  'Nama Item',
  'Status',
  'Pemenang',
  'Username Pemenang',
  'Platform',
  'Harga Awal',
  'Harga Akhir',
  'Alasan Selesai',
  'Waktu Mulai',
  'Waktu Selesai',
]);

export const API_ERROR_CODES = Object.freeze({
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  NOT_FOUND: 'NOT_FOUND',
  BLACKLIST_DUPLICATE: 'BLACKLIST_DUPLICATE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

const CONNECTOR_STATUS_SET = new Set(CONNECTOR_STATUS_VALUES);
const HISTORY_LIMIT_DEFAULT = 50;
const HISTORY_LIMIT_MAX = 200;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sendError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

// ---------------------------------------------------------------------------
// CSV export (generator native Node.js)
// ---------------------------------------------------------------------------

/** Escaping standar CSV: kutip ganda, koma, dan baris baru dibungkus kutip ganda. */
export function escapeCsvValue(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatIsoTimestamp(ms) {
  if (ms === null || ms === undefined) return '';
  const numeric = Number(ms);
  if (!Number.isFinite(numeric)) return '';
  try {
    return new Date(numeric).toISOString();
  } catch {
    return '';
  }
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Stempel nama file CSV: `<YYYYMMDD>-<HHmmss>` (waktu lokal server). */
export function formatFilenameTimestamp(ms) {
  const date = new Date(ms);
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

export function auctionToCsvRow(auction) {
  return [
    auction.id,
    auction.itemName,
    auction.status,
    auction.winnerDisplayName ?? '',
    auction.winnerUsername ?? '',
    auction.winnerPlatform ?? '',
    auction.openBid,
    auction.finalPrice ?? '',
    auction.endReason ?? '',
    formatIsoTimestamp(auction.startedAt),
    formatIsoTimestamp(auction.endedAt),
  ]
    .map(escapeCsvValue)
    .join(',');
}

/** Satu baris per lelang, urutan sama dengan history (terbaru dulu), header di awal. */
export function buildHistoryCsv(auctions) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const auction of auctions) {
    lines.push(auctionToCsvRow(auction));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Validasi query & payload
// ---------------------------------------------------------------------------

function parseIntegerQuery(raw, { name, fallback, min, max }) {
  if (raw === undefined) return { value: fallback };
  if (typeof raw !== 'string') {
    return { error: `${name} harus berupa satu bilangan bulat` };
  }
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    return { error: `${name} harus bilangan bulat ${min}..${max}` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: `${name} harus bilangan bulat ${min}..${max}` };
  }
  return { value };
}

function parseHistoryQuery(query = {}) {
  const limit = parseIntegerQuery(query.limit, {
    name: 'limit',
    fallback: HISTORY_LIMIT_DEFAULT,
    min: 1,
    max: HISTORY_LIMIT_MAX,
  });
  if (limit.error) return { error: limit.error };

  const offset = parseIntegerQuery(query.offset, {
    name: 'offset',
    fallback: 0,
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  });
  if (offset.error) return { error: offset.error };

  return { limit: limit.value, offset: offset.value };
}

function parseBlacklistPayload(body) {
  if (!isPlainObject(body)) {
    return { error: 'Body harus berupa objek { platform, username, reason? }' };
  }

  const platform = typeof body.platform === 'string' ? body.platform.trim().toLowerCase() : '';
  if (!PLATFORMS.includes(platform)) {
    return { error: `platform harus salah satu dari: ${PLATFORMS.join(', ')}` };
  }

  if (typeof body.username !== 'string') {
    return { error: 'username wajib berupa string' };
  }
  const username = normalizeUsername(body.username);
  if (!username) {
    return { error: 'username wajib diisi' };
  }

  let reason = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string') {
      return { error: 'reason harus berupa string' };
    }
    reason = body.reason.trim() || null;
  }

  return { value: { platform, username, reason } };
}

function buildConnectorsHealth(snapshot) {
  const source = isPlainObject(snapshot) ? snapshot : {};
  const connectors = {};
  for (const platform of CONNECTOR_HEALTH_PLATFORMS) {
    const entry = isPlainObject(source[platform]) ? source[platform] : {};
    const status = CONNECTOR_STATUS_SET.has(entry.status) ? entry.status : 'DISCONNECTED';
    connectors[platform] = {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : false,
      status,
      targetId:
        typeof entry.targetId === 'string' && entry.targetId !== '' ? entry.targetId : null,
      error: entry.error === null || entry.error === undefined ? null : String(entry.error),
    };
  }
  return connectors;
}

/**
 * Router `/api`. Bergantung pada repository, jam yang dapat diinjeksi, snapshot
 * konektor, dan callback broadcast (dipakai untuk `blacklist:update` ke dashboard).
 */
export function createApiRouter({
  repository,
  now = Date.now,
  startedAt = now(),
  getConnectorsSnapshot = () => ({}),
  broadcast = () => {},
} = {}) {
  if (!repository) throw new Error('createApiRouter membutuhkan repository');

  const router = Router();

  // GET /api/health
  router.get('/health', (req, res) => {
    const timestamp = now();
    const uptimeSeconds = Math.max(0, Math.floor((timestamp - startedAt) / 1000));
    res.json({
      status: 'ok',
      timestamp,
      uptimeSeconds,
      connectors: buildConnectorsHealth(getConnectorsSnapshot()),
    });
  });

  // GET /api/auctions/history?limit=50&offset=0
  router.get('/auctions/history', (req, res) => {
    const parsed = parseHistoryQuery(req.query);
    if (parsed.error) {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, parsed.error);
    }
    const auctions = repository.getHistory({ limit: parsed.limit, offset: parsed.offset });
    return res.json(auctions);
  });

  // GET /api/auctions/export
  router.get('/auctions/export', (req, res) => {
    const auctions = repository.getHistory({ limit: null });
    const csv = buildHistoryCsv(auctions);
    const stamp = formatFilenameTimestamp(now());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="multibid-history-${stamp}.csv"`,
    );
    res.status(200).send(csv);
  });

  // GET /api/blacklist
  router.get('/blacklist', (req, res) => {
    res.json({ blacklist: repository.listBlacklist() });
  });

  // POST /api/blacklist
  router.post('/blacklist', (req, res) => {
    const parsed = parseBlacklistPayload(req.body);
    if (parsed.error) {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, parsed.error);
    }

    const entry = repository.addBlacklist({
      ...parsed.value,
      createdAt: now(),
    });
    broadcast('blacklist:update', { blacklist: repository.listBlacklist() });
    return res.status(201).json(entry);
  });

  // DELETE /api/blacklist/:platform/:username
  router.delete('/blacklist/:platform/:username', (req, res) => {
    const platform = typeof req.params.platform === 'string'
      ? req.params.platform.trim().toLowerCase()
      : '';
    if (!PLATFORMS.includes(platform)) {
      return sendError(
        res,
        400,
        API_ERROR_CODES.INVALID_PAYLOAD,
        `platform harus salah satu dari: ${PLATFORMS.join(', ')}`,
      );
    }

    const username = normalizeUsername(req.params.username);
    if (!username) {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, 'username wajib diisi');
    }

    const removed = repository.removeBlacklist(platform, username);
    if (!removed) {
      return sendError(
        res,
        404,
        API_ERROR_CODES.NOT_FOUND,
        `Entri blacklist ${platform}/${username} tidak ditemukan`,
      );
    }

    broadcast('blacklist:update', { blacklist: repository.listBlacklist() });
    return res.json({ ok: true });
  });

  return router;
}

/**
 * Error handler JSON seragam: `{ error: { code, message } }` (ARCHITECTURE §4.A).
 * Dipasang setelah router `/api` dan handler 404.
 */
export function createApiErrorHandler({ logger = console } = {}) {
  return function apiErrorHandler(error, req, res, next) {
    if (res.headersSent) {
      next(error);
      return;
    }

    if (error instanceof RepositoryError) {
      if (error.code === 'BLACKLIST_DUPLICATE') {
        return sendError(res, 409, API_ERROR_CODES.BLACKLIST_DUPLICATE, error.message);
      }
      if (error.code === 'AUCTION_NOT_FOUND') {
        return sendError(res, 404, API_ERROR_CODES.NOT_FOUND, error.message);
      }
      if (error.code === 'INVALID_PLATFORM' || error.code === 'INVALID_INPUT') {
        return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, error.message);
      }
      logger?.error?.('[api] repository error:', error);
      return sendError(res, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Terjadi kesalahan pada database');
    }

    if (error && error.type === 'entity.parse.failed') {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, 'Body JSON tidak valid');
    }
    if (error && error.type === 'entity.too.large') {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, 'Payload terlalu besar');
    }
    if (error instanceof URIError) {
      return sendError(res, 400, API_ERROR_CODES.INVALID_PAYLOAD, 'Parameter URL tidak valid');
    }

    logger?.error?.('[api] kesalahan internal:', error);
    return sendError(res, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Terjadi kesalahan internal pada server');
  };
}

export default createApiRouter;
