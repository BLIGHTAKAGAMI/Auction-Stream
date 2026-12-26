/**
 * Bid Parser & Validator — pure functions (tanpa DB, socket, timer, atau Date.now).
 * Kontrak lengkap: arsitektur_sistem_data.md §5.2–5.3.
 */

export const DEFAULT_PARSER_CONFIG = Object.freeze({
  allowPlainNumber: true,
  plainNumberMultiplier: 1000,
});

export const BID_REJECTION_REASONS = Object.freeze([
  'INVALID_FORMAT',
  'AUCTION_NOT_LIVE',
  'BLACKLISTED',
  'BIN_NOT_AVAILABLE',
  'BID_TOO_LOW',
  'ANTI_TYPO_CAP',
]);

const COMMAND_PATTERN = /^(!bid|bid|ob)(?:\s+([\s\S]+))?$/i;
const BIN_KEYWORD_PATTERN = /^(!bin|bin)$/i;
const AMOUNT_TOKEN_PATTERN = /^(\d+(?:[.,]\d+)?)\s*(k|rb|ribu|jt|juta)?$/i;
const BIN_TOKEN_PATTERN = /^bin$/i;

function invalidFormat() {
  return { isBid: true, kind: 'AMOUNT', amount: null, error: 'INVALID_FORMAT' };
}

function isPositiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * Mengubah token angka menjadi nominal rupiah integer, atau null bila tidak valid.
 * - Suffix: k/rb/ribu (×1.000), jt/juta (×1.000.000); desimal '.' atau ','; dibulatkan Math.round.
 * - Tanpa suffix: hanya digit; bila multiplier=1000 dan nilai < 1000 dikali 1000.
 */
function parseAmountToken(token, plainNumberMultiplier) {
  const match = AMOUNT_TOKEN_PATTERN.exec(token);
  if (!match) return null;

  const [, numericPart, rawSuffix] = match;
  const suffix = rawSuffix ? rawSuffix.toLowerCase() : null;

  if (!suffix && /[.,]/.test(numericPart)) return null;

  const numericValue = Number(numericPart.replace(',', '.'));
  if (!Number.isFinite(numericValue)) return null;

  let amount;
  if (suffix) {
    const unit =
      suffix === 'k' || suffix === 'rb' || suffix === 'ribu' ? 1_000 : 1_000_000;
    amount = Math.round(numericValue * unit);
  } else {
    amount =
      plainNumberMultiplier === 1000 && numericValue < 1000
        ? numericValue * 1000
        : numericValue;
  }

  return isPositiveSafeInteger(amount) ? amount : null;
}

/**
 * Parse pesan chat menjadi niat bid.
 *
 * @param {string} message
 * @param {{ allowPlainNumber?: boolean, plainNumberMultiplier?: 1 | 1000 }} [parserConfig]
 * @returns {{ isBid: false } | { isBid: true, kind: 'AMOUNT' | 'BIN', amount: number | null, error: 'INVALID_FORMAT' | null }}
 */
export function parseBid(message, parserConfig = {}) {
  if (typeof message !== 'string') return { isBid: false };

  const text = message.trim();
  if (text === '') return { isBid: false };

  const allowPlainNumber = parserConfig?.allowPlainNumber !== false;
  const plainNumberMultiplier = parserConfig?.plainNumberMultiplier === 1 ? 1 : 1000;

  // 1. Prefix perintah: !bid, bid, ob (wajib diikuti nilai).
  const command = COMMAND_PATTERN.exec(text);
  if (command) {
    const value = command[2]?.trim() ?? '';
    if (value === '') return invalidFormat();

    if (BIN_TOKEN_PATTERN.test(value)) {
      return { isBid: true, kind: 'BIN', amount: null, error: null };
    }

    const amount = parseAmountToken(value, plainNumberMultiplier);
    if (amount === null) return invalidFormat();
    return { isBid: true, kind: 'AMOUNT', amount, error: null };
  }

  // 2. Kata kunci BIN tanpa prefix.
  if (BIN_KEYWORD_PATTERN.test(text)) {
    return { isBid: true, kind: 'BIN', amount: null, error: null };
  }

  // 3. Angka/format tanpa prefix hanya diproses bila allowPlainNumber aktif.
  if (!allowPlainNumber) return { isBid: false };

  const amount = parseAmountToken(text, plainNumberMultiplier);
  if (amount === null) return { isBid: false };
  return { isBid: true, kind: 'AMOUNT', amount, error: null };
}

