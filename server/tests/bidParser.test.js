import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PARSER_CONFIG,
  getMinNextBid,
  parseBid,
  validateBid,
  validateManualBid,
} from '../src/engine/bidParser.js';

const DEFAULT_CONFIG = { allowPlainNumber: true, plainNumberMultiplier: 1000 };
const EXACT_CONFIG = { allowPlainNumber: true, plainNumberMultiplier: 1 };
const COMMAND_ONLY_CONFIG = { allowPlainNumber: false, plainNumberMultiplier: 1000 };

function parsedOf(message, config = DEFAULT_CONFIG) {
  return parseBid(message, config);
}

function makeState(overrides = {}) {
  return {
    status: 'LIVE',
    openBid: 100000,
    bidIncrement: 10000,
    binPrice: 500000,
    currentHighestBid: null,
    antiTypoCapMultiplier: 10,
    ...overrides,
  };
}

describe('parseBid', () => {
  describe('format yang dikenali (default: allowPlainNumber=true, multiplier=1000)', () => {
    it.each([
      ['!bid 50k', 50000],
      ['!bid 50K', 50000],
      ['!bid 50rb', 50000],
      ['!bid 50 ribu', 50000],
      ['!bid 50ribu', 50000],
      ['!bid 50 k', 50000],
      ['  !BID   50K  ', 50000],
      ['bid 150', 150000],
      ['BID 150k', 150000],
      ['ob 100', 100000],
      ['Ob 100 rb', 100000],
      ['150', 150000],
      ['50000', 50000],
      ['50k', 50000],
      ['50rb', 50000],
      ['50 ribu', 50000],
      ['1.5jt', 1500000],
      ['1,5jt', 1500000],
      ['1,5 JT', 1500000],
      ['1.5 juta', 1500000],
      ['!bid 1,5jt', 1500000],
      ['!bid 50000', 50000],
      ['!bid 1000', 1000],
      ['999', 999000],
      ['1000', 1000],
      ['0.4rb', 400],
      ['2.25k', 2250],
      ['1,2345jt', 1234500],
      ['1.2345k', 1235],
    ])('%s → %i', (input, expected) => {
      expect(parseBid(input, DEFAULT_CONFIG)).toEqual({
        isBid: true,
        kind: 'AMOUNT',
        amount: expected,
        error: null,
      });
    });

    it('membaca ribuan dengan pemisah spasi dan huruf besar/kecil', () => {
      expect(parseBid('  50   RIBU  ', DEFAULT_CONFIG).amount).toBe(50000);
      expect(parseBid('!bid\t75rb', DEFAULT_CONFIG).amount).toBe(75000);
    });
  });

  describe('plainNumberMultiplier 1 vs 1000', () => {
    it('multiplier=1 memperlakukan angka tanpa suffix sebagai nominal penuh', () => {
      expect(parseBid('150', EXACT_CONFIG).amount).toBe(150);
      expect(parseBid('bid 150', EXACT_CONFIG).amount).toBe(150);
      expect(parseBid('ob 100', EXACT_CONFIG).amount).toBe(100);
      expect(parseBid('50000', EXACT_CONFIG).amount).toBe(50000);
      expect(parseBid('150000', EXACT_CONFIG).amount).toBe(150000);
      expect(parseBid('999', { allowPlainNumber: true, plainNumberMultiplier: 1 }).amount).toBe(999);
    });

    it('suffix selalu dihitung dengan kelipatan satuan, bukan multiplier', () => {
      expect(parseBid('150k', EXACT_CONFIG).amount).toBe(150000);
      expect(parseBid('!bid 150rb', EXACT_CONFIG).amount).toBe(150000);
      expect(parseBid('1.5jt', EXACT_CONFIG).amount).toBe(1500000);
      expect(parseBid('50k', DEFAULT_CONFIG).amount).toBe(50000);
    });

    it('multiplier=1000 hanya mengalikan angka < 1000 tanpa suffix', () => {
      expect(parseBid('999', DEFAULT_CONFIG).amount).toBe(999000);
      expect(parseBid('1000', DEFAULT_CONFIG).amount).toBe(1000);
      expect(parseBid('!bid 999', DEFAULT_CONFIG).amount).toBe(999000);
      expect(parseBid('!bid 1000', DEFAULT_CONFIG).amount).toBe(1000);
    });

    it('DEFAULT_PARSER_CONFIG sesuai kontrak', () => {
      expect(DEFAULT_PARSER_CONFIG).toEqual({
        allowPlainNumber: true,
        plainNumberMultiplier: 1000,
      });
      expect(parseBid('150')).toEqual(parseBid('150', DEFAULT_PARSER_CONFIG));
    });
  });

  describe('allowPlainNumber', () => {
    it('false: angka/suffix tanpa prefix bukan bid', () => {
      for (const input of ['150', '50k', '50rb', '50000', '1.5jt', 'mantap bos', 'BIN sekarang']) {
        expect(parseBid(input, COMMAND_ONLY_CONFIG)).toEqual({ isBid: false });
      }
    });

    it('false: perintah berprefix dan kata kunci BIN tetap dikenali', () => {
      expect(parseBid('!bid 150', COMMAND_ONLY_CONFIG)).toEqual({
        isBid: true, kind: 'AMOUNT', amount: 150000, error: null,
      });
      expect(parseBid('bid 50k', COMMAND_ONLY_CONFIG).amount).toBe(50000);
      expect(parseBid('ob 100', COMMAND_ONLY_CONFIG).amount).toBe(100000);
      expect(parseBid('BIN', COMMAND_ONLY_CONFIG)).toEqual({
        isBid: true, kind: 'BIN', amount: null, error: null,
      });
      expect(parseBid('!bin', COMMAND_ONLY_CONFIG).kind).toBe('BIN');
      expect(parseBid('bin', { allowPlainNumber: false, plainNumberMultiplier: 1 }).kind).toBe('BIN');
    });
  });

  describe('BIN keyword', () => {
    it.each(['BIN', 'bin', ' Bin ', '!bin', '!BIN'])('"%s" → BIN', (input) => {
      expect(parseBid(input, DEFAULT_CONFIG)).toEqual({
        isBid: true, kind: 'BIN', amount: null, error: null,
      });
    });

    it.each(['!bid bin', 'bid BIN', 'ob Bin', '  !bid   bin  '])('"%s" → BIN', (input) => {
      expect(parseBid(input, DEFAULT_CONFIG)).toEqual({
        isBid: true, kind: 'BIN', amount: null, error: null,
      });
    });

    it('BIN dengan teks tambahan bukan bid / format salah', () => {
      expect(parseBid('BIN sekarang', DEFAULT_CONFIG)).toEqual({ isBid: false });
      expect(parseBid('!bid bin extra', DEFAULT_CONFIG)).toEqual({
        isBid: true, kind: 'AMOUNT', amount: null, error: 'INVALID_FORMAT',
      });
      expect(parseBid('!bid 50k bin', DEFAULT_CONFIG).error).toBe('INVALID_FORMAT');
    });
  });

  describe('format salah (dengan prefix) → isBid true + INVALID_FORMAT', () => {
    it.each([
      '!bid',
      '!bid ',
      'bid',
      'ob',
      '!bid abc',
      '!bid 1.5',
      'bid 1,5',
      '!bid 50.000',
      '!bid 50k extra',
      '!bid 0',
      '!bid 0k',
      '!bid 000',
      '!bid -50k',
      '!bid 50k.',
      '!bid Rp50k',
      '!bid 1e3',
      '!bid 50 kb',
      '!bid 50juta extra',
      '!bid 999999999999999999999999k',
      '!bid 9007199254740992',
      '!bid bin extra',
    ])('"%s"', (input) => {
      expect(parseBid(input, DEFAULT_CONFIG)).toEqual({
        isBid: true,
        kind: 'AMOUNT',
        amount: null,
        error: 'INVALID_FORMAT',
      });
    });

    it('prefix tetap INVALID_FORMAT walau allowPlainNumber=false', () => {
      expect(parseBid('!bid abc', COMMAND_ONLY_CONFIG)).toEqual({
        isBid: true, kind: 'AMOUNT', amount: null, error: 'INVALID_FORMAT',
      });
      expect(parseBid('!bid', COMMAND_ONLY_CONFIG).error).toBe('INVALID_FORMAT');
    });
  });

  describe('bukan niat bid / input tidak valid → { isBid: false }', () => {
    it.each([
      'mantap bos',
      'abc',
      'halo semua',
      '!hello 50k',
      '150rb extra',
      '1.5',
      '0',
      '-5000',
      '1,5',
      '1e3',
      '! bid 50k',
    ])('"%s"', (input) => {
      expect(parseBid(input, DEFAULT_CONFIG)).toEqual({ isBid: false });
    });

    it('string kosong dan non-string', () => {
      for (const input of ['', '   ', '\n\t', null, undefined, 123, {}, []]) {
        expect(parseBid(input, DEFAULT_CONFIG)).toEqual({ isBid: false });
      }
    });

    it('prefix perintah wajib diikuti spasi (bid50k bukan perintah)', () => {
      expect(parseBid('bid50k', DEFAULT_CONFIG)).toEqual({ isBid: false });
      expect(parseBid('ob100', DEFAULT_CONFIG)).toEqual({ isBid: false });
      expect(parseBid('!bid50k', DEFAULT_CONFIG)).toEqual({ isBid: false });
    });
  });

  it('tidak memodifikasi parserConfig', () => {
    const config = { allowPlainNumber: false, plainNumberMultiplier: 1000 };
    parseBid('!bid 50k', config);
    expect(config).toEqual({ allowPlainNumber: false, plainNumberMultiplier: 1000 });
  });
});

