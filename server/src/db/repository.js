import { getDatabase } from './index.js';

export const AUCTION_STATUSES = Object.freeze(['IDLE', 'LIVE', 'PAUSED', 'SOLD', 'CANCELLED']);
export const PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch', 'manual']);

const PLATFORM_SET = new Set(PLATFORMS);
const TERMINAL_STATUSES = new Set(['SOLD', 'CANCELLED']);
const MUTABLE_STATUSES = new Set(['LIVE', 'PAUSED']);

export class RepositoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RepositoryError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new RepositoryError(code, message);
}

function assertInteger(name, value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail('INVALID_INPUT', `${name} harus integer ${min}..${max}`);
  }
  return value;
}

function assertBoolean(name, value) {
  if (typeof value !== 'boolean') {
    fail('INVALID_INPUT', `${name} harus boolean`);
  }
  return value;
}

function normalizePlatform(platform) {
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

function normalizeReason(reason) {
  if (reason === null || reason === undefined) return null;
  const value = String(reason).trim();
  return value === '' ? null : value;
}

function mapAuction(row) {
  if (!row) return null;
  return {
    id: row.id,
    itemName: row.item_name,
    openBid: row.open_bid,
    bidIncrement: row.bid_increment,
    binPrice: row.bin_price,
    durationSeconds: row.duration_seconds,
    allowPlainNumber: Boolean(row.allow_plain_number),
    plainNumberMultiplier: row.plain_number_multiplier,
    antiTypoCapMultiplier: row.anti_typo_cap_multiplier,
    antiSnipeThresholdSec: row.anti_snipe_threshold_sec,
    antiSnipeExtendSec: row.anti_snipe_extend_sec,
    status: row.status,
    finalPrice: row.final_price,
    winnerUsername: row.winner_username,
    winnerDisplayName: row.winner_display_name,
    winnerPlatform: row.winner_platform,
    endReason: row.end_reason,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    bidCount: row.bid_count ?? 0,
  };
}

function mapBid(row) {
  if (!row) return null;
  return {
    id: row.id,
    auctionId: row.auction_id,
    platform: row.platform,
    username: row.username,
    displayName: row.display_name,
    amount: row.amount,
    rawMessage: row.raw_message,
    isValid: Boolean(row.is_valid),
    serverTimestamp: row.server_timestamp,
  };
}

function mapBlacklistEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform,
    username: row.username,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

const AUCTION_SELECT = `
  SELECT a.*,
         (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id AND b.is_valid = 1) AS bid_count
  FROM auctions a
`;

/**
 * Repository SQLite untuk auctions, bids, dan blacklist.
 * Semua operasi sinkron (better-sqlite3) dan menerima `db` untuk memudahkan test.
 */
export function createRepository(db = getDatabase()) {
  const stmts = {
    insertAuction: db.prepare(`
      INSERT INTO auctions (
        item_name, open_bid, bid_increment, bin_price, duration_seconds,
        allow_plain_number, plain_number_multiplier, anti_typo_cap_multiplier,
        anti_snipe_threshold_sec, anti_snipe_extend_sec,
        status, started_at, ended_at
      ) VALUES (
        @itemName, @openBid, @bidIncrement, @binPrice, @durationSeconds,
        @allowPlainNumber, @plainNumberMultiplier, @antiTypoCapMultiplier,
        @antiSnipeThresholdSec, @antiSnipeExtendSec,
        'LIVE', @startedAt, NULL
      )
    `),
    getAuctionById: db.prepare(`${AUCTION_SELECT} WHERE a.id = ?`),
    updateAuctionStatus: db.prepare('UPDATE auctions SET status = ? WHERE id = ?'),
    finalizeAuction: db.prepare(`
      UPDATE auctions
      SET status = @status,
          final_price = @finalPrice,
          winner_username = @winnerUsername,
          winner_display_name = @winnerDisplayName,
          winner_platform = @winnerPlatform,
          end_reason = @endReason,
          ended_at = @endedAt
      WHERE id = @id
    `),
    historyPage: db.prepare(`${AUCTION_SELECT} ORDER BY a.started_at DESC, a.id DESC LIMIT ? OFFSET ?`),
    historyAll: db.prepare(`${AUCTION_SELECT} ORDER BY a.started_at DESC, a.id DESC`),
    countAuctions: db.prepare('SELECT COUNT(*) AS count FROM auctions'),
    recoverStaleAuctions: db.prepare(`
      UPDATE auctions
      SET status = 'CANCELLED',
          final_price = NULL,
          winner_username = NULL,
          winner_display_name = NULL,
          winner_platform = NULL,
          end_reason = 'SERVER_RESTART',
          ended_at = ?
      WHERE status IN ('LIVE', 'PAUSED')
    `),
    insertBid: db.prepare(`
      INSERT INTO bids (auction_id, platform, username, display_name, amount, raw_message, is_valid, server_timestamp)
      VALUES (@auctionId, @platform, @username, @displayName, @amount, @rawMessage, 1, @serverTimestamp)
    `),
    getBidById: db.prepare('SELECT * FROM bids WHERE id = ?'),
    invalidateBid: db.prepare('UPDATE bids SET is_valid = 0 WHERE id = ? AND is_valid = 1'),
    invalidateBidsByBidder: db.prepare(`
      UPDATE bids SET is_valid = 0
      WHERE auction_id = ? AND platform = ? AND username = ? AND is_valid = 1
    `),
    getValidBids: db.prepare(`
      SELECT * FROM bids
      WHERE auction_id = ? AND is_valid = 1
      ORDER BY amount DESC, id DESC
    `),
    listBlacklist: db.prepare('SELECT * FROM blacklist ORDER BY created_at DESC, id DESC'),
    findBlacklist: db.prepare('SELECT * FROM blacklist WHERE platform = ? AND username = ?'),
    insertBlacklist: db.prepare(`
      INSERT INTO blacklist (platform, username, reason, created_at)
      VALUES (@platform, @username, @reason, @createdAt)
    `),
    upsertBlacklist: db.prepare(`
      INSERT INTO blacklist (platform, username, reason, created_at)
      VALUES (@platform, @username, @reason, @createdAt)
      ON CONFLICT(platform, username) DO UPDATE
      SET reason = COALESCE(excluded.reason, blacklist.reason)
    `),
    deleteBlacklist: db.prepare('DELETE FROM blacklist WHERE platform = ? AND username = ?'),
  };

  function getAuctionById(auctionId) {
    if (!Number.isSafeInteger(auctionId)) return null;
    return mapAuction(stmts.getAuctionById.get(auctionId));
  }

  /**
   * Membuat sesi lelang baru (status awal LIVE) beserta seluruh pengaturan lelang.
   */
  function createAuction(settings = {}) {
    const {
      itemName,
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

    const result = stmts.insertAuction.run({
      itemName: name,
      openBid,
      bidIncrement,
      binPrice: normalizedBinPrice,
      durationSeconds,
      allowPlainNumber: allowPlainNumber ? 1 : 0,
      plainNumberMultiplier,
      antiTypoCapMultiplier,
      antiSnipeThresholdSec,
      antiSnipeExtendSec,
      startedAt,
    });
    return getAuctionById(Number(result.lastInsertRowid));
  }

  /**
   * Update status non-terminal (LIVE <-> PAUSED). Untuk SOLD/CANCELLED gunakan finalizeAuction().
   */
  function updateAuctionStatus(auctionId, status) {
    if (!MUTABLE_STATUSES.has(status)) {
      fail('INVALID_STATUS', `Status "${status}" tidak dapat diset via updateAuctionStatus`);
    }
    assertInteger('auctionId', auctionId, { min: 1 });
    const result = stmts.updateAuctionStatus.run(status, auctionId);
    if (result.changes === 0) fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    return getAuctionById(auctionId);
  }

  /**
   * Finalisasi lelang ke SOLD atau CANCELLED (termasuk update ulang saat fallback pemenang).
   */
  function finalizeAuction(auctionId, outcome = {}) {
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

    let params;
    if (status === 'SOLD') {
      assertInteger('finalPrice', finalPrice, { min: 1 });
      const username = normalizeUsername(winnerUsername);
      const displayName = String(winnerDisplayName ?? '').trim() || username;
      if (!username) fail('INVALID_INPUT', 'winnerUsername wajib diisi untuk status SOLD');
      params = {
        id: auctionId,
        status,
        finalPrice,
        winnerUsername: username,
        winnerDisplayName: displayName,
        winnerPlatform: normalizePlatform(winnerPlatform),
        endReason: normalizeReason(endReason),
        endedAt,
      };
    } else {
      params = {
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

    const result = stmts.finalizeAuction.run(params);
    if (result.changes === 0) fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    return getAuctionById(auctionId);
  }

  /**
   * Riwayat lelang terbaru dulu. limit=null mengembalikan seluruh baris (untuk export CSV).
   */
  function getHistory({ limit = 50, offset = 0 } = {}) {
    assertInteger('offset', offset, { min: 0 });
    if (limit === null) {
      return stmts.historyAll.all().map(mapAuction);
    }
    assertInteger('limit', limit, { min: 1, max: 200 });
    return stmts.historyPage.all(limit, offset).map(mapAuction);
  }

  function countAuctions() {
    return stmts.countAuctions.get().count;
  }

  /**
   * Memulihkan baris yang tertinggal LIVE/PAUSED akibat crash/restart.
   */
  function recoverStaleAuctions(now = Date.now()) {
    assertInteger('now', now, { min: 0 });
    return stmts.recoverStaleAuctions.run(now).changes;
  }

  // ---------------------------------------------------------------------------
  // Bids
  // ---------------------------------------------------------------------------

  function getBidById(bidId) {
    if (!Number.isSafeInteger(bidId)) return null;
    return mapBid(stmts.getBidById.get(bidId));
  }

  /**
   * Menyimpan satu bid valid (is_valid = 1). Bid yang ditolak tidak disimpan.
   */
  function insertBid(bid = {}) {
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
    const name = (String(displayName ?? '').trim()) || normalizedUsername;
    assertInteger('amount', amount, { min: 1 });
    if (typeof rawMessage !== 'string') fail('INVALID_INPUT', 'rawMessage harus string');
    assertInteger('serverTimestamp', serverTimestamp, { min: 0 });
    if (!stmts.getAuctionById.get(auctionId)) {
      fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    }

    const result = stmts.insertBid.run({
      auctionId,
      platform: normalizedPlatform,
      username: normalizedUsername,
      displayName: name,
      amount,
      rawMessage,
      serverTimestamp,
    });
    return getBidById(Number(result.lastInsertRowid));
  }

  /** Membatalkan satu bid (undo). Mengembalikan true bila ada baris berubah. */
  function invalidateBid(bidId) {
    assertInteger('bidId', bidId, { min: 1 });
    return stmts.invalidateBid.run(bidId).changes > 0;
  }

  /** Membatalkan seluruh bid valid milik satu penawar pada lelang tertentu (kick). */
  function invalidateBidsByBidder(auctionId, platform, username) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedUsername = normalizeUsername(username);
    if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
    return stmts.invalidateBidsByBidder.run(auctionId, normalizedPlatform, normalizedUsername).changes;
  }

  /** Bid valid sebuah lelang, urut amount DESC lalu id DESC (kandidat tertinggi di index 0). */
  function getValidBids(auctionId) {
    assertInteger('auctionId', auctionId, { min: 1 });
    return stmts.getValidBids.all(auctionId).map(mapBid);
  }

  // ---------------------------------------------------------------------------
  // Blacklist
  // ---------------------------------------------------------------------------

  function listBlacklist() {
    return stmts.listBlacklist.all().map(mapBlacklistEntry);
  }

  function findBlacklistEntry(platform, username) {
    const row = stmts.findBlacklist.get(normalizePlatform(platform), normalizeUsername(username));
    return mapBlacklistEntry(row);
  }

  function isBlacklisted(platform, username) {
    return Boolean(stmts.findBlacklist.get(normalizePlatform(platform), normalizeUsername(username)));
  }

  /** Tambah entri baru; melempar BLACKLIST_DUPLICATE bila (platform, username) sudah ada. */
  function addBlacklist({ platform, username, reason = null, createdAt = Date.now() } = {}) {
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedUsername = normalizeUsername(username);
    if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
    assertInteger('createdAt', createdAt, { min: 0 });

    if (stmts.findBlacklist.get(normalizedPlatform, normalizedUsername)) {
      fail('BLACKLIST_DUPLICATE', `${normalizedPlatform}/${normalizedUsername} sudah ada di blacklist`);
    }
    stmts.insertBlacklist.run({
      platform: normalizedPlatform,
      username: normalizedUsername,
      reason: normalizeReason(reason),
      createdAt,
    });
    return mapBlacklistEntry(stmts.findBlacklist.get(normalizedPlatform, normalizedUsername));
  }

  /**
   * Tambah atau perbarui entri blacklist (dipakai kickBidder).
   * Jika reason null, alasan lama dipertahankan.
   */
  function upsertBlacklist({ platform, username, reason = null, createdAt = Date.now() } = {}) {
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedUsername = normalizeUsername(username);
    if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
    assertInteger('createdAt', createdAt, { min: 0 });

    stmts.upsertBlacklist.run({
      platform: normalizedPlatform,
      username: normalizedUsername,
      reason: normalizeReason(reason),
      createdAt,
    });
    return mapBlacklistEntry(stmts.findBlacklist.get(normalizedPlatform, normalizedUsername));
  }

  /** Hapus entri blacklist. Mengembalikan true bila ada baris terhapus. */
  function removeBlacklist(platform, username) {
    const result = stmts.deleteBlacklist.run(normalizePlatform(platform), normalizeUsername(username));
    return result.changes > 0;
  }

  return {
    // auctions
    createAuction,
    getAuctionById,
    updateAuctionStatus,
    finalizeAuction,
    getHistory,
    countAuctions,
    recoverStaleAuctions,
    // bids
    insertBid,
    getBidById,
    invalidateBid,
    invalidateBidsByBidder,
    getValidBids,
    // blacklist
    listBlacklist,
    findBlacklistEntry,
    isBlacklisted,
    addBlacklist,
    upsertBlacklist,
    removeBlacklist,
  };
}

export default createRepository;
