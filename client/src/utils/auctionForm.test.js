import { describe, expect, it } from 'vitest';
import {
  buildManualBidPayload,
  buildStartPayload,
  DEFAULT_AUCTION_FORM,
} from './auctionForm';

function validForm(overrides = {}) {
  return { ...DEFAULT_AUCTION_FORM, itemName: 'Keyboard Custom', ...overrides };
}

describe('buildStartPayload', () => {
  it('membentuk payload auction:start lengkap dengan default pengaturan lanjutan', () => {
    const result = buildStartPayload(validForm());
    expect(result).toEqual({
      ok: true,
      payload: {
        itemName: 'Keyboard Custom',
        itemDisplayMode: 'text',
        itemImageUrl: null,
        openBid: 100000,
        bidIncrement: 10000,
        durationSeconds: 180,
        binPrice: null,
        allowPlainNumber: true,
        plainNumberMultiplier: 1000,
        antiTypoCapMultiplier: 10,
        antiSnipeThresholdSec: 10,
        antiSnipeExtendSec: 15,
      },
    });
  });

  it('memangkas nama barang dan mengonversi input string menjadi integer', () => {
    const result = buildStartPayload(
      validForm({
        itemName: '  Headset Gaming  ',
        openBid: '50000',
        bidIncrement: '5000',
        durationSeconds: '60',
        binPrice: '250000',
        allowPlainNumber: false,
        plainNumberMultiplier: '1',
        antiTypoCapMultiplier: '0',
        antiSnipeThresholdSec: '0',
        antiSnipeExtendSec: '0',
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.payload).toMatchObject({
      itemName: 'Headset Gaming',
      openBid: 50000,
      bidIncrement: 5000,
      durationSeconds: 60,
      binPrice: 250000,
      allowPlainNumber: false,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 0,
      antiSnipeThresholdSec: 0,
      antiSnipeExtendSec: 0,
    });
  });

  it('menolak nama barang kosong atau lebih dari 120 karakter', () => {
    expect(buildStartPayload(validForm({ itemName: '   ' }))).toEqual({
      ok: false,
      error: 'Nama barang wajib diisi',
    });
    expect(buildStartPayload(validForm({ itemName: 'x'.repeat(121) }))).toEqual({
      ok: false,
      error: 'Nama barang maksimal 120 karakter',
    });
    expect(buildStartPayload(validForm({ itemName: 'x'.repeat(120) })).ok).toBe(true);
  });

  it.each([
    ['openBid', '', 'Open bid wajib diisi'],
    ['openBid', '0', 'Open bid harus di antara 1 dan 9007199254740991'],
    ['openBid', '1.5', 'Open bid harus bilangan bulat'],
    ['openBid', '-5', 'Open bid harus bilangan bulat'],
    ['bidIncrement', '0', 'Bid increment harus di antara 1 dan 9007199254740991'],
    ['durationSeconds', '0', 'Durasi timer harus di antara 1 dan 86400'],
    ['durationSeconds', '86401', 'Durasi timer harus di antara 1 dan 86400'],
    ['antiTypoCapMultiplier', '-1', 'Anti-typo cap multiplier harus bilangan bulat'],
    ['antiSnipeThresholdSec', 'abc', 'Ambang anti-sniping harus bilangan bulat'],
    ['antiSnipeExtendSec', '', 'Perpanjangan anti-sniping wajib diisi'],
  ])('menolak field %s dengan nilai %j', (field, value, error) => {
    expect(buildStartPayload(validForm({ [field]: value }))).toEqual({ ok: false, error });
  });

  it('memvalidasi BIN: opsional, integer, dan harus lebih besar dari open bid', () => {
    expect(buildStartPayload(validForm({ binPrice: '' })).payload.binPrice).toBeNull();
    expect(buildStartPayload(validForm({ binPrice: '   ' })).payload.binPrice).toBeNull();
    expect(buildStartPayload(validForm({ binPrice: '100000' }))).toEqual({
      ok: false,
      error: 'Harga BIN harus lebih besar dari open bid',
    });
    expect(buildStartPayload(validForm({ binPrice: '99999' }))).toEqual({
      ok: false,
      error: 'Harga BIN harus lebih besar dari open bid',
    });
    expect(buildStartPayload(validForm({ binPrice: 'abc' }))).toEqual({
      ok: false,
      error: 'Harga BIN harus bilangan bulat',
    });
    expect(buildStartPayload(validForm({ binPrice: '100001' })).payload.binPrice).toBe(100001);
  });

  it('menolak multiplier selain 1/1000 dan allowPlainNumber non-boolean', () => {
    expect(buildStartPayload(validForm({ plainNumberMultiplier: '500' }))).toEqual({
      ok: false,
      error: 'Multiplier angka polos harus 1 atau 1000',
    });
    expect(buildStartPayload(validForm({ allowPlainNumber: 'ya' }))).toEqual({
      ok: false,
      error: 'Pengaturan angka polos tidak valid',
    });
  });

  it('memvalidasi itemDisplayMode dan itemImageUrl dengan aturan URL media ketat', () => {
    expect(
      buildStartPayload(
        validForm({
          itemDisplayMode: 'image_text',
          itemImageUrl: 'https://cdn.example.com/item.webp',
        }),
      ),
    ).toMatchObject({
      ok: true,
      payload: {
        itemDisplayMode: 'image_text',
        itemImageUrl: 'https://cdn.example.com/item.webp',
      },
    });

    expect(
      buildStartPayload(
        validForm({
          itemDisplayMode: 'image_only',
          itemImageUrl: '/uploads/item-1.png',
        }),
      ),
    ).toMatchObject({
      ok: true,
      payload: {
        itemDisplayMode: 'image_only',
        itemImageUrl: '/uploads/item-1.png',
      },
    });

    expect(
      buildStartPayload(validForm({ itemDisplayMode: 'image_text', itemImageUrl: '' })).ok,
    ).toBe(false);
    expect(
      buildStartPayload(validForm({ itemDisplayMode: 'image_only', itemImageUrl: '   ' })).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: 'javascript:alert(1)' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'text', itemImageUrl: 'javascript:alert(1)' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: 'data:image/png;base64,abc' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: '/uploads/%2e%2e/secret.png' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: 'file:///etc/passwd' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: '/uploads/foo\\bar.png' }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: `/uploads/${'a'.repeat(1000)}.png` }),
      ).ok,
    ).toBe(false);
    expect(
      buildStartPayload(
        validForm({ itemDisplayMode: 'image_text', itemImageUrl: '/uploads/bad\u0007.png' }),
      ).ok,
    ).toBe(false);
  });
});

