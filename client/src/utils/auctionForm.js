/** Validasi & pembentukan payload form Dashboard (ARCHITECTURE §5.1). */

import { isValidClientMediaUrl } from '../config/server';
import { ITEM_DISPLAY_MODES } from './constants';

export const DEFAULT_AUCTION_FORM = Object.freeze({
  itemName: '',
  itemDisplayMode: 'text',
  itemImageUrl: '',
  openBid: '100000',
  bidIncrement: '10000',
  durationSeconds: '180',
  binPrice: '',
  allowPlainNumber: true,
  plainNumberMultiplier: '1000',
  antiTypoCapMultiplier: '10',
  antiSnipeThresholdSec: '10',
  antiSnipeExtendSec: '15',
});

function parseInteger(raw, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const text = raw === null || raw === undefined ? '' : String(raw).trim();
  if (text === '') return { error: `${label} wajib diisi` };
  if (!/^\d+$/.test(text)) {
    return { error: `${label} harus bilangan bulat` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: `${label} harus di antara ${min} dan ${max}` };
  }
  return { value };
}

/**
 * Mengubah nilai form (string) menjadi payload `auction:start`.
 * @returns {{ ok: true, payload: object } | { ok: false, error: string }}
 */
export function buildStartPayload(form = {}) {
  const itemName = typeof form.itemName === 'string' ? form.itemName.trim() : '';
  if (!itemName) return { ok: false, error: 'Nama barang wajib diisi' };
  if (itemName.length > 120) {
    return { ok: false, error: 'Nama barang maksimal 120 karakter' };
  }

  const itemDisplayMode = form.itemDisplayMode ?? 'text';
  if (!ITEM_DISPLAY_MODES.includes(itemDisplayMode)) {
    return { ok: false, error: 'Mode tampilan barang tidak valid' };
  }

  const rawImageUrl =
    form.itemImageUrl === null || form.itemImageUrl === undefined
      ? ''
      : String(form.itemImageUrl).trim();
  const itemImageUrl = rawImageUrl === '' ? null : rawImageUrl;

  if (itemDisplayMode === 'image_text' || itemDisplayMode === 'image_only') {
    if (!itemImageUrl || !isValidClientMediaUrl(itemImageUrl)) {
      return {
        ok: false,
        error: 'URL gambar barang wajib valid (http/https atau /uploads/...) untuk mode gambar',
      };
    }
  } else if (itemImageUrl !== null && !isValidClientMediaUrl(itemImageUrl)) {
    return {
      ok: false,
      error: 'URL gambar barang harus berupa http(s) atau /uploads/... (maks 1000 karakter)',
    };
  }

  const openBid = parseInteger(form.openBid, 'Open bid', { min: 1 });
  if (openBid.error) return { ok: false, error: openBid.error };

  const bidIncrement = parseInteger(form.bidIncrement, 'Bid increment', { min: 1 });
  if (bidIncrement.error) return { ok: false, error: bidIncrement.error };

  const durationSeconds = parseInteger(form.durationSeconds, 'Durasi timer', {
    min: 1,
    max: 86400,
  });
  if (durationSeconds.error) return { ok: false, error: durationSeconds.error };

  let binPrice = null;
  const rawBin = form.binPrice === null || form.binPrice === undefined
    ? ''
    : String(form.binPrice).trim();
  if (rawBin !== '') {
    const parsedBin = parseInteger(rawBin, 'Harga BIN', { min: 1 });
    if (parsedBin.error) return { ok: false, error: parsedBin.error };
    if (parsedBin.value <= openBid.value) {
      return { ok: false, error: 'Harga BIN harus lebih besar dari open bid' };
    }
    binPrice = parsedBin.value;
  }

  if (typeof form.allowPlainNumber !== 'boolean') {
    return { ok: false, error: 'Pengaturan angka polos tidak valid' };
  }

  const multiplier = String(form.plainNumberMultiplier ?? '').trim();
  if (multiplier !== '1' && multiplier !== '1000') {
    return { ok: false, error: 'Multiplier angka polos harus 1 atau 1000' };
  }

  const antiTypoCapMultiplier = parseInteger(
    form.antiTypoCapMultiplier,
    'Anti-typo cap multiplier',
    { min: 0 },
  );
  if (antiTypoCapMultiplier.error) return { ok: false, error: antiTypoCapMultiplier.error };

  const antiSnipeThresholdSec = parseInteger(
    form.antiSnipeThresholdSec,
    'Ambang anti-sniping',
    { min: 0 },
  );
  if (antiSnipeThresholdSec.error) return { ok: false, error: antiSnipeThresholdSec.error };

  const antiSnipeExtendSec = parseInteger(
    form.antiSnipeExtendSec,
    'Perpanjangan anti-sniping',
    { min: 0 },
  );
  if (antiSnipeExtendSec.error) return { ok: false, error: antiSnipeExtendSec.error };

  return {
    ok: true,
    payload: {
      itemName,
      itemDisplayMode,
      itemImageUrl,
      openBid: openBid.value,
      bidIncrement: bidIncrement.value,
      durationSeconds: durationSeconds.value,
      binPrice,
      allowPlainNumber: form.allowPlainNumber,
      plainNumberMultiplier: Number(multiplier),
      antiTypoCapMultiplier: antiTypoCapMultiplier.value,
      antiSnipeThresholdSec: antiSnipeThresholdSec.value,
      antiSnipeExtendSec: antiSnipeExtendSec.value,
    },
  };
}

/**
 * Validasi form manual bid.
 * @returns {{ ok: true, payload: object } | { ok: false, error: string }}
 */
export function buildManualBidPayload(form = {}) {
  const displayName = typeof form.displayName === 'string' ? form.displayName.trim() : '';
  if (!displayName) return { ok: false, error: 'Nama penawar wajib diisi' };

  const amount = parseInteger(form.amount, 'Nominal bid', { min: 1 });
  if (amount.error) return { ok: false, error: amount.error };

  const payload = { displayName, amount: amount.value };

  if (form.username !== undefined && form.username !== null && String(form.username).trim() !== '') {
    payload.username = String(form.username).trim();
  }

  return { ok: true, payload };
}
