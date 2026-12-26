/** Konstanta bersama UI MultiBid Live. */

export const AUCTION_STATUS = Object.freeze({
  IDLE: 'IDLE',
  LIVE: 'LIVE',
  PAUSED: 'PAUSED',
  SOLD: 'SOLD',
  CANCELLED: 'CANCELLED',
});

export const ALL_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch', 'manual']);
export const CHAT_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch']);
export const CONNECTOR_PLATFORMS = Object.freeze(['youtube', 'tiktok', 'twitch']);

export const KICKABLE_STATUSES = Object.freeze(['LIVE', 'PAUSED', 'SOLD']);
export const UNDOABLE_STATUSES = Object.freeze(['LIVE', 'PAUSED', 'SOLD']);

export const ITEM_DISPLAY_MODES = Object.freeze(['text', 'image_text', 'image_only']);
export const OVERLAY_POSITIONS = Object.freeze([
  'bottom',
  'top',
  'bottom-left',
  'bottom-right',
]);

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

/** Nilai awal sebelum snapshot `state:update` pertama diterima dari server. */
export const EMPTY_AUCTION_STATE = Object.freeze({
  auctionId: null,
  status: AUCTION_STATUS.IDLE,
  itemName: null,
  itemDisplayMode: 'text',
  itemImageUrl: null,
  currency: DEFAULT_CURRENCY,
  openBid: null,
  bidIncrement: null,
  binPrice: null,
  durationSeconds: null,
  allowPlainNumber: true,
  plainNumberMultiplier: 1000,
  antiTypoCapMultiplier: 10,
  antiSnipeThresholdSec: 10,
  antiSnipeExtendSec: 15,
  currentHighestBid: null,
  minNextBid: null,
  highestBidder: null,
  topBidders: [],
  remainingSeconds: 0,
  lastExtendedAt: null,
  startedAt: null,
  endedAt: null,
});

/** Pesan cepat untuk tombol "Kirim Acak" di panel simulator. */
export const SIMULATOR_QUICK_MESSAGES = Object.freeze([
  '!bid 50k',
  '!bid 100k',
  'bid 150',
  'ob 100',
  '50rb',
  '75 ribu',
  '120rb',
  '!bid 50000',
  'BIN',
  '!bid abc',
  'mantap bos',
]);

export function isKickableStatus(status) {
  return KICKABLE_STATUSES.includes(status);
}

export function isUndoableStatus(status) {
  return UNDOABLE_STATUSES.includes(status);
}

export function isActiveStatus(status) {
  return status === AUCTION_STATUS.LIVE || status === AUCTION_STATUS.PAUSED;
}
