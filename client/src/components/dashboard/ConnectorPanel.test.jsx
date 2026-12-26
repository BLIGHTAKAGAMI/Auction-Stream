import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectorPanel from './ConnectorPanel';

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => data };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const HEALTH_EMPTY = { status: 'ok', connectors: {} };

function stubFetch(handler) {
  const fetchMock = vi.fn((url, options) => {
    if (typeof handler === 'function') return handler(url, options);
    if (url === '/api/health') return Promise.resolve(jsonResponse(HEALTH_EMPTY));
    return Promise.resolve(jsonResponse({ ok: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function connector(platform, overrides = {}) {
  return {
    platform,
    enabled: false,
    status: 'DISCONNECTED',
    targetId: null,
    error: null,
    ...overrides,
  };
}

function renderPanel(props = {}) {
  const emitAction = props.emitAction ?? vi.fn().mockResolvedValue({ ok: true });
  const utils = render(
    <ConnectorPanel
      connectors={props.connectors ?? {}}
      emitAction={emitAction}
      connected={props.connected ?? true}
    />,
  );
  return {
    ...utils,
    emitAction,
    rerenderPanel: (next = {}) =>
      utils.rerender(
        <ConnectorPanel
          connectors={next.connectors ?? props.connectors ?? {}}
          emitAction={next.emitAction ?? emitAction}
          connected={next.connected ?? props.connected ?? true}
        />,
      ),
  };
}

function card(platform) {
  return screen.getByTestId(`connector-card-${platform}`);
}

function switchFor(platform) {
  return screen.getByRole('switch', { name: `Toggle konektor ${platform}` });
}

beforeEach(() => {
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ConnectorPanel — tampilan awal & status', () => {
  it('menampilkan tiga kartu platform dengan status Disconnected, input kosong, dan toggle nonaktif', async () => {
    renderPanel();

    const panel = screen.getByRole('region', { name: 'Konektor' });
    expect(panel).toBeInTheDocument();
    expect(screen.getByTestId('connector-summary')).toHaveTextContent('0/3 Connected');

    for (const platform of ['YouTube', 'TikTok', 'Twitch']) {
      expect(within(panel).getByLabelText(`Target ${platform}`)).toHaveValue('');
      const toggle = screen.getByRole('switch', { name: `Toggle konektor ${platform}` });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(toggle).toBeEnabled();
      expect(toggle).toHaveTextContent('Nonaktif');
    }
    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Disconnected');
    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Disconnected');
    expect(screen.getByTestId('connector-status-twitch')).toHaveTextContent('Disconnected');
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();

    // Petunjuk target YouTube mencakup username/@handle selain Video ID/URL.
    expect(screen.getByLabelText('Target YouTube')).toHaveAttribute(
      'placeholder',
      '@namachannel atau dQw4w9WgXcQ',
    );
    expect(
      within(card('youtube')).getByText(/Username\/@handle YouTube \(tanpa @ juga bisa\)/),
    ).toBeInTheDocument();

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/health'));
  });

  it('menampilkan status dari connector:status (Connected/Connecting/Error) beserta pesan error', async () => {
    const connectors = {
      youtube: connector('youtube', {
        enabled: true,
        status: 'CONNECTED',
        targetId: 'dQw4w9WgXcQ',
      }),
      tiktok: connector('tiktok', {
        enabled: true,
        status: 'CONNECTING',
        targetId: 'budi_store',
      }),
      twitch: connector('twitch', {
        enabled: true,
        status: 'ERROR',
        targetId: 'budi_88',
        error: 'Koneksi Twitch terputus',
      }),
    };
    renderPanel({ connectors });
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());

    expect(screen.getByTestId('connector-summary')).toHaveTextContent('1/3 Connected');

    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Connected');
    expect(switchFor('YouTube')).toHaveAttribute('aria-checked', 'true');
    expect(switchFor('YouTube')).toHaveTextContent('Aktif');
    expect(screen.getByLabelText('Target YouTube')).toHaveValue('dQw4w9WgXcQ');
    expect(within(card('youtube')).getByText(/Target aktif:/)).toBeInTheDocument();

    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Connecting');
    expect(switchFor('TikTok')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('budi_store');

    expect(screen.getByTestId('connector-status-twitch')).toHaveTextContent('Error');
    expect(switchFor('Twitch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Target Twitch')).toHaveValue('budi_88');
    const alert = within(card('twitch')).getByRole('alert');
    expect(alert).toHaveTextContent('Koneksi Twitch terputus');
    expect(screen.getByTestId('connector-error-twitch')).toBe(alert);
  });

  it('memakai snapshot /api/health sebagai cadangan saat connector:status belum tiba', async () => {
    stubFetch((url) => {
      if (url === '/api/health') {
        return Promise.resolve(
          jsonResponse({
            status: 'ok',
            connectors: {
              youtube: {
                enabled: false,
                status: 'DISCONNECTED',
                targetId: null,
                error: null,
              },
              tiktok: {
                enabled: true,
                status: 'ERROR',
                targetId: 'budi_store',
                error: 'User is offline',
              },
              twitch: {
                enabled: true,
                status: 'CONNECTED',
                targetId: 'budi_88',
                error: null,
              },
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const { rerenderPanel } = renderPanel({ connectors: {} });

    await waitFor(() =>
      expect(screen.getByTestId('connector-status-twitch')).toHaveTextContent('Connected'),
    );
    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Error');
    expect(screen.getByTestId('connector-error-tiktok')).toHaveTextContent('User is offline');
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('budi_store');
    expect(screen.getByLabelText('Target Twitch')).toHaveValue('budi_88');
    expect(screen.getByTestId('connector-summary')).toHaveTextContent('1/3 Connected');

    // connector:status yang lebih baru mengalahkan snapshot health untuk platform tsb.
    rerenderPanel({
      connectors: {
        twitch: connector('twitch', { enabled: false, status: 'DISCONNECTED' }),
      },
    });
    expect(screen.getByTestId('connector-status-twitch')).toHaveTextContent('Disconnected');
    expect(screen.getByTestId('connector-summary')).toHaveTextContent('0/3 Connected');
    // Platform lain tetap memakai fallback health.
    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Error');
  });

  it('mengabaikan kegagalan /api/health dan respons health tanpa connectors', async () => {
    stubFetch((url) => {
      if (url === '/api/health') return Promise.reject(new Error('network down'));
      return Promise.resolve(jsonResponse({ ok: true }));
    });
    const first = renderPanel({
      connectors: {
        youtube: connector('youtube', {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'dQw4w9WgXcQ',
        }),
      },
    });
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/health'));
    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Connected');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    first.unmount();
    stubFetch(() => Promise.resolve(jsonResponse({ status: 'ok' })));
    renderPanel();
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Disconnected');
  });

  it('tidak memanggil /api/health saat socket terputus dan menonaktifkan semua toggle', async () => {
    const fetchMock = stubFetch();
    const emitAction = vi.fn().mockResolvedValue({ ok: true });
    renderPanel({ connected: false, emitAction });

    expect(fetchMock).not.toHaveBeenCalled();
    for (const platform of ['YouTube', 'TikTok', 'Twitch']) {
      expect(switchFor(platform)).toBeDisabled();
    }
    fireEvent.change(screen.getByLabelText('Target YouTube'), {
      target: { value: 'dQw4w9WgXcQ' },
    });
    fireEvent.click(switchFor('YouTube'));
    expect(emitAction).not.toHaveBeenCalled();
  });
});

describe('ConnectorPanel — aksi toggle', () => {
  it('mengirim connector:toggle { platform, targetId, enabled: true } dengan targetId ter-trim', async () => {
    const pending = deferred();
    const emitAction = vi.fn().mockReturnValue(pending.promise);
    renderPanel({ emitAction });

    fireEvent.change(screen.getByLabelText('Target YouTube'), {
      target: { value: '  https://youtu.be/dQw4w9WgXcQ  ' },
    });
    fireEvent.click(switchFor('YouTube'));

    expect(emitAction).toHaveBeenCalledTimes(1);
    expect(emitAction).toHaveBeenCalledWith('connector:toggle', {
      platform: 'youtube',
      targetId: 'https://youtu.be/dQw4w9WgXcQ',
      enabled: true,
    });

    // Saat ack tertunda, toggle & input platform tsb dinonaktifkan.
    expect(switchFor('YouTube')).toBeDisabled();
    expect(switchFor('YouTube')).toHaveTextContent('Memproses…');
    expect(screen.getByLabelText('Target YouTube')).toBeDisabled();
    fireEvent.click(switchFor('YouTube'));
    expect(emitAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ ok: true });
    });
    await waitFor(() => expect(switchFor('YouTube')).toBeEnabled());
    expect(switchFor('YouTube')).toHaveTextContent('Nonaktif');
  });

  it('menolak toggle aktif bila target kosong tanpa emit dan menghapus error saat mengetik', async () => {
    const emitAction = vi.fn().mockResolvedValue({ ok: true });
    renderPanel({ emitAction });

    fireEvent.change(screen.getByLabelText('Target TikTok'), {
      target: { value: '   ' },
    });
    fireEvent.click(switchFor('TikTok'));

    expect(emitAction).not.toHaveBeenCalled();
    expect(await within(card('tiktok')).findByRole('alert')).toHaveTextContent(
      'Target TikTok wajib diisi sebelum mengaktifkan konektor.',
    );

    fireEvent.change(screen.getByLabelText('Target TikTok'), {
      target: { value: 'budi_store' },
    });
    expect(within(card('tiktok')).queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(switchFor('TikTok'));
    await waitFor(() =>
      expect(emitAction).toHaveBeenCalledWith('connector:toggle', {
        platform: 'tiktok',
        targetId: 'budi_store',
        enabled: true,
      }),
    );
  });

  it('mengirim enabled: false tanpa targetId saat toggle dimatikan (termasuk status ERROR)', async () => {
    const emitAction = vi.fn().mockResolvedValue({ ok: true });
    renderPanel({
      emitAction,
      connectors: {
        twitch: connector('twitch', {
          enabled: true,
          status: 'ERROR',
          targetId: 'budi_88',
          error: 'Tidak dapat terhubung ke Twitch',
        }),
      },
    });

    fireEvent.click(switchFor('Twitch'));
    await waitFor(() =>
      expect(emitAction).toHaveBeenCalledWith('connector:toggle', {
        platform: 'twitch',
        enabled: false,
      }),
    );
    // Error dari connector:status tetap tampil sampai status baru datang dari server.
    expect(screen.getByTestId('connector-error-twitch')).toHaveTextContent(
      'Tidak dapat terhubung ke Twitch',
    );

    fireEvent.click(switchFor('YouTube'));
    expect(emitAction).toHaveBeenCalledTimes(1);
    expect(within(card('youtube')).getByRole('alert')).toHaveTextContent(
      'Target YouTube wajib diisi',
    );
  });

  it('menampilkan error ack beserta kode dan error tak terduga dari emitAction', async () => {
    const emitAction = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'CONNECTOR_ERROR', message: 'Konektor twitch belum tersedia' },
      })
      .mockRejectedValueOnce(new Error('Socket terputus'));
    renderPanel({ emitAction });

    fireEvent.change(screen.getByLabelText('Target Twitch'), {
      target: { value: 'budi_88' },
    });
    fireEvent.click(switchFor('Twitch'));
    expect(await within(card('twitch')).findByRole('alert')).toHaveTextContent(
      'Konektor twitch belum tersedia (CONNECTOR_ERROR)',
    );

    fireEvent.click(switchFor('Twitch'));
    await waitFor(() =>
      expect(screen.getByTestId('connector-error-twitch')).toHaveTextContent('Socket terputus'),
    );
    expect(switchFor('Twitch')).toBeEnabled();
    expect(emitAction).toHaveBeenCalledTimes(2);
  });

  it('error ack di platform lain tidak menimpa pesan error platform ini', async () => {
    const emitAction = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Boom' },
    });
    renderPanel({ emitAction });

    fireEvent.change(screen.getByLabelText('Target YouTube'), {
      target: { value: 'dQw4w9WgXcQ' },
    });
    fireEvent.click(switchFor('YouTube'));
    expect(await within(card('youtube')).findByRole('alert')).toHaveTextContent(
      'Boom (INTERNAL_ERROR)',
    );
    expect(within(card('tiktok')).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(card('twitch')).queryByRole('alert')).not.toBeInTheDocument();

    // Mengetik ulang di platform lain tidak menghapus error YouTube.
    fireEvent.change(screen.getByLabelText('Target TikTok'), { target: { value: 'budi' } });
    expect(within(card('youtube')).getByRole('alert')).toHaveTextContent(
      'Boom (INTERNAL_ERROR)',
    );
    // Mengetik di platform yang sama menghapus error lokalnya.
    fireEvent.change(screen.getByLabelText('Target YouTube'), {
      target: { value: 'dQw4w9WgXcQ2' },
    });
    expect(within(card('youtube')).queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ConnectorPanel — sinkronisasi target dari server', () => {
  it('mengisi input saat targetId remote berubah tanpa menimpa ketikan platform lain', async () => {
    const { rerenderPanel } = renderPanel({ connectors: {} });

    // Host sedang mengetik target TikTok.
    fireEvent.change(screen.getByLabelText('Target TikTok'), {
      target: { value: 'ketikan_host' },
    });

    // connector:status YouTube tiba dengan targetId ter-normalisasi.
    rerenderPanel({
      connectors: {
        youtube: connector('youtube', {
          enabled: true,
          status: 'CONNECTING',
          targetId: 'dQw4w9WgXcQ',
        }),
      },
    });
    expect(screen.getByLabelText('Target YouTube')).toHaveValue('dQw4w9WgXcQ');
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('ketikan_host');

    // Update status YouTube berikutnya (targetId sama) tidak menimpa ketikan host.
    rerenderPanel({
      connectors: {
        youtube: connector('youtube', {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'dQw4w9WgXcQ',
        }),
      },
    });
    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Connected');
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('ketikan_host');

    // Target TikTok berubah dari server → input disinkronkan.
    rerenderPanel({
      connectors: {
        youtube: connector('youtube', {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'dQw4w9WgXcQ',
        }),
        tiktok: connector('tiktok', {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'budi_store',
        }),
      },
    });
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('budi_store');

    // Saat konektor dimatikan (targetId null), input mempertahankan nilai terakhir.
    rerenderPanel({
      connectors: {
        youtube: connector('youtube', { enabled: true, status: 'CONNECTED', targetId: 'dQw4w9WgXcQ' }),
        tiktok: connector('tiktok', { enabled: false, status: 'DISCONNECTED' }),
      },
    });
    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Disconnected');
    expect(screen.getByLabelText('Target TikTok')).toHaveValue('budi_store');
  });

  it('mengabaikan data status yang tidak dikenal dan mempertahankan default Disconnected', async () => {
    renderPanel({
      connectors: {
        youtube: { status: 'ANEh', enabled: 'ya', targetId: 42, error: null },
        tiktok: connector('tiktok', {
          enabled: true,
          status: 'CONNECTED',
          targetId: 'budi_store',
        }),
      },
    });
    expect(screen.getByTestId('connector-status-youtube')).toHaveTextContent('Disconnected');
    expect(switchFor('YouTube')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('connector-status-tiktok')).toHaveTextContent('Connected');
    expect(screen.getByTestId('connector-summary')).toHaveTextContent('1/3 Connected');
  });
});