describe('buildManualBidPayload', () => {
  it('membentuk payload manual bid dengan username opsional', () => {
    expect(
      buildManualBidPayload({ displayName: '  Budi Santoso ', amount: '150000' }),
    ).toEqual({
      ok: true,
      payload: { displayName: 'Budi Santoso', amount: 150000 },
    });
    expect(
      buildManualBidPayload({
        displayName: 'Budi Santoso',
        username: '  budi_s  ',
        amount: '150000',
      }),
    ).toEqual({
      ok: true,
      payload: { displayName: 'Budi Santoso', amount: 150000, username: 'budi_s' },
    });
  });

  it('menolak nama kosong dan nominal tidak valid', () => {
    expect(buildManualBidPayload({ displayName: ' ', amount: '1000' })).toEqual({
      ok: false,
      error: 'Nama penawar wajib diisi',
    });
    expect(buildManualBidPayload({ displayName: 'Budi', amount: '' })).toEqual({
      ok: false,
      error: 'Nominal bid wajib diisi',
    });
    expect(buildManualBidPayload({ displayName: 'Budi', amount: '0' })).toEqual({
      ok: false,
      error: 'Nominal bid harus di antara 1 dan 9007199254740991',
    });
    expect(buildManualBidPayload({ displayName: 'Budi', amount: '12.5' })).toEqual({
      ok: false,
      error: 'Nominal bid harus bilangan bulat',
    });
  });
});
