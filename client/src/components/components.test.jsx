import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PlatformBadge from './PlatformBadge';
import StatusBadge from './StatusBadge';
import Leaderboard from './Leaderboard';
import ConfettiEffect, { createConfettiPieces } from './ConfettiEffect';
import { SettingsProvider } from '../context/SettingsContext';
import { DEFAULT_SETTINGS } from '../utils/constants';

describe('PlatformBadge', () => {
  it.each([
    ['youtube', 'YouTube'],
    ['tiktok', 'TikTok'],
    ['twitch', 'Twitch'],
    ['manual', 'Manual'],
  ])('menampilkan label platform %s', (platform, label) => {
    const { container } = render(<PlatformBadge platform={platform} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.querySelector(`[data-platform="${platform}"]`)).toBeInTheDocument();
  });

  it('menangani platform tidak dikenal dan mode tanpa label', () => {
    const { container } = render(<PlatformBadge platform="lainnya" showLabel={false} size="lg" />);
    expect(screen.getByText('lainnya')).toHaveClass('sr-only');
    expect(container.querySelector('[data-platform="lainnya"]')).toBeInTheDocument();
  });
});

describe('StatusBadge', () => {
  it('menampilkan label status sesuai kontrak', () => {
    const { rerender } = render(<StatusBadge status="LIVE" />);
    expect(screen.getByText('Live')).toBeInTheDocument();
    rerender(<StatusBadge status="SOLD" size="sm" />);
    expect(screen.getByText('Terjual')).toBeInTheDocument();
    rerender(<StatusBadge status="CANCELLED" />);
    expect(screen.getByText('Dibatalkan')).toBeInTheDocument();
  });

  it('menerjemahkan label status ke Bahasa Inggris melalui SettingsContext', () => {
    const { rerender } = render(
      <SettingsProvider initialSettings={{ ...DEFAULT_SETTINGS, language: 'en' }}>
        <StatusBadge status="SOLD" />
      </SettingsProvider>,
    );
    expect(screen.getByText('Sold')).toBeInTheDocument();
    rerender(
      <SettingsProvider initialSettings={{ ...DEFAULT_SETTINGS, language: 'en' }}>
        <StatusBadge status="PAUSED" />
      </SettingsProvider>,
    );
    expect(screen.getByText('Paused')).toBeInTheDocument();
  });
});

describe('Leaderboard', () => {
  const bidders = [
    { username: 'budi', displayName: 'Budi', platform: 'tiktok', amount: 150000 },
    { username: 'andi', displayName: 'Andi', platform: 'youtube', amount: 140000 },
    { username: 'citra', displayName: 'Citra', platform: 'twitch', amount: 130000 },
    { username: 'dedi', displayName: 'Dedi', platform: 'manual', amount: 120000 },
  ];

  it('menampilkan empty state saat belum ada penawar', () => {
    render(<Leaderboard bidders={[]} />);
    expect(screen.getByText('Belum ada penawar')).toBeInTheDocument();
  });

  it('menampilkan maksimal 3 penawar, nominal, badge, dan aksi KICK', () => {
    const onKick = vi.fn();
    render(<Leaderboard bidders={bidders} onKick={onKick} canKick />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(screen.getByText('Budi')).toBeInTheDocument();
    expect(screen.getByText('Rp 150.000')).toBeInTheDocument();
    expect(screen.queryByText('Dedi')).not.toBeInTheDocument();

    const kickButtons = screen.getAllByRole('button', { name: 'Kick' });
    expect(kickButtons).toHaveLength(3);
    fireEvent.click(kickButtons[0]);
    expect(onKick).toHaveBeenCalledWith(bidders[0]);
  });

  it('merender nominal dengan CurrencyAmount sesuai mata uang SettingsContext', () => {
    render(
      <SettingsProvider
        initialSettings={{
          ...DEFAULT_SETTINGS,
          language: 'en',
          currency: {
            type: 'emoji',
            value: '💎',
            position: 'suffix',
            thousandSeparator: ',',
          },
        }}
      >
        <Leaderboard bidders={bidders} />
      </SettingsProvider>,
    );
    expect(screen.getByText('150,000 💎')).toBeInTheDocument();
    expect(screen.getByText('140,000 💎')).toBeInTheDocument();
  });

  it('menonaktifkan tombol KICK saat canKick false', () => {
    render(<Leaderboard bidders={bidders} onKick={() => {}} canKick={false} />);
    for (const button of screen.getAllByRole('button', { name: 'Kick' })) {
      expect(button).toBeDisabled();
    }
  });

  it('varian overlay menampilkan baris besar tanpa tombol KICK dan menghormati SettingsContext', () => {
    render(
      <SettingsProvider
        initialSettings={{
          ...DEFAULT_SETTINGS,
          currency: { type: 'text', value: '$', position: 'prefix', thousandSeparator: ',' },
        }}
      >
        <Leaderboard bidders={bidders} variant="overlay" onKick={() => {}} canKick />
      </SettingsProvider>,
    );
    expect(screen.getByTestId('overlay-leaderboard')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Kick' })).not.toBeInTheDocument();
    expect(screen.getByText('@budi')).toBeInTheDocument();
    expect(screen.getByText('$ 150,000')).toBeInTheDocument();
  });

  it('varian overlay menampilkan empty state', () => {
    render(<Leaderboard bidders={[]} variant="overlay" />);
    expect(screen.getByText('Belum ada penawar')).toBeInTheDocument();
  });
});

describe('ConfettiEffect', () => {
  it('createConfettiPieces deterministik dan menghormati batas count', () => {
    const first = createConfettiPieces(20, 5);
    const second = createConfettiPieces(20, 5);
    expect(first).toEqual(second);
    expect(first).toHaveLength(20);
    for (const piece of first) {
      expect(piece.left).toBeGreaterThanOrEqual(0);
      expect(piece.left).toBeLessThanOrEqual(100);
      expect(piece.duration).toBeGreaterThanOrEqual(2.8);
      expect(piece.duration).toBeLessThanOrEqual(5);
      expect(['round', 'rect', 'strip']).toContain(piece.shape);
    }
    expect(createConfettiPieces(999, 1)).toHaveLength(240);
    expect(createConfettiPieces(-5, 1)).toHaveLength(0);
  });

  it('merender layer confetti saat active dan null saat nonaktif', () => {
    const { container, rerender } = render(<ConfettiEffect active count={12} seed={3} />);
    const layer = screen.getByTestId('confetti-layer');
    expect(layer).toBeInTheDocument();
    expect(layer.querySelectorAll('.confetti-piece')).toHaveLength(12);
    expect(layer).toHaveAttribute('aria-hidden', 'true');

    rerender(<ConfettiEffect active={false} count={12} seed={3} />);
    expect(container.querySelector('[data-testid="confetti-layer"]')).not.toBeInTheDocument();
  });
});