/**
 * Nominal minimum bid berikutnya: openBid untuk bid pertama,
 * atau currentHighestBid + bidIncrement bila sudah ada bid.
 */
export function getMinNextBid(state) {
  if (!state) return null;
  if (state.currentHighestBid !== null && state.currentHighestBid !== undefined) {
    return state.currentHighestBid + state.bidIncrement;
  }
  return state.openBid ?? null;
}

function reject(reason) {
  return { accepted: false, reason };
}

/**
 * Validasi bid chat yang sudah diparse. Urutan reason sesuai ARCHITECTURE §5.3.
 *
 * @returns {{ accepted: true, isBin: boolean, effectiveAmount: number } | { accepted: false, reason: string }}
 */
export function validateBid({ parsed, state, isBlacklisted = false } = {}) {
  // 1. Format
  if (!parsed || parsed.isBid !== true || parsed.error) {
    return reject('INVALID_FORMAT');
  }

  const isBinIntent = parsed.kind === 'BIN';
  const isAmountIntent =
    parsed.kind === 'AMOUNT' && isPositiveSafeInteger(parsed.amount);
  if (!isBinIntent && !isAmountIntent) {
    return reject('INVALID_FORMAT');
  }

  // 2. Status lelang
  if (!state || state.status !== 'LIVE') {
    return reject('AUCTION_NOT_LIVE');
  }

  // 3. Blacklist
  if (isBlacklisted) {
    return reject('BLACKLISTED');
  }

  // 4. BIN (sebelum minimum bid & anti-typo cap)
  if (isBinIntent) {
    if (state.binPrice === null || state.binPrice === undefined) {
      return reject('BIN_NOT_AVAILABLE');
    }
    return { accepted: true, isBin: true, effectiveAmount: state.binPrice };
  }

  if (
    state.binPrice !== null &&
    state.binPrice !== undefined &&
    parsed.amount >= state.binPrice
  ) {
    return { accepted: true, isBin: true, effectiveAmount: state.binPrice };
  }

  // 5. Minimum bid
  const minNextBid = getMinNextBid(state);
  if (parsed.amount < minNextBid) {
    return reject('BID_TOO_LOW');
  }

  // 6. Anti-typo cap
  const reference = state.currentHighestBid ?? state.openBid;
  const capMultiplier = state.antiTypoCapMultiplier ?? 0;
  if (
    capMultiplier > 0 &&
    parsed.amount > reference + capMultiplier * state.bidIncrement
  ) {
    return reject('ANTI_TYPO_CAP');
  }

  // 7. Diterima sebagai nominal biasa
  return { accepted: true, isBin: false, effectiveAmount: parsed.amount };
}

/**
 * Validasi manual bid dari Host. Melewati blacklist & anti-typo cap,
 * tetapi tetap wajib LIVE, memenuhi minNextBid, dan menghormati BIN.
 *
 * @returns {{ accepted: true, isBin: boolean, effectiveAmount: number } | { accepted: false, reason: string }}
 */
export function validateManualBid({ state, amount } = {}) {
  if (!state || state.status !== 'LIVE') {
    return reject('AUCTION_NOT_LIVE');
  }
  if (!isPositiveSafeInteger(amount)) {
    return reject('INVALID_FORMAT');
  }

  if (
    state.binPrice !== null &&
    state.binPrice !== undefined &&
    amount >= state.binPrice
  ) {
    return { accepted: true, isBin: true, effectiveAmount: state.binPrice };
  }

  const minNextBid = getMinNextBid(state);
  if (amount < minNextBid) {
    return reject('BID_TOO_LOW');
  }

  return { accepted: true, isBin: false, effectiveAmount: amount };
}