describe('validateBid', () => {
  it('menerima parsed valid dan mengembalikan effectiveAmount', () => {
    expect(validateBid({ parsed: parsedOf('!bid 100k'), state: makeState() })).toEqual({
      accepted: true,
      isBin: false,
      effectiveAmount: 100000,
    });
  });

  it('urutan 1: format salah selalu INVALID_FORMAT (mengalahkan semua cek lain)', () => {
    const checks = [
      { parsed: parsedOf('!bid abc'), state: makeState({ status: 'PAUSED' }), isBlacklisted: true },
      { parsed: parsedOf('mantap'), state: makeState({ status: 'IDLE' }), isBlacklisted: true },
      { parsed: null, state: makeState(), isBlacklisted: true },
      { parsed: { isBid: true, kind: 'AMOUNT', amount: null, error: null }, state: makeState() },
      { parsed: { isBid: true, kind: 'UNKNOWN', amount: 100000, error: null }, state: makeState() },
      { parsed: { isBid: true, kind: 'AMOUNT', amount: 0, error: null }, state: makeState() },
    ];
    for (const input of checks) {
      expect(validateBid(input)).toEqual({ accepted: false, reason: 'INVALID_FORMAT' });
    }
  });

  it('urutan 2: status selain LIVE → AUCTION_NOT_LIVE (sebelum blacklist & BIN)', () => {
    for (const status of ['IDLE', 'PAUSED', 'SOLD', 'CANCELLED']) {
      expect(
        validateBid({
          parsed: parsedOf('!bid 100k'),
          state: makeState({ status, binPrice: null }),
          isBlacklisted: true,
        }),
      ).toEqual({ accepted: false, reason: 'AUCTION_NOT_LIVE' });
      expect(
        validateBid({ parsed: parsedOf('BIN'), state: makeState({ status, binPrice: null }) }),
      ).toEqual({ accepted: false, reason: 'AUCTION_NOT_LIVE' });
    }
    expect(validateBid({ parsed: parsedOf('!bid 100k'), state: null })).toEqual({
      accepted: false, reason: 'AUCTION_NOT_LIVE',
    });
  });

  it('urutan 3: blacklist → BLACKLISTED (sebelum BIN & minimum)', () => {
    expect(
      validateBid({
        parsed: parsedOf('!bid 50k'),
        state: makeState({ status: 'LIVE', binPrice: null }),
        isBlacklisted: true,
      }),
    ).toEqual({ accepted: false, reason: 'BLACKLISTED' });
    expect(
      validateBid({
        parsed: parsedOf('BIN'),
        state: makeState({ binPrice: null }),
        isBlacklisted: true,
      }),
    ).toEqual({ accepted: false, reason: 'BLACKLISTED' });
    expect(
      validateBid({
        parsed: parsedOf('!bid 10jt'),
        state: makeState(),
        isBlacklisted: true,
      }),
    ).toEqual({ accepted: false, reason: 'BLACKLISTED' });
    expect(validateBid({ parsed: parsedOf('!bid 100k'), state: makeState() })).toMatchObject({ accepted: true });
  });

  describe('BIN', () => {
    it('kata kunci BIN saat binPrice tersedia → BIN sebesar binPrice', () => {
      expect(validateBid({ parsed: parsedOf('BIN'), state: makeState() })).toEqual({
        accepted: true, isBin: true, effectiveAmount: 500000,
      });
    });

    it('kata kunci BIN saat binPrice null → BIN_NOT_AVAILABLE', () => {
      expect(
        validateBid({ parsed: parsedOf('BIN'), state: makeState({ binPrice: null }) }),
      ).toEqual({ accepted: false, reason: 'BIN_NOT_AVAILABLE' });
    });

    it('nominal >= binPrice → BIN dengan effectiveAmount = binPrice', () => {
      expect(
        validateBid({ parsed: parsedOf('!bid 500k'), state: makeState({ currentHighestBid: 150000 }) }),
      ).toEqual({ accepted: true, isBin: true, effectiveAmount: 500000 });
      expect(
        validateBid({ parsed: parsedOf('!bid 900k'), state: makeState({ currentHighestBid: 150000 }) }),
      ).toEqual({ accepted: true, isBin: true, effectiveAmount: 500000 });
    });

    it('nominal di bawah binPrice mengikuti aturan normal', () => {
      expect(
        validateBid({ parsed: parsedOf('!bid 499k'), state: makeState({ currentHighestBid: 150000 }) }),
      ).toEqual({ accepted: false, reason: 'ANTI_TYPO_CAP' });
      expect(
        validateBid({ parsed: parsedOf('!bid 160k'), state: makeState({ currentHighestBid: 150000 }) }),
      ).toEqual({ accepted: true, isBin: false, effectiveAmount: 160000 });
    });

    it('BIN mengalahkan minimum bid dan anti-typo cap', () => {
      const state = makeState({ currentHighestBid: 150000, binPrice: 500000 });
      expect(validateBid({ parsed: parsedOf('!bid 700k'), state })).toEqual({
        accepted: true, isBin: true, effectiveAmount: 500000,
      });
      // BIN lebih kecil dari minNextBid (kondisi tidak lazim) tetap diprioritaskan.
      const oddState = makeState({ currentHighestBid: 600000, binPrice: 500000 });
      expect(validateBid({ parsed: parsedOf('BIN'), state: oddState })).toEqual({
        accepted: true, isBin: true, effectiveAmount: 500000,
      });
    });

    it('nominal besar tanpa BIN (binPrice null) tidak di-cap, tapi kena anti-typo', () => {
      expect(
        validateBid({ parsed: parsedOf('!bid 500k'), state: makeState({ binPrice: null }) }),
      ).toEqual({ accepted: false, reason: 'ANTI_TYPO_CAP' });
    });
  });

  describe('minimum bid (minNextBid)', () => {
    it('bid pertama: tepat openBid diterima, di bawahnya BID_TOO_LOW', () => {
      const state = makeState({ binPrice: null });
      expect(validateBid({ parsed: parsedOf('!bid 100k'), state })).toEqual({
        accepted: true, isBin: false, effectiveAmount: 100000,
      });
      expect(validateBid({ parsed: parsedOf('!bid 99999'), state })).toEqual({
        accepted: false, reason: 'BID_TOO_LOW',
      });
    });

    it('bid berikutnya: tepat highest + increment diterima, di bawahnya BID_TOO_LOW', () => {
      const state = makeState({ binPrice: null, currentHighestBid: 150000 });
      expect(validateBid({ parsed: parsedOf('!bid 160k'), state })).toEqual({
        accepted: true, isBin: false, effectiveAmount: 160000,
      });
      expect(validateBid({ parsed: parsedOf('!bid 159999'), state })).toEqual({
        accepted: false, reason: 'BID_TOO_LOW',
      });
    });

    it('nominal sama dengan harga tertinggi ditolak BID_TOO_LOW', () => {
      const state = makeState({ binPrice: null, currentHighestBid: 150000 });
      expect(validateBid({ parsed: parsedOf('!bid 150k'), state })).toEqual({
        accepted: false, reason: 'BID_TOO_LOW',
      });
    });
  });

  describe('anti-typo cap', () => {
    it('batas pertama: openBid + 10×increment diterima, lebih satu rupiah ditolak', () => {
      const state = makeState({ binPrice: null, openBid: 100000, bidIncrement: 10000, antiTypoCapMultiplier: 10 });
      expect(validateBid({ parsed: parsedOf('!bid 200k'), state })).toEqual({
        accepted: true, isBin: false, effectiveAmount: 200000,
      });
      expect(validateBid({ parsed: parsedOf('!bid 200001'), state })).toEqual({
        accepted: false, reason: 'ANTI_TYPO_CAP',
      });
    });

    it('batas berikutnya: reference = currentHighestBid', () => {
      const state = makeState({ binPrice: null, currentHighestBid: 150000, bidIncrement: 10000, antiTypoCapMultiplier: 10 });
      expect(validateBid({ parsed: parsedOf('!bid 250k'), state })).toEqual({
        accepted: true, isBin: false, effectiveAmount: 250000,
      });
      expect(validateBid({ parsed: parsedOf('!bid 250001'), state })).toEqual({
        accepted: false, reason: 'ANTI_TYPO_CAP',
      });
    });

    it('multiplier 0 menonaktifkan cap', () => {
      const state = makeState({
        binPrice: null, currentHighestBid: 150000, antiTypoCapMultiplier: 0,
      });
      expect(validateBid({ parsed: parsedOf('!bid 10jt'), state })).toEqual({
        accepted: true, isBin: false, effectiveAmount: 10000000,
      });
    });

    it('urutan: BID_TOO_LOW diperiksa sebelum ANTI_TYPO_CAP', () => {
      const state = makeState({ binPrice: null, currentHighestBid: 150000 });
      expect(validateBid({ parsed: parsedOf('!bid 150001'), state })).toEqual({
        accepted: false, reason: 'BID_TOO_LOW',
      });
    });
  });

  it('tidak memodifikasi state', () => {
    const state = makeState({ currentHighestBid: 150000 });
    const snapshot = structuredClone(state);
    validateBid({ parsed: parsedOf('!bid 200k'), state });
    validateBid({ parsed: parsedOf('BIN'), state });
    expect(state).toEqual(snapshot);
  });

  it('getMinNextBid menghitung minimum dengan benar', () => {
    expect(getMinNextBid(makeState())).toBe(100000);
    expect(getMinNextBid(makeState({ currentHighestBid: 150000 }))).toBe(160000);
    expect(getMinNextBid(null)).toBeNull();
  });
});

