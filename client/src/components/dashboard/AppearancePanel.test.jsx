import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppearancePanel from './AppearancePanel';
import { SettingsProvider } from '../../context/SettingsContext';
import { DEFAULT_SETTINGS } from '../../utils/constants';

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => data,
  };
}

function makeSettings(overrides = {}) {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
    currency: {
      ...DEFAULT_SETTINGS.currency,
      ...(overrides.currency ?? {}),
    },
    overlay: {
      ...DEFAULT_SETTINGS.overlay,
      ...(overrides.overlay ?? {}),
    },
  };
}

function renderPanel({
  settings = makeSettings(),
  emitAction = vi.fn().mockResolvedValue({ ok: true }),
  connected = true,
  hostKey = 'secret-host-key',
  withProvider = false,
} = {}) {
  const ui = (
    <AppearancePanel
      settings={settings}
      emitAction={emitAction}
      connected={connected}
      hostKey={hostKey}
    />
  );

  const utils = render(
    withProvider ? (
      <SettingsProvider initialSettings={settings} initialHostKey={hostKey}>
        {ui}
      </SettingsProvider>
    ) : (
      ui
    ),
  );

  return { ...utils, emitAction };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AppearancePanel', () => {
  it('switches currency type to emoji, clicks preset 💎, and emits settings:update on Apply', async () => {
    const { emitAction } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: /Emoji/i }));
    fireEvent.click(screen.getByRole('button', { name: '💎' }));

    expect(screen.getByTestId('currency-preview')).toHaveTextContent('💎 150.000');

    fireEvent.click(screen.getByRole('button', { name: 'Simpan Pengaturan' }));

    await waitFor(() => {
      expect(emitAction).toHaveBeenCalledWith('settings:update', {
        currency: {
          type: 'emoji',
          value: '💎',
          position: 'prefix',
          thousandSeparator: '.',
        },
      });
    });
  });

  it('switches language to en and emits settings:update immediately', async () => {
    const { emitAction } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'EN' }));

    await waitFor(() => {
      expect(emitAction).toHaveBeenCalledWith('settings:update', {
        language: 'en',
      });
    });
  });

  it('uploads PNG logo to POST /api/uploads with x-host-key and updates currency.value', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          url: '/uploads/currency/coin-logo.png',
          mimeType: 'image/png',
          size: 128,
        },
        { ok: true, status: 201 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { emitAction } = renderPanel({ hostKey: 'my-secret-key' });

    fireEvent.click(screen.getByRole('button', { name: /Logo Gambar/i }));

    const fileInput = screen.getByLabelText('Upload Gambar');
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'coin.png', {
      type: 'image/png',
    });

    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/uploads');
    expect(options.method).toBe('POST');
    expect(options.headers).toEqual({ 'x-host-key': 'my-secret-key' });
    expect(options.body).toBeInstanceOf(FormData);
    expect(options.body.get('kind')).toBe('currency');
    expect(options.body.get('file')).toBe(pngFile);

    const valueInput = screen.getByLabelText('Simbol / URL Mata Uang');
    await waitFor(() => {
      expect(valueInput).toHaveValue('/uploads/currency/coin-logo.png');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Simpan Pengaturan' }));

    await waitFor(() => {
      expect(emitAction).toHaveBeenCalledWith('settings:update', {
        currency: {
          type: 'image',
          value: '/uploads/currency/coin-logo.png',
          position: 'prefix',
          thousandSeparator: '.',
        },
      });
    });
  });

  it('rejects SVG upload client-side without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /Logo Gambar/i }));

    const fileInput = screen.getByLabelText('Upload Gambar');
    const svgFile = new File(['<svg></svg>'], 'logo.svg', { type: 'image/svg+xml' });

    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/PNG|JPEG|WebP|GIF|SVG/i);
  });

  it('switches overlay position to top and toggles compact immediately', async () => {
    const { emitAction } = renderPanel();

    fireEvent.change(screen.getByLabelText('Posisi Overlay OBS'), {
      target: { value: 'top' },
    });

    await waitFor(() => {
      expect(emitAction).toHaveBeenCalledWith('settings:update', {
        overlay: { position: 'top' },
      });
    });

    const compactSwitch = screen.getByRole('switch', {
      name: 'Mode Ringkas (Compact)',
    });
    expect(compactSwitch).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(compactSwitch);

    await waitFor(() => {
      expect(emitAction).toHaveBeenCalledWith('settings:update', {
        overlay: { compact: true },
      });
    });
  });
});
