import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_STATUS_LABELS,
  END_REASON_LABELS,
  formatAmountWithCurrency,
  formatClockTime,
  formatDateTime,
  formatNumberWithSeparator,
  formatRupiah,
  formatTimer,
  getAuctionStatusLabel,
  getConnectorStatusLabel,
  getEndReasonLabel,
  getPlatformLabel,
  getRejectionReasonLabel,
  REJECTION_REASON_LABELS,
  STATUS_LABELS,
} from './format';

describe('formatRupiah', () => {
  it('memformat nominal rupiah dengan pemisah ribuan titik', () => {
    expect(formatRupiah(0)).toBe('Rp 0');
    expect(formatRupiah(150000)).toBe('Rp 150.000');
    expect(formatRupiah(1250000)).toBe('Rp 1.250.000');
    expect(formatRupiah(999)).toBe('Rp 999');
  });

  it('membulatkan desimal dan menangani angka negatif', () => {
    expect(formatRupiah(1500.6)).toBe('Rp 1.501');
    expect(formatRupiah(-25000)).toBe('-Rp 25.000');
  });

  it('mengembalikan fallback untuk null/undefined/tidak valid', () => {
    expect(formatRupiah(null)).toBe('—');
    expect(formatRupiah(undefined)).toBe('—');
    expect(formatRupiah('')).toBe('—');
    expect(formatRupiah('abc')).toBe('—');
    expect(formatRupiah(Number.NaN)).toBe('—');
    expect(formatRupiah(null, { fallback: 'Tidak aktif' })).toBe('Tidak aktif');
  });

  it('menerima string angka dari API', () => {
    expect(formatRupiah('50000')).toBe('Rp 50.000');
  });
});

describe('formatNumberWithSeparator & formatAmountWithCurrency', () => {
  it('memformat angka dengan pemisah ribuan titik atau koma', () => {
    expect(formatNumberWithSeparator(150000, '.')).toBe('150.000');
    expect(formatNumberWithSeparator(150000, ',')).toBe('150,000');
    expect(formatNumberWithSeparator(-25000, ',')).toBe('-25,000');
    expect(formatNumberWithSeparator(null)).toBe('—');
  });

  it('memformat nominal sesuai konfigurasi mata uang prefix/suffix/emoji/image', () => {
    expect(
      formatAmountWithCurrency(150000, {
        type: 'text',
        value: 'Pts',
        position: 'suffix',
        thousandSeparator: ',',
      }),
    ).toBe('150,000 Pts');
    expect(
      formatAmountWithCurrency(150000, {
        type: 'emoji',
        value: '💎',
        position: 'prefix',
        thousandSeparator: '.',
      }),
    ).toBe('💎 150.000');
    expect(
      formatAmountWithCurrency(-150000, {
        type: 'emoji',
        value: '🪙',
        position: 'suffix',
        thousandSeparator: '.',
      }),
    ).toBe('-150.000 🪙');
    expect(
      formatAmountWithCurrency(150000, {
        type: 'image',
        value: '/uploads/logo.png',
        position: 'prefix',
        thousandSeparator: '.',
      }),
    ).toBe('¤ 150.000');
    expect(formatAmountWithCurrency(undefined, undefined, { fallback: 'N/A' })).toBe('N/A');
  });
});

describe('formatTimer', () => {
  it('memformat MM:SS untuk durasi di bawah satu jam', () => {
    expect(formatTimer(0)).toBe('00:00');
    expect(formatTimer(5)).toBe('00:05');
    expect(formatTimer(42)).toBe('00:42');
    expect(formatTimer(180)).toBe('03:00');
    expect(formatTimer(3599)).toBe('59:59');
  });

  it('memformat HH:MM:SS untuk durasi satu jam atau lebih', () => {
    expect(formatTimer(3600)).toBe('01:00:00');
    expect(formatTimer(86400)).toBe('24:00:00');
    expect(formatTimer(3661)).toBe('01:01:01');
  });

  it('menangani nilai negatif, desimal, dan tidak valid', () => {
    expect(formatTimer(-5)).toBe('00:00');
    expect(formatTimer(12.9)).toBe('00:12');
    expect(formatTimer(null)).toBe('00:00');
    expect(formatTimer('abc')).toBe('00:00');
  });
});

describe('format waktu lokal', () => {
  it('formatClockTime menghasilkan HH:mm:ss', () => {
    const timestamp = new Date(2026, 11, 23, 21, 5, 9).getTime();
    expect(formatClockTime(timestamp)).toBe('21:05:09');
    expect(formatClockTime(null)).toBe('—');
    expect(formatClockTime('bukan angka')).toBe('—');
  });

  it('formatDateTime menghasilkan tanggal Indonesia', () => {
    const timestamp = new Date(2026, 11, 23, 21, 5, 9).getTime();
    expect(formatDateTime(timestamp)).toBe('23 Des 2026, 21.05');
    expect(formatDateTime(new Date(2026, 0, 2, 4, 7).getTime())).toBe('02 Jan 2026, 04.07');
    expect(formatDateTime(null)).toBe('—');
  });
});

describe('label domain', () => {
  it('mengembalikan label penolakan yang dikenal', () => {
    for (const [code, label] of Object.entries(REJECTION_REASON_LABELS)) {
      expect(getRejectionReasonLabel(code)).toBe(label);
    }
    expect(getRejectionReasonLabel('BID_TOO_LOW')).toBe('Nominal di bawah minimum');
    expect(getRejectionReasonLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(getRejectionReasonLabel(null)).toBe('Ditolak');
  });

  it('mengembalikan label status, alasan selesai, dan platform', () => {
    for (const [code, label] of Object.entries(STATUS_LABELS)) {
      expect(getAuctionStatusLabel(code)).toBe(label);
    }
    for (const [code, label] of Object.entries(END_REASON_LABELS)) {
      expect(getEndReasonLabel(code)).toBe(label);
    }
    expect(getEndReasonLabel(null)).toBe('—');
    expect(getPlatformLabel('youtube')).toBe('YouTube');
    expect(getPlatformLabel('manual')).toBe('Manual');
    expect(getPlatformLabel('lainnya')).toBe('lainnya');
  });

  it('mengembalikan label status konektor dengan fallback Disconnected', () => {
    for (const [code, label] of Object.entries(CONNECTOR_STATUS_LABELS)) {
      expect(getConnectorStatusLabel(code)).toBe(label);
    }
    expect(getConnectorStatusLabel('CONNECTED')).toBe('Connected');
    expect(getConnectorStatusLabel('CONNECTING')).toBe('Connecting');
    expect(getConnectorStatusLabel('DISCONNECTED')).toBe('Disconnected');
    expect(getConnectorStatusLabel('ERROR')).toBe('Error');
    expect(getConnectorStatusLabel('APAPUN')).toBe('Disconnected');
    expect(getConnectorStatusLabel(undefined)).toBe('Disconnected');
  });
});