describe('validateManualBid', () => {
  it('bid pertama: openBid diterima, di bawahnya BID_TOO_LOW', () => {
    expect(validateManualBid({ state: makeState(), amount: 100000 })).toEqual({
      accepted: true, isBin: false, effectiveAmount: 100000,
    });
    expect(validateManualBid({ state: makeState(), amount: 99999 })).toEqual({
      accepted: false, reason: 'BID_TOO_LOW',
    });
  });

  it('bid berikutnya wajib memenuhi currentHighestBid + increment', () => {
    const state = makeState({ currentHighestBid: 150000, binPrice: null });
    expect(validateManualBid({ state, amount: 160000 })).toEqual({
      accepted: true, isBin: false, effectiveAmount: 160000,
    });
    expect(validateManualBid({ state, amount: 159999 })).toEqual({
      accepted: false, reason: 'BID_TOO_LOW',
    });
  });

  it('melewati anti-typo cap', () => {
    const state = makeState({ currentHighestBid: 150000, binPrice: 5000000, antiTypoCapMultiplier: 10 });
    expect(validateManualBid({ state, amount: 1000000 })).toEqual({
      accepted: true, isBin: false, effectiveAmount: 1000000,
    });
  });

  it('BIN saat amount >= binPrice (sebelum cek minimum), effectiveAmount = binPrice', () => {
    expect(validateManualBid({ state: makeState(), amount: 500000 })).toEqual({
      accepted: true, isBin: true, effectiveAmount: 500000,
    });
    expect(validateManualBid({ state: makeState(), amount: 900000 })).toEqual({
      accepted: true, isBin: true, effectiveAmount: 500000,
    });
    // Tanpa BIN (binPrice null), nominal yang sama bukan BIN dan tetap diterima.
    expect(validateManualBid({ state: makeState({ binPrice: null }), amount: 500000 })).toEqual({
      accepted: true, isBin: false, effectiveAmount: 500000,
    });
  });

  it('tanpa BIN dan tanpa cap, nominal besar diterima', () => {
    const state = makeState({ binPrice: null, antiTypoCapMultiplier: 10 });
    expect(validateManualBid({ state, amount: 1000000 })).toEqual({
      accepted: true, isBin: false, effectiveAmount: 1000000,
    });
  });

  it.each([0, -1, 1.5, NaN, Infinity, '100000', null, undefined, Number.MAX_SAFE_INTEGER + 1])(
    'amount tidak valid (%s) → INVALID_FORMAT',
    (amount) => {
      expect(validateManualBid({ state: makeState(), amount })).toEqual({
        accepted: false, reason: 'INVALID_FORMAT',
      });
    },
  );

  it('status selain LIVE → AUCTION_NOT_LIVE (diperiksa sebelum amount)', () => {
    for (const status of ['IDLE', 'PAUSED', 'SOLD', 'CANCELLED']) {
      expect(validateManualBid({ state: makeState({ status }), amount: 0 })).toEqual({
        accepted: false, reason: 'AUCTION_NOT_LIVE',
      });
    }
    expect(validateManualBid({ state: null, amount: 100000 })).toEqual({
      accepted: false, reason: 'AUCTION_NOT_LIVE',
    });
  });
});
