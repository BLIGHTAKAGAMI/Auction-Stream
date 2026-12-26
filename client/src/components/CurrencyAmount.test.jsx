import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CurrencyAmount from './CurrencyAmount';
import { SettingsProvider } from '../context/SettingsContext';

describe('CurrencyAmount', () => {
  it('merender simbol teks prefix dengan pemisah ribuan titik', () => {
    render(
      <CurrencyAmount
        amount={150000}
        currency={{ type: 'text', value: 'Rp', position: 'prefix', thousandSeparator: '.' }}
      />,
    );
    expect(screen.getByText('Rp 150.000')).toBeInTheDocument();
  });

  it('merender simbol teks suffix dengan pemisah ribuan koma', () => {
    render(
      <CurrencyAmount
        amount={150000}
        currency={{ type: 'text', value: 'Pts', position: 'suffix', thousandSeparator: ',' }}
      />,
    );
    expect(screen.getByText('150,000 Pts')).toBeInTheDocument();
  });

  it('merender simbol emoji prefix dan suffix serta angka negatif', () => {
    const { rerender } = render(
      <CurrencyAmount
        amount={150000}
        currency={{ type: 'emoji', value: '💎', position: 'prefix', thousandSeparator: '.' }}
      />,
    );
    expect(screen.getByText('💎 150.000')).toBeInTheDocument();

    rerender(
      <CurrencyAmount
        amount={-25000}
        currency={{ type: 'emoji', value: '🪙', position: 'suffix', thousandSeparator: '.' }}
      />,
    );
    expect(screen.getByText('-25.000 🪙')).toBeInTheDocument();
  });

  it('merender gambar logo mata uang yang valid dan membaca currency dari SettingsContext', () => {
    render(
      <SettingsProvider
        initialSettings={{
          language: 'en',
          currency: {
            type: 'image',
            value: '/uploads/coin-logo.png',
            position: 'prefix',
            thousandSeparator: '.',
          },
          overlay: { position: 'bottom', compact: false },
        }}
      >
        <CurrencyAmount amount={150000} />
      </SettingsProvider>,
    );

    const img = document.querySelector('img');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', '/uploads/coin-logo.png');
    expect(screen.getByText(/150\.000/)).toBeInTheDocument();
  });

  it('falls back to ¤ text symbol when currency logo image fails to load', () => {
    const { container } = render(
      <CurrencyAmount
        amount={150000}
        currency={{
          type: 'image',
          value: 'https://example.com/broken.png',
          position: 'prefix',
          thousandSeparator: '.',
        }}
      />,
    );

    const img = container.querySelector('img');
    expect(img).toBeInTheDocument();
    fireEvent.error(img);

    expect(container.querySelector('img')).not.toBeInTheDocument();
    expect(screen.getByText('¤ 150.000')).toBeInTheDocument();
  });

  it('mereset fallback gambar saat currency.value berubah ke URL baru', () => {
    const { container, rerender } = render(
      <CurrencyAmount
        amount={150000}
        currency={{
          type: 'image',
          value: 'https://example.com/broken.png',
          position: 'prefix',
          thousandSeparator: '.',
        }}
      />,
    );

    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img')).not.toBeInTheDocument();

    rerender(
      <CurrencyAmount
        amount={150000}
        currency={{
          type: 'image',
          value: 'https://example.com/working.png',
          position: 'prefix',
          thousandSeparator: '.',
        }}
      />,
    );

    const nextImg = container.querySelector('img');
    expect(nextImg).toBeInTheDocument();
    expect(nextImg).toHaveAttribute('src', 'https://example.com/working.png');
  });

  it('jatuh ke fallback ¤ saat URL gambar tidak aman dan fallback teks untuk amount kosong', () => {
    const { container, rerender } = render(
      <CurrencyAmount
        amount={150000}
        currency={{
          type: 'image',
          value: 'javascript:alert(1)',
          position: 'prefix',
          thousandSeparator: '.',
        }}
      />,
    );
    expect(container.querySelector('img')).not.toBeInTheDocument();
    expect(screen.getByText('¤ 150.000')).toBeInTheDocument();

    rerender(<CurrencyAmount amount={null} fallback="Tidak aktif" />);
    expect(screen.getByText('Tidak aktif')).toBeInTheDocument();
  });
});
