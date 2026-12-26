import { getDatabase } from './index.js';
import {
  AUCTION_STATUSES,
  MUTABLE_STATUSES,
  PLATFORMS,
  RepositoryError,
  assertInteger,
  fail,
  mapAuction,
  mapBid,
  mapBlacklistEntry,
  mapSettings,
  mergeSettings,
  normalizePlatform,
  normalizeUsername,
  toSafeNumber,
  validateBidInput,
  validateBlacklistEntryInput,
  validateCreateAuctionInput,
  validateFinalizeAuctionInput,
  validateHistoryInput,
  validateRequiredCurrency,
} from './validators.js';

export { AUCTION_STATUSES, PLATFORMS, RepositoryError, normalizeUsername };

const AUCTION_SELECT = `
  SELECT a.*,
         (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id AND b.is_valid = 1) AS bid_count
  FROM auctions a
`;

/**
 * Repository SQLite async-contract untuk auctions, bids, blacklist, dan app_settings.
 * Semua method mengembalikan Promise agar identik dengan adapter PostgreSQL.
 */
export function createRepository(db = getDatabase()) {
  const stmts = {
    insertAuction: db.prepare(`
      INSERT INTO auctions (
        item_name, item_display_mode, item_image_url,
        currency_type, currency_value, currency_position, thousand_separator,
        open_bid, bid_increment, bin_price, duration_seconds,
        allow_plain_number, plain_number_multiplier, anti_typo_cap_multiplier,
        anti_snipe_threshold_sec, anti_snipe_extend_sec,
        status, started_at, ended_at
      ) VALUES (
        @itemName, @itemDisplayMode, @itemImageUrl,
        @currencyType, @currencyValue, @currencyPosition, @thousandSeparator,
        @openBid, @bidIncrement, @binPrice, @durationSeconds,
        @allowPlainNumber, @plainNumberMultiplier, @antiTypoCapMultiplier,
        @antiSnipeThresholdSec, @antiSnipeExtendSec,
        'LIVE', @startedAt, NULL
      )
    `),
    getAuctionById: db.prepare(`${AUCTION_SELECT} WHERE a.id = ?`),
    updateAuctionStatus: db.prepare('UPDATE auctions SET status = ? WHERE id = ?'),
    updateAuctionCurrency: db.prepare(`
      UPDATE auctions
      SET currency_type = @currencyType,
          currency_value = @currencyValue,
          currency_position = @currencyPosition,
          thousand_separator = @thousandSeparator
      WHERE id = @id
    `),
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
    getSettings: db.prepare('SELECT * FROM app_settings WHERE id = 1'),
    ensureDefaultSettings: db.prepare('INSERT OR IGNORE INTO app_settings (id, updated_at) VALUES (1, ?)'),
    updateSettings: db.prepare(`
      UPDATE app_settings
      SET language = @language,
          currency_type = @currencyType,
          currency_value = @currencyValue,
          currency_position = @currencyPosition,
          thousand_separator = @thousandSeparator,
          overlay_position = @overlayPosition,
          overlay_compact = @overlayCompact,
          updated_at = @updatedAt
      WHERE id = 1
    `),
  };

  async function getAuctionById(auctionId) {
    if (!Number.isSafeInteger(auctionId)) return null;
    return mapAuction(stmts.getAuctionById.get(auctionId));
  }

  /**
   * Membuat sesi lelang baru (status awal LIVE) beserta snapshot media dan mata uang.
   */
  async function createAuction(settings = {}) {
    const input = validateCreateAuctionInput(settings);
    const result = stmts.insertAuction.run({
      itemName: input.itemName,
      itemDisplayMode: input.itemDisplayMode,
      itemImageUrl: input.itemImageUrl,
      currencyType: input.currency.type,
      currencyValue: input.currency.value,
      currencyPosition: input.currency.position,
      thousandSeparator: input.currency.thousandSeparator,
      openBid: input.openBid,
      bidIncrement: input.bidIncrement,
      binPrice: input.binPrice,
      durationSeconds: input.durationSeconds,
      allowPlainNumber: input.allowPlainNumber ? 1 : 0,
      plainNumberMultiplier: input.plainNumberMultiplier,
      antiTypoCapMultiplier: input.antiTypoCapMultiplier,
      antiSnipeThresholdSec: input.antiSnipeThresholdSec,
      antiSnipeExtendSec: input.antiSnipeExtendSec,
      startedAt: input.startedAt,
    });
    return getAuctionById(Number(result.lastInsertRowid));
  }

  /**
   * Update status non-terminal (LIVE <-> PAUSED). Untuk SOLD/CANCELLED gunakan finalizeAuction().
   */
  async function updateAuctionStatus(auctionId, status) {
    if (!MUTABLE_STATUSES.has(status)) {
      fail('INVALID_STATUS', `Status "${status}" tidak dapat diset via updateAuctionStatus`);
    }
    assertInteger('auctionId', auctionId, { min: 1 });
    const result = stmts.updateAuctionStatus.run(status, auctionId);
    if (result.changes === 0) fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    return getAuctionById(auctionId);
  }

  /**
   * Update snapshot mata uang hanya pada lelang target agar riwayat lelang lampau tidak berubah.
   */
  async function updateAuctionCurrency(auctionId, currency) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const normalized = validateRequiredCurrency(currency);
    const result = stmts.updateAuctionCurrency.run({
      id: auctionId,
      currencyType: normalized.type,
      currencyValue: normalized.value,
      currencyPosition: normalized.position,
      thousandSeparator: normalized.thousandSeparator,
    });
    if (result.changes === 0) fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    return getAuctionById(auctionId);
  }

  /**
   * Finalisasi lelang ke SOLD atau CANCELLED (termasuk update ulang saat fallback pemenang).
   */
  async function finalizeAuction(auctionId, outcome = {}) {
    const params = validateFinalizeAuctionInput(auctionId, outcome);
    const result = stmts.finalizeAuction.run(params);
    if (result.changes === 0) fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    return getAuctionById(auctionId);
  }

  /**
   * Riwayat lelang terbaru dulu. limit=null mengembalikan seluruh baris (untuk export CSV).
   */
  async function getHistory({ limit = 50, offset = 0 } = {}) {
    const validated = validateHistoryInput({ limit, offset });
    if (validated.limit === null) {
      return stmts.historyAll.all().map(mapAuction);
    }
    return stmts.historyPage.all(validated.limit, validated.offset).map(mapAuction);
  }

  async function countAuctions() {
    return toSafeNumber(stmts.countAuctions.get().count, 'count');
  }

  /**
   * Memulihkan baris yang tertinggal LIVE/PAUSED akibat crash/restart.
   */
  async function recoverStaleAuctions(now = Date.now()) {
    assertInteger('now', now, { min: 0 });
    return stmts.recoverStaleAuctions.run(now).changes;
  }

  // ---------------------------------------------------------------------------
  // Bids
  // ---------------------------------------------------------------------------

  async function getBidById(bidId) {
    if (!Number.isSafeInteger(bidId)) return null;
    return mapBid(stmts.getBidById.get(bidId));
  }

  /**
   * Menyimpan satu bid valid (is_valid = 1). Bid yang ditolak tidak disimpan.
   */
  async function insertBid(bid = {}) {
    const input = validateBidInput(bid);
    if (!stmts.getAuctionById.get(input.auctionId)) {
      fail('AUCTION_NOT_FOUND', `Lelang #${input.auctionId} tidak ditemukan`);
    }
    const result = stmts.insertBid.run(input);
    return getBidById(Number(result.lastInsertRowid));
  }

  /** Membatalkan satu bid (undo). Mengembalikan true bila ada baris berubah. */
  async function invalidateBid(bidId) {
    assertInteger('bidId', bidId, { min: 1 });
    return stmts.invalidateBid.run(bidId).changes > 0;
  }

  /** Membatalkan seluruh bid valid milik satu penawar pada lelang tertentu (kick). */
  async function invalidateBidsByBidder(auctionId, platform, username) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedUsername = normalizeUsername(username);
    if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
    return stmts.invalidateBidsByBidder.run(auctionId, normalizedPlatform, normalizedUsername).changes;
  }

  /** Bid valid sebuah lelang, urut amount DESC lalu id DESC (kandidat tertinggi di index 0). */
  async function getValidBids(auctionId) {
    assertInteger('auctionId', auctionId, { min: 1 });
    return stmts.getValidBids.all(auctionId).map(mapBid);
  }

  // ---------------------------------------------------------------------------
  // Blacklist
  // ---------------------------------------------------------------------------

  async function listBlacklist() {
    return stmts.listBlacklist.all().map(mapBlacklistEntry);
  }

  async function findBlacklistEntry(platform, username) {
    const row = stmts.findBlacklist.get(normalizePlatform(platform), normalizeUsername(username));
    return mapBlacklistEntry(row);
  }

  async function isBlacklisted(platform, username) {
    return Boolean(stmts.findBlacklist.get(normalizePlatform(platform), normalizeUsername(username)));
  }

  /** Tambah entri baru; melempar BLACKLIST_DUPLICATE bila (platform, username) sudah ada. */
  async function addBlacklist(entry = {}) {
    const input = validateBlacklistEntryInput(entry);
    if (stmts.findBlacklist.get(input.platform, input.username)) {
      fail('BLACKLIST_DUPLICATE', `${input.platform}/${input.username} sudah ada di blacklist`);
    }
    stmts.insertBlacklist.run(input);
    return mapBlacklistEntry(stmts.findBlacklist.get(input.platform, input.username));
  }

  /**
   * Tambah atau perbarui entri blacklist (dipakai kickBidder).
   * Jika reason null, alasan lama dipertahankan.
   */
  async function upsertBlacklist(entry = {}) {
    const input = validateBlacklistEntryInput(entry);
    stmts.upsertBlacklist.run(input);
    return mapBlacklistEntry(stmts.findBlacklist.get(input.platform, input.username));
  }

  /** Hapus entri blacklist. Mengembalikan true bila ada baris terhapus. */
  async function removeBlacklist(platform, username) {
    const result = stmts.deleteBlacklist.run(normalizePlatform(platform), normalizeUsername(username));
    return result.changes > 0;
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  function readOrCreateSettings() {
    let row = stmts.getSettings.get();
    if (!row) {
      stmts.ensureDefaultSettings.run(Date.now());
      row = stmts.getSettings.get();
    }
    return mapSettings(row);
  }

  async function getSettings() {
    return readOrCreateSettings();
  }

  async function updateSettings(patch, updatedAt = Date.now()) {
    const current = readOrCreateSettings();
    const next = mergeSettings(current, patch, updatedAt);
    stmts.updateSettings.run({
      language: next.language,
      currencyType: next.currency.type,
      currencyValue: next.currency.value,
      currencyPosition: next.currency.position,
      thousandSeparator: next.currency.thousandSeparator,
      overlayPosition: next.overlay.position,
      overlayCompact: next.overlay.compact ? 1 : 0,
      updatedAt: next.updatedAt,
    });
    return readOrCreateSettings();
  }

  return {
    // auctions
    createAuction,
    getAuctionById,
    updateAuctionStatus,
    updateAuctionCurrency,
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
    // settings
    getSettings,
    updateSettings,
  };
}

export default createRepository;
