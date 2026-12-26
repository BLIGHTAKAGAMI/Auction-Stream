import pg from 'pg';
import {
  MUTABLE_STATUSES,
  assertInteger,
  fail,
  mapAuction,
  mapBid,
  mapBlacklistEntry,
  mapSettings,
  normalizePlatform,
  normalizeUsername,
  toSafeNumber,
  validateBidInput,
  validateBlacklistEntryInput,
  validateCreateAuctionInput,
  validateCurrency,
  validateFinalizeAuctionInput,
  validateHistoryInput,
  validateRequiredCurrency,
  validateSettingsPatch,
} from './validators.js';

const { Pool } = pg;

const AUCTION_SELECT = `
  SELECT a.*,
         (SELECT COUNT(*) FROM bids b WHERE b.auction_id = a.id AND b.is_valid = TRUE) AS bid_count
  FROM auctions a
`;

export function createPgPool({ databaseUrl, ssl } = {}) {
  const config = { connectionString: databaseUrl };
  if (ssl !== undefined) {
    config.ssl = ssl;
  }
  return new Pool(config);
}

/**
 * Repository PostgreSQL/Supabase dengan kontrak async identik dengan adapter SQLite.
 */
export function createPgRepository(pool) {
  async function getAuctionById(auctionId) {
    if (!Number.isSafeInteger(auctionId)) return null;
    const res = await pool.query(`${AUCTION_SELECT} WHERE a.id = $1`, [auctionId]);
    return mapAuction(res.rows[0] ?? null);
  }

  async function createAuction(settings = {}) {
    const input = validateCreateAuctionInput(settings);
    const res = await pool.query(
      `INSERT INTO auctions (
         item_name, item_display_mode, item_image_url,
         currency_type, currency_value, currency_position, thousand_separator,
         open_bid, bid_increment, bin_price, duration_seconds,
         allow_plain_number, plain_number_multiplier, anti_typo_cap_multiplier,
         anti_snipe_threshold_sec, anti_snipe_extend_sec,
         status, started_at, ended_at
       ) VALUES (
         $1, $2, $3,
         $4, $5, $6, $7,
         $8, $9, $10, $11,
         $12, $13, $14,
         $15, $16,
         'LIVE', $17, NULL
       )
       RETURNING *`,
      [
        input.itemName,
        input.itemDisplayMode,
        input.itemImageUrl,
        input.currency.type,
        input.currency.value,
        input.currency.position,
        input.currency.thousandSeparator,
        input.openBid,
        input.bidIncrement,
        input.binPrice,
        input.durationSeconds,
        input.allowPlainNumber,
        input.plainNumberMultiplier,
        input.antiTypoCapMultiplier,
        input.antiSnipeThresholdSec,
        input.antiSnipeExtendSec,
        input.startedAt,
      ],
    );
    return mapAuction({ ...res.rows[0], bid_count: 0 });
  }

  async function updateAuctionStatus(auctionId, status) {
    if (!MUTABLE_STATUSES.has(status)) {
      fail('INVALID_STATUS', `Status "${status}" tidak dapat diset via updateAuctionStatus`);
    }
    assertInteger('auctionId', auctionId, { min: 1 });
    const res = await pool.query('UPDATE auctions SET status = $1 WHERE id = $2 RETURNING id', [
      status,
      auctionId,
    ]);
    if ((res.rowCount ?? res.rows.length) === 0) {
      fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    }
    return getAuctionById(auctionId);
  }

  async function updateAuctionCurrency(auctionId, currency) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const normalized = validateRequiredCurrency(currency);
    const res = await pool.query(
      `UPDATE auctions
       SET currency_type = $1,
           currency_value = $2,
           currency_position = $3,
           thousand_separator = $4
       WHERE id = $5
       RETURNING id`,
      [
        normalized.type,
        normalized.value,
        normalized.position,
        normalized.thousandSeparator,
        auctionId,
      ],
    );
    if ((res.rowCount ?? res.rows.length) === 0) {
      fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    }
    return getAuctionById(auctionId);
  }

  async function finalizeAuction(auctionId, outcome = {}) {
    const params = validateFinalizeAuctionInput(auctionId, outcome);
    const res = await pool.query(
      `UPDATE auctions
       SET status = $1,
           final_price = $2,
           winner_username = $3,
           winner_display_name = $4,
           winner_platform = $5,
           end_reason = $6,
           ended_at = $7
       WHERE id = $8
       RETURNING id`,
      [
        params.status,
        params.finalPrice,
        params.winnerUsername,
        params.winnerDisplayName,
        params.winnerPlatform,
        params.endReason,
        params.endedAt,
        params.id,
      ],
    );
    if ((res.rowCount ?? res.rows.length) === 0) {
      fail('AUCTION_NOT_FOUND', `Lelang #${auctionId} tidak ditemukan`);
    }
    return getAuctionById(auctionId);
  }

  async function getHistory({ limit = 50, offset = 0 } = {}) {
    const validated = validateHistoryInput({ limit, offset });
    const res =
      validated.limit === null
        ? await pool.query(`${AUCTION_SELECT} ORDER BY a.started_at DESC, a.id DESC`)
        : await pool.query(`${AUCTION_SELECT} ORDER BY a.started_at DESC, a.id DESC LIMIT $1 OFFSET $2`, [
            validated.limit,
            validated.offset,
          ]);
    return res.rows.map(mapAuction);
  }

  async function countAuctions() {
    const res = await pool.query('SELECT COUNT(*) AS count FROM auctions');
    return toSafeNumber(res.rows[0]?.count, 'count');
  }

  async function recoverStaleAuctions(now = Date.now()) {
    assertInteger('now', now, { min: 0 });
    const res = await pool.query(
      `UPDATE auctions
       SET status = 'CANCELLED',
           final_price = NULL,
           winner_username = NULL,
           winner_display_name = NULL,
           winner_platform = NULL,
           end_reason = 'SERVER_RESTART',
           ended_at = $1
       WHERE status IN ('LIVE', 'PAUSED')`,
      [now],
    );
    return res.rowCount ?? 0;
  }

  // ---------------------------------------------------------------------------
  // Bids
  // ---------------------------------------------------------------------------

  async function getBidById(bidId) {
    if (!Number.isSafeInteger(bidId)) return null;
    const res = await pool.query('SELECT * FROM bids WHERE id = $1', [bidId]);
    return mapBid(res.rows[0] ?? null);
  }

  async function insertBid(bid = {}) {
    const input = validateBidInput(bid);
    try {
      const res = await pool.query(
        `INSERT INTO bids (auction_id, platform, username, display_name, amount, raw_message, is_valid, server_timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
         RETURNING *`,
        [
          input.auctionId,
          input.platform,
          input.username,
          input.displayName,
          input.amount,
          input.rawMessage,
          input.serverTimestamp,
        ],
      );
      return mapBid(res.rows[0]);
    } catch (error) {
      if (error?.code === '23503') {
        fail('AUCTION_NOT_FOUND', `Lelang #${input.auctionId} tidak ditemukan`);
      }
      throw error;
    }
  }

  async function invalidateBid(bidId) {
    assertInteger('bidId', bidId, { min: 1 });
    const res = await pool.query('UPDATE bids SET is_valid = FALSE WHERE id = $1 AND is_valid = TRUE', [
      bidId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  async function invalidateBidsByBidder(auctionId, platform, username) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedUsername = normalizeUsername(username);
    if (!normalizedUsername) fail('INVALID_INPUT', 'username wajib diisi');
    const res = await pool.query(
      `UPDATE bids SET is_valid = FALSE
       WHERE auction_id = $1 AND platform = $2 AND username = $3 AND is_valid = TRUE`,
      [auctionId, normalizedPlatform, normalizedUsername],
    );
    return res.rowCount ?? 0;
  }

  async function getValidBids(auctionId) {
    assertInteger('auctionId', auctionId, { min: 1 });
    const res = await pool.query(
      `SELECT * FROM bids
       WHERE auction_id = $1 AND is_valid = TRUE
       ORDER BY amount DESC, id DESC`,
      [auctionId],
    );
    return res.rows.map(mapBid);
  }

  // ---------------------------------------------------------------------------
  // Blacklist
  // ---------------------------------------------------------------------------

  async function listBlacklist() {
    const res = await pool.query('SELECT * FROM blacklist ORDER BY created_at DESC, id DESC');
    return res.rows.map(mapBlacklistEntry);
  }

  async function findBlacklistEntry(platform, username) {
    const res = await pool.query('SELECT * FROM blacklist WHERE platform = $1 AND username = $2', [
      normalizePlatform(platform),
      normalizeUsername(username),
    ]);
    return mapBlacklistEntry(res.rows[0] ?? null);
  }

  async function isBlacklisted(platform, username) {
    const res = await pool.query('SELECT 1 FROM blacklist WHERE platform = $1 AND username = $2 LIMIT 1', [
      normalizePlatform(platform),
      normalizeUsername(username),
    ]);
    return res.rows.length > 0;
  }

  async function addBlacklist(entry = {}) {
    const input = validateBlacklistEntryInput(entry);
    try {
      const res = await pool.query(
        `INSERT INTO blacklist (platform, username, reason, created_at)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.platform, input.username, input.reason, input.createdAt],
      );
      return mapBlacklistEntry(res.rows[0]);
    } catch (error) {
      if (error?.code === '23505') {
        fail('BLACKLIST_DUPLICATE', `${input.platform}/${input.username} sudah ada di blacklist`);
      }
      throw error;
    }
  }

  async function upsertBlacklist(entry = {}) {
    const input = validateBlacklistEntryInput(entry);
    const res = await pool.query(
      `INSERT INTO blacklist (platform, username, reason, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (platform, username) DO UPDATE
       SET reason = COALESCE(EXCLUDED.reason, blacklist.reason)
       RETURNING *`,
      [input.platform, input.username, input.reason, input.createdAt],
    );
    return mapBlacklistEntry(res.rows[0]);
  }

  async function removeBlacklist(platform, username) {
    const res = await pool.query('DELETE FROM blacklist WHERE platform = $1 AND username = $2', [
      normalizePlatform(platform),
      normalizeUsername(username),
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  async function getSettings() {
    let res = await pool.query('SELECT * FROM app_settings WHERE id = 1');
    if (res.rows.length === 0) {
      await pool.query(
        'INSERT INTO app_settings (id, updated_at) VALUES (1, $1) ON CONFLICT (id) DO NOTHING',
        [Date.now()],
      );
      res = await pool.query('SELECT * FROM app_settings WHERE id = 1');
    }
    return mapSettings(res.rows[0] ?? null);
  }

  const ATOMIC_UPDATE_SETTINGS_SQL = `
    UPDATE app_settings
    SET language = COALESCE($1, language),
        currency_type = COALESCE($2, currency_type),
        currency_value = COALESCE($3, currency_value),
        currency_position = COALESCE($4, currency_position),
        thousand_separator = COALESCE($5, thousand_separator),
        overlay_position = COALESCE($6, overlay_position),
        overlay_compact = COALESCE($7, overlay_compact),
        updated_at = $8
    WHERE id = 1
    RETURNING *
  `;

  async function applyAtomicSettingsUpdate(executor, params, updatedAt) {
    let res = await executor.query(ATOMIC_UPDATE_SETTINGS_SQL, params);
    if (res.rows.length === 0) {
      await executor.query(
        'INSERT INTO app_settings (id, updated_at) VALUES (1, $1) ON CONFLICT (id) DO NOTHING',
        [updatedAt],
      );
      res = await executor.query(ATOMIC_UPDATE_SETTINGS_SQL, params);
    }
    const mapped = mapSettings(res.rows[0]);
    validateCurrency(mapped.currency);
    return mapped;
  }

  async function updateSettings(patch, updatedAt = Date.now()) {
    const sanitized = validateSettingsPatch(patch);
    assertInteger('updatedAt', updatedAt, { min: 0 });
    const params = [
      sanitized.language ?? null,
      sanitized.currency?.type ?? null,
      sanitized.currency?.value ?? null,
      sanitized.currency?.position ?? null,
      sanitized.currency?.thousandSeparator ?? null,
      sanitized.overlay?.position ?? null,
      sanitized.overlay?.compact ?? null,
      updatedAt,
    ];

    if (typeof pool.connect === 'function') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const updated = await applyAtomicSettingsUpdate(client, params, updatedAt);
        await client.query('COMMIT');
        return updated;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    return applyAtomicSettingsUpdate(pool, params, updatedAt);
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
    // lifecycle
    close: () => pool.end(),
  };
}

export default createPgRepository;
