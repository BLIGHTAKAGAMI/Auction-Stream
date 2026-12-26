import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Overlay from './Overlay';
import { EMPTY_AUCTION_STATE } from '../utils/constants';

const mockSocket = vi.hoisted(() => ({ role: null, options: null, result: null }));

vi.mock('../hooks/useSocket', () => ({
  default: (role, options) => {
    mockSocket.role = role;
    mockSocket.options = options;
    return mockSocket.result;
  },
}));

vi.mock('../utils/sound', () => ({
  playSound: vi.fn(),
}));

import { playSound } from '../utils/sound';

function makeState(overrides = {}) {
  return {
    ...EMPTY_AUCTION_STATE,
    auctionId: 12,
    status: 'LIVE',
    itemName: 'Mechanical Keyboard Custom 65%',
    openBid: 100000,
    bidIncrement: 10000,
    binPrice: 500000,
    durationSeconds: 180,
    antiSnipeThresholdSec: 10,
    antiSnipeExtendSec: 15,
    currentHighestBid: 150000,
    minNextBid: 160000,
    highestBidder: {
      username: 'budi_santoso',
      displayName: 'Budi Santoso',
      platform: 'tiktok',
    },
    topBidders: [
      { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok', amount: 150000 },
      { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube', amount: 140000 },
      { username: 'citra_tw', displayName: 'Citra', platform: 'twitch', amount: 130000 },
    ],
    remainingSeconds: 42,
    startedAt: 1000,
    ...overrides,
  };
}

function renderOverlay({ state = makeState(), remainingSeconds = state.remainingSeconds ?? 0 } = {}) {
  mockSocket.result = { state, remainingSeconds };
  const utils = render(<Overlay />);
  const update = (next = {}) => {
    const nextState = next.state ?? mockSocket.result.state;
    const nextRemaining =
      next.remainingSeconds !== undefined
        ? next.remainingSeconds
        : nextState.remainingSeconds ?? mockSocket.result.remainingSeconds;
    mockSocket.result = { state: nextState, remainingSeconds: nextRemaining };
    utils.rerender(<Overlay />);
  };
  const handlers = () => mockSocket.options.handlers;
  return { ...utils, update, handlers };
}

beforeEach(() => {
  mockSocket.role = null;
  mockSocket.options = null;
  mockSocket.result = null;
  playSound.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Overlay — mode & snapshot', () => {
  it('memakai role overlay, root transparan, dan bersih saat IDLE/CANCELLED', () => {
    const { update, unmount } = renderOverlay({
      state: makeState({ status: 'IDLE', itemName: null }),
      remainingSeconds: 0,
    });

    expect(mockSocket.role).toBe('overlay');
    const root = screen.getByTestId('overlay-root');
    expect(root).toHaveAttribute('data-overlay-state', 'hidden');
    expect(root).toHaveClass('overlay-root');
    expect(screen.queryByText('Mechanical Keyboard Custom 65%')).not.toBeInTheDocument();
    expect(document.documentElement).toHaveClass('overlay-mode');
    expect(document.body).toHaveClass('overlay-mode');

    // Server tetap menyertakan itemName pada snapshot CANCELLED; Overlay wajib tetap bersih.
    update({
      state: makeState({ status: 'CANCELLED', itemName: 'Mechanical Keyboard Custom 65%' }),
      remainingSeconds: 0,
    });
    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'hidden');
    expect(screen.queryByText('Mechanical Keyboard Custom 65%')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Status lelang' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('overlay-sold-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confetti-layer')).not.toBeInTheDocument();

    unmount();
    expect(document.documentElement).not.toHaveClass('overlay-mode');
    expect(document.body).not.toHaveClass('overlay-mode');
  });

  it('menampilkan item, harga, penawar + badge, timer, dan Top 3 saat LIVE', () => {
    renderOverlay();

    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'live');
    expect(screen.getByText('Mechanical Keyboard Custom 65%')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-price')).toHaveTextContent('Rp 150.000');
    const mainCard = screen.getByRole('region', { name: 'Status lelang' });
    expect(within(mainCard).getByText('Budi Santoso')).toBeInTheDocument();
    expect(within(mainCard).getByText('@budi_santoso')).toBeInTheDocument();
    expect(within(mainCard).getByText('TikTok')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-timer')).toHaveTextContent('00:42');
    expect(screen.getByTestId('overlay-timer')).not.toHaveClass('overlay-timer-danger');

    const leaderboard = screen.getByTestId('overlay-leaderboard');
    expect(leaderboard).toHaveTextContent('Budi Santoso');
    expect(leaderboard).toHaveTextContent('Andi YT');
    expect(leaderboard).toHaveTextContent('Citra');
    expect(leaderboard).toHaveTextContent('Rp 140.000');
    expect(playSound).not.toHaveBeenCalled();
  });

  it('menampilkan harga pembuka & empty state saat LIVE belum ada bid', () => {
    renderOverlay({
      state: makeState({
        currentHighestBid: null,
        highestBidder: null,
        topBidders: [],
        minNextBid: 100000,
      }),
      remainingSeconds: 180,
    });

    expect(screen.getByTestId('overlay-price')).toHaveTextContent('Rp 100.000');
    expect(screen.getByText('Belum ada bid — harga pembuka')).toBeInTheDocument();
    expect(screen.getAllByText('Belum ada penawar').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('overlay-timer')).toHaveTextContent('03:00');
  });

  it('timer merah berkedip saat LIVE di bawah ambang, tetapi tidak saat PAUSED', () => {
    const { update } = renderOverlay({ remainingSeconds: 8 });
    const timer = screen.getByTestId('overlay-timer');
    expect(timer).toHaveClass('overlay-timer-danger');
    expect(timer).toHaveTextContent('00:08');
    expect(timer).toHaveTextContent('ANTI-SNIPE');

    update({ state: makeState({ status: 'PAUSED' }), remainingSeconds: 8 });
    const pausedTimer = screen.getByTestId('overlay-timer');
    expect(pausedTimer).not.toHaveClass('overlay-timer-danger');
    expect(pausedTimer).toHaveTextContent('DIBEKUKAN');
    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'paused');
    expect(screen.getByText('JEDA')).toBeInTheDocument();
  });

  it('tidak menandai timer danger bila anti-sniping nonaktif (threshold 0)', () => {
    renderOverlay({
      state: makeState({ antiSnipeThresholdSec: 0 }),
      remainingSeconds: 3,
    });
    expect(screen.getByTestId('overlay-timer')).not.toHaveClass('overlay-timer-danger');
  });

  it('pulih dari snapshot SOLD saat reconnect tanpa menunggu event auction:sold', () => {
    renderOverlay({
      state: makeState({
        status: 'SOLD',
        currentHighestBid: 500000,
        remainingSeconds: 0,
        endedAt: 2000,
      }),
      remainingSeconds: 0,
    });

    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'sold');
    expect(screen.getByTestId('overlay-sold-card')).toBeInTheDocument();
    expect(screen.getByText('TERJUAL')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-sold-price')).toHaveTextContent('Rp 500.000');
    expect(screen.getByText('Budi Santoso')).toBeInTheDocument();
    expect(screen.getByTestId('confetti-layer')).toBeInTheDocument();
    expect(screen.getByText('Lelang selesai')).toBeInTheDocument();
    expect(playSound).not.toHaveBeenCalled();
  });
});

describe('Overlay — animasi, SFX, dan event real-time', () => {
  it('bid:accepted memicu animasi harga naik, toast, dan SFX bid', () => {
    vi.useFakeTimers();
    const { handlers } = renderOverlay();
    const priceBefore = screen.getByTestId('overlay-price');
    expect(priceBefore).not.toHaveClass('overlay-price-pop');

    act(() => {
      handlers().onBidAccepted({
        auctionId: 12,
        bid: {
          id: 5,
          platform: 'youtube',
          username: 'andi_yt',
          displayName: 'Andi YT',
          amount: 160000,
          rawMessage: '!bid 160k',
          serverTimestamp: 5000,
        },
        isBin: false,
        currentHighestBid: 160000,
        remainingSeconds: 41,
      });
    });

    const priceAfter = screen.getByTestId('overlay-price');
    expect(priceAfter).not.toBe(priceBefore);
    expect(priceAfter).toHaveClass('overlay-price-pop');
    expect(screen.getByTestId('overlay-bid-toast')).toHaveTextContent('BID MASUK');
    expect(screen.getByTestId('overlay-bid-toast')).toHaveTextContent('+ Rp 160.000');
    expect(screen.getByTestId('overlay-bid-toast')).toHaveTextContent('Andi YT');
    expect(playSound).toHaveBeenCalledWith('bid');

    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(screen.queryByTestId('overlay-bid-toast')).not.toBeInTheDocument();
  });

  it('bid BIN tidak memutar SFX bid dan tidak menampilkan toast', () => {
    const { handlers } = renderOverlay();
    act(() => {
      handlers().onBidAccepted({
        auctionId: 12,
        bid: {
          id: 6,
          platform: 'tiktok',
          username: 'budi_santoso',
          displayName: 'Budi Santoso',
          amount: 500000,
          rawMessage: 'BIN',
          serverTimestamp: 6000,
        },
        isBin: true,
        currentHighestBid: 500000,
        remainingSeconds: 0,
      });
    });
    expect(playSound).not.toHaveBeenCalled();
    expect(screen.queryByTestId('overlay-bid-toast')).not.toBeInTheDocument();
    expect(screen.getByTestId('overlay-price')).toHaveClass('overlay-price-pop');
  });

  it('timer:extended menampilkan indikator anti-sniping dan SFX extend lalu hilang', () => {
    vi.useFakeTimers();
    const { handlers } = renderOverlay();
    act(() => {
      handlers().onTimerExtended({
        auctionId: 12,
        addedSeconds: 15,
        remainingSeconds: 23,
        lastExtendedAt: 7000,
      });
    });

    const indicator = screen.getByTestId('overlay-extend-indicator');
    expect(indicator).toHaveTextContent('ANTI-SNIPING +15 DETIK');
    expect(playSound).toHaveBeenCalledWith('extend');

    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(screen.queryByTestId('overlay-extend-indicator')).not.toBeInTheDocument();
  });

  it('auction:sold memutar SFX sold, dan FALLBACK memutar ulang perayaan', () => {
    const { update, handlers } = renderOverlay();
    update({
      state: makeState({
        status: 'SOLD',
        currentHighestBid: 500000,
        remainingSeconds: 0,
        endedAt: 2000,
      }),
      remainingSeconds: 0,
    });

    act(() => {
      handlers().onAuctionSold({
        auctionId: 12,
        itemName: 'Mechanical Keyboard Custom 65%',
        winner: { username: 'budi_santoso', displayName: 'Budi Santoso', platform: 'tiktok' },
        finalPrice: 500000,
        reason: 'TIMER',
        endedAt: 2000,
      });
    });

    expect(playSound).toHaveBeenCalledWith('sold');
    expect(screen.getByTestId('overlay-sold-card')).toHaveTextContent('TERJUAL');
    expect(screen.getByTestId('overlay-sold-card')).toHaveTextContent(
      'Waktu habis — penawar tertinggi menang',
    );
    const firstCard = screen.getByTestId('overlay-sold-card');
    const firstConfetti = screen.getByTestId('confetti-layer');

    act(() => {
      handlers().onAuctionSold({
        auctionId: 12,
        itemName: 'Mechanical Keyboard Custom 65%',
        winner: { username: 'andi_yt', displayName: 'Andi YT', platform: 'youtube' },
        finalPrice: 140000,
        reason: 'FALLBACK',
        endedAt: 3000,
      });
    });

    expect(playSound).toHaveBeenCalledTimes(2);
    expect(playSound).toHaveBeenLastCalledWith('sold');
    expect(screen.getByTestId('overlay-sold-card')).toHaveTextContent('PEMENANG PENGGANTI');
    expect(screen.getByTestId('overlay-sold-card')).toHaveTextContent(
      'Pemenang pengganti (fallback)',
    );
    expect(screen.getByTestId('overlay-sold-card')).not.toBe(firstCard);
    expect(screen.getByTestId('confetti-layer')).not.toBe(firstConfetti);
  });

  it('auction:cancelled membersihkan layar pemenang dan kembali transparan', () => {
    const { update, handlers } = renderOverlay({
      state: makeState({ status: 'SOLD', currentHighestBid: 500000 }),
      remainingSeconds: 0,
    });
    expect(screen.getByTestId('overlay-sold-card')).toBeInTheDocument();

    update({ state: makeState({ status: 'CANCELLED', itemName: null }), remainingSeconds: 0 });
    act(() => handlers().onAuctionCancelled({ auctionId: 12, reason: 'FALLBACK_EXHAUSTED' }));

    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'hidden');
    expect(screen.queryByTestId('overlay-sold-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confetti-layer')).not.toBeInTheDocument();
  });

  it('lelang baru (LIVE) membersihkan sisa perayaan SOLD', () => {
    const { update } = renderOverlay({
      state: makeState({ status: 'SOLD', currentHighestBid: 500000 }),
      remainingSeconds: 0,
    });
    expect(screen.getByTestId('overlay-sold-card')).toBeInTheDocument();

    update({
      state: makeState({
        auctionId: 13,
        status: 'LIVE',
        itemName: 'Item Baru',
        currentHighestBid: null,
        highestBidder: null,
        topBidders: [],
        remainingSeconds: 60,
      }),
      remainingSeconds: 60,
    });

    expect(screen.getByTestId('overlay-root')).toHaveAttribute('data-overlay-state', 'live');
    expect(screen.queryByTestId('overlay-sold-card')).not.toBeInTheDocument();
    expect(screen.getByText('Item Baru')).toBeInTheDocument();
  });
});
