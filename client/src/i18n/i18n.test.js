import { describe, expect, it } from 'vitest';
import { en, id, SUPPORTED_LANGUAGES, translate } from './index';

describe('i18n dictionaries', () => {
  it('memiliki daftar bahasa didukung [id, en]', () => {
    expect(SUPPORTED_LANGUAGES).toEqual(['id', 'en']);
  });

  it('memiliki paritas kunci 100% antara id dan en dengan nilai string non-kosong', () => {
    const idKeys = Object.keys(id).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(idKeys);
    expect(idKeys.length).toBeGreaterThan(0);

    for (const key of idKeys) {
      expect(typeof id[key]).toBe('string');
      expect(id[key].trim().length).toBeGreaterThan(0);
      expect(typeof en[key]).toBe('string');
      expect(en[key].trim().length).toBeGreaterThan(0);
    }
  });

  it('menerjemahkan kunci overlay utama dengan tepat', () => {
    expect(translate('en', 'overlay.soldKicker')).toBe('SOLD');
    expect(translate('id', 'overlay.soldKicker')).toBe('TERJUAL');
    expect(translate('en', 'overlay.fallbackKicker')).toBe('FALLBACK WINNER');
    expect(translate('id', 'overlay.fallbackKicker')).toBe('PEMENANG PENGGANTI');
    expect(translate('en', 'overlay.timeLeft')).toBe('TIME LEFT');
    expect(translate('id', 'overlay.timeLeft')).toBe('SISA WAKTU');
    expect(translate('en', 'overlay.highestBid')).toBe('HIGHEST BID');
    expect(translate('id', 'overlay.highestBid')).toBe('HARGA TERTINGGI');
    expect(translate('en', 'overlay.openingBid')).toBe('OPENING BID');
    expect(translate('id', 'overlay.openingBid')).toBe('HARGA PEMBUKA');
    expect(translate('en', 'overlay.topBidders')).toBe('TOP 3 BIDDERS');
    expect(translate('id', 'overlay.topBidders')).toBe('TOP 3 PENAWAR');
  });

  it('melakukan interpolasi parameter {name} dan fallback bahasa/kunci dengan aman', () => {
    expect(translate('id', 'overlay.antiSnipeExtended', { seconds: 15 })).toBe(
      'ANTI-SNIPING +15 DETIK',
    );
    expect(translate('en', 'overlay.antiSnipeExtended', { seconds: 15 })).toBe(
      'ANTI-SNIPING +15s',
    );
    expect(translate('fr', 'overlay.soldKicker')).toBe('TERJUAL');
    expect(translate('en', 'missing.translation.key')).toBe('missing.translation.key');
  });
});
