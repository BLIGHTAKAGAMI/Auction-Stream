import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';
import { EMPTY_AUCTION_STATE, SIMULATOR_QUICK_MESSAGES } from '../utils/constants';

const mockSocket = vi.hoisted(() => ({ role: null, options: null, result: null }));

vi.mock('../hooks/useSocket', () => ({
  default: (role, options) => {
    mockSocket.role = role;
    mockSocket.options = options;
    return mockSocket.result;
  },
}));

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => data,
  };
}

const bidders = [
  { username: 'budi', displayName: 'Budi Santoso', platform: 'tiktok', amount: 150000 },
  { username: 'andi', displayName: 'Andi YT', platform: 'youtube', amount: 140000 },
];

function makeState(overrides = {}) {
  return {
    ...EMPTY_AUCTION_STATE,
    ...overrides,
  };
}

function liveState(overrides = {}) {
  return makeState({
    auctionId: 7,
    status: 'LIVE',
    itemName: 'Keyboard Custom',
    openBid: 100000,
    bidIncrement: 10000,
    durationSeconds: 180,
    remainingSeconds: 42,
    currentHighestBid: 150000,
    minNextBid: 160000,
    highestBidder: { username: 'budi', displayName: 'Budi Santoso', platform: 'tiktok' },
    topBidders: bidders,
    startedAt: 1000,
    ...overrides,
  });
}

function setup({
  state = makeState(),
  blacklist = [],
  connectors = {},
  connected = true,
  emit: emitOption,
} = {}) {
  const emit = emitOption ?? vi.fn().mockResolvedValue({ ok: true });
  const result = {
    connected,
    connectionError: null,
    state,
    remainingSeconds: state.remainingSeconds ?? 0,
    connectors,
    blacklist,
    emitAction: emit,
    clearConnectionError: vi.fn(),
  };
  mockSocket.result = result;
  const utils = render(<Dashboard />);
  const update = (nextState, overrides = {}) => {
    mockSocket.result = {
      ...mockSocket.result,
      ...overrides,
      state: nextState,
      remainingSeconds:
        overrides.remainingSeconds !== undefined
          ? overrides.remainingSeconds
          : nextState.remainingSeconds ?? 0,
    };
    utils.rerender(<Dashboard />);
  };
  const handlers = () => mockSocket.options.handlers;
  return { ...utils, emit, update, handlers };
}

function region(name) {
  return screen.getByRole('region', { name });
}

beforeEach(() => {
  mockSocket.role = null;
  mockSocket.options = null;
  mockSocket.result = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      if (String(url).startsWith('/api/auctions/history')) {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Dashboard — form & kontrol lelang', () => {
  it('memakai role dashboard, menampilkan state IDLE, dan menonaktifkan tombol sesuai status', async () => {
    setup();

    expect(mockSocket.role).toBe('dashboard');
    const btn = (name) => screen.getByRole('button', { name });

    expect(btn('START')).toBeEnabled();
    expect(btn('PAUSE')).toBeDisabled();
    expect(btn('RESUME')).toBeDisabled();
    expect(btn('STOP')).toBeDisabled();
    expect(btn('RESET TIMER')).toBeDisabled();
    expect(btn('UNDO BID')).toBeDisabled();
    expect(screen.getByTestId('dashboard-timer')).toHaveTextContent('00:00');
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  });

  it('memvalidasi form sebelum START dan menampilkan pesan error tanpa emit', async () => {
    const { emit } = setup();

    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    expect(await screen.findByText('Nama barang wajib diisi')).toBeInTheDocument();
    expect(emit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Nama Barang/), {
      target: { value: 'Mechanical Keyboard Custom 65%' },
    });
    fireEvent.change(screen.getByLabelText(/Harga BIN/), {
      target: { value: '100000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    expect(await screen.findByText('Harga BIN harus lebih besar dari open bid')).toBeInTheDocument();
    expect(emit).not.toHaveBeenCalled();
  });

  it('mengirim payload auction:start lengkap termasuk Pengaturan Lanjutan', async () => {
    const { emit } = setup();

    fireEvent.change(screen.getByLabelText(/Nama Barang/), {
      target: { value: '  Headset Gaming  ' },
    });
    fireEvent.change(screen.getByLabelText(/^Open Bid/), { target: { value: '50000' } });
    fireEvent.change(screen.getByLabelText(/^Bid Increment/), { target: { value: '5000' } });
    fireEvent.change(screen.getByLabelText(/^Durasi Timer/), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText(/Harga BIN/), {
      target: { value: '400000' },
    });

    const advancedToggle = screen.getByRole('button', { name: /Pengaturan Lanjutan/ });
    expect(advancedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Ambang Anti-Sniping (detik)')).not.toBeInTheDocument();

    fireEvent.click(advancedToggle);
    expect(advancedToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByLabelText(/^Multiplier Angka Polos/)).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText(/^Multiplier Angka Polos/), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(/^Anti-Typo Cap/), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getByLabelText(/^Ambang Anti-Sniping/), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByLabelText(/^Perpanjangan Anti-Sniping/), {
      target: { value: '20' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'START' }));

    await waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
    expect(emit).toHaveBeenCalledWith('auction:start', {
      itemName: 'Headset Gaming',
      openBid: 50000,
      bidIncrement: 5000,
      durationSeconds: 90,
      binPrice: 400000,
      allowPlainNumber: true,
      plainNumberMultiplier: 1,
      antiTypoCapMultiplier: 5,
      antiSnipeThresholdSec: 12,
      antiSnipeExtendSec: 20,
    });
  });

  it('status LIVE mengaktifkan PAUSE/STOP/RESET/UNDO dan menonaktifkan START/RESUME', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    setup({ state: liveState(), emit });
    const btn = (name) => screen.getByRole('button', { name });

    expect(btn('START')).toBeDisabled();
    expect(btn('PAUSE')).toBeEnabled();
    expect(btn('RESUME')).toBeDisabled();
    expect(btn('STOP')).toBeEnabled();
    expect(btn('RESET TIMER')).toBeEnabled();
    expect(btn('UNDO BID')).toBeEnabled();

    expect(screen.getByText('Keyboard Custom')).toBeInTheDocument();
    expect(screen.getAllByText('Rp 150.000').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Rp 160.000')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-timer')).toHaveTextContent('00:42');

    fireEvent.click(btn('PAUSE'));
    await waitFor(() => expect(emit).toHaveBeenCalledWith('auction:pause', undefined));
    fireEvent.click(btn('STOP'));
    await waitFor(() => expect(emit).toHaveBeenCalledWith('auction:stop', undefined));
    fireEvent.click(btn('RESET TIMER'));
    await waitFor(() => expect(emit).toHaveBeenCalledWith('auction:reset_timer', undefined));
    fireEvent.click(btn('UNDO BID'));
    await waitFor(() => expect(emit).toHaveBeenCalledWith('auction:undo_bid', undefined));
    expect(emit).toHaveBeenCalledTimes(4);
  });

  it('status PAUSED & SOLD membatasi tombol sesuai aturan', async () => {
    const { update } = setup({
      state: liveState({ status: 'PAUSED', remainingSeconds: 30 }),
    });
    const btn = (name) => screen.getByRole('button', { name });

    expect(btn('PAUSE')).toBeDisabled();
    expect(btn('RESUME')).toBeEnabled();
    expect(btn('STOP')).toBeEnabled();
    expect(btn('RESET TIMER')).toBeEnabled();
    expect(btn('UNDO BID')).toBeEnabled();
    expect(btn('START')).toBeDisabled();

    update(
      liveState({
        status: 'SOLD',
        currentHighestBid: 150000,
        remainingSeconds: 0,
        endedAt: 5000,
      }),
    );
    expect(btn('START')).toBeEnabled();
    expect(btn('PAUSE')).toBeDisabled();
    expect(btn('RESUME')).toBeDisabled();
    expect(btn('STOP')).toBeDisabled();
    expect(btn('RESET TIMER')).toBeDisabled();
    expect(btn('UNDO BID')).toBeEnabled();
  });

  it('menonaktifkan UNDO BID saat LIVE belum ada bid', async () => {
    setup({
      state: liveState({
        currentHighestBid: null,
        highestBidder: null,
        topBidders: [],
        minNextBid: 100000,
      }),
    });
    expect(screen.getByRole('button', { name: 'UNDO BID' })).toBeDisabled();
  });

  it('menampilkan pesan error ack saat aksi gagal dan menonaktifkan tombol saat terputus', async () => {
    const emit = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INVALID_STATE', message: 'Lelang tidak dapat dijeda' },
      })
      .mockResolvedValue({ ok: true });
    const { update } = setup({ state: liveState(), emit });

    fireEvent.click(screen.getByRole('button', { name: 'PAUSE' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Aksi gagal: Jeda lelang');
    expect(alert).toHaveTextContent('Lelang tidak dapat dijeda');
    expect(alert).toHaveTextContent('INVALID_STATE');

    fireEvent.click(screen.getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByText(/Aksi gagal/)).not.toBeInTheDocument();

    update(mockSocket.result.state, { connected: false });
    expect(screen.getByText(/Tidak terhubung ke server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'PAUSE' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'STOP' })).toBeDisabled();
  });

  it('menandai timer danger saat LIVE di bawah ambang anti-sniping', () => {
    setup({
      state: liveState({ remainingSeconds: 8, antiSnipeThresholdSec: 10 }),
      remainingSeconds: 8,
    });
    const timer = screen.getByTestId('dashboard-timer');
    expect(timer).toHaveClass('timer-danger');
    expect(screen.getByText('Anti-snipe zone')).toBeInTheDocument();
  });
});

describe('Dashboard — Live Feed, Simulator, dan Manual Bid', () => {
  it('mencatat bid:accepted & bid:rejected ke Live Feed dengan alasan, lalu reset saat lelang baru', async () => {
    const { handlers, update } = setup({ state: liveState() });

    expect(screen.getByText('Belum ada aktivitas bid')).toBeInTheDocument();

    act(() => {
      handlers().onBidAccepted({
        auctionId: 7,
        bid: {
          id: 1,
          platform: 'youtube',
          username: 'andi',
          displayName: 'Andi YT',
          amount: 160000,
          rawMessage: '!bid 160k',
          serverTimestamp: Date.now(),
        },
        isBin: false,
        currentHighestBid: 160000,
        remainingSeconds: 40,
      });
      handlers().onBidRejected({
        platform: 'tiktok',
        username: 'citra',
        displayName: 'Citra',
        message: '!bid 50k',
        reason: 'BID_TOO_LOW',
        serverTimestamp: Date.now(),
      });
    });

    const feed = region('Live Feed');
    expect(within(feed).getByText('Andi YT')).toBeInTheDocument();
    expect(within(feed).getByText('!bid 160k')).toBeInTheDocument();
    expect(within(feed).getByText('Diterima')).toBeInTheDocument();
    expect(within(feed).getByText('Rp 160.000')).toBeInTheDocument();
    expect(within(feed).getByText('Citra')).toBeInTheDocument();
    expect(within(feed).getByText('Ditolak · Nominal di bawah minimum')).toBeInTheDocument();
    expect(within(feed).getByText('BID_TOO_LOW')).toBeInTheDocument();
    expect(within(feed).getByText('2 aktivitas')).toBeInTheDocument();

    // Item terbaru (rejected) tampil lebih dulu.
    const articles = within(feed).getAllByRole('article');
    expect(articles[0]).toHaveTextContent('Citra');

    // Lelang baru dengan auctionId berbeda → feed dibersihkan.
    update(liveState({ auctionId: 8, itemName: 'Item Baru' }));
    await waitFor(() => expect(screen.getByText('Belum ada aktivitas bid')).toBeInTheDocument());
  });

  it('Simulator mengirim komentar manual dan acak melalui simulator:send', async () => {
    const { emit } = setup({ state: liveState() });
    const simulator = region('Simulator Komentar');

    fireEvent.click(within(simulator).getByRole('button', { name: 'Kirim Komentar' }));
    expect(await within(simulator).findByRole('alert')).toHaveTextContent(
      'Teks komentar wajib diisi.',
    );
    expect(emit).not.toHaveBeenCalled();

    fireEvent.change(within(simulator).getByLabelText(/^Komentar/), {
      target: { value: ' !bid 150k ' },
    });
    fireEvent.change(within(simulator).getByLabelText('Platform'), {
      target: { value: 'tiktok' },
    });
    fireEvent.change(within(simulator).getByLabelText(/Username/), {
      target: { value: ' budi_tk ' },
    });
    fireEvent.change(within(simulator).getByLabelText(/Nama Tampilan/), {
      target: { value: 'Budi TikTok' },
    });
    fireEvent.click(within(simulator).getByRole('button', { name: 'Kirim Komentar' }));

    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('simulator:send', {
        message: '!bid 150k',
        platform: 'tiktok',
        username: 'budi_tk',
        displayName: 'Budi TikTok',
      }),
    );
    expect(await within(simulator).findByRole('status')).toHaveTextContent(
      'Komentar manual terkirim',
    );

    emit.mockClear();
    fireEvent.click(within(simulator).getByRole('button', { name: 'Kirim Acak' }));
    await waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
    const [randomEvent, randomPayload] = emit.mock.calls[0];
    expect(randomEvent).toBe('simulator:send');
    expect(Object.keys(randomPayload)).toEqual(['message']);
    expect(SIMULATOR_QUICK_MESSAGES).toContain(randomPayload.message);
  });

  it('Simulator menampilkan error ack dari server', async () => {
    const emit = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'Komentar tidak valid' },
    });
    setup({ emit, state: liveState() });
    const simulator = region('Simulator Komentar');

    fireEvent.change(within(simulator).getByLabelText(/^Komentar/), {
      target: { value: 'halo' },
    });
    fireEvent.click(within(simulator).getByRole('button', { name: 'Kirim Komentar' }));
    expect(await within(simulator).findByRole('alert')).toHaveTextContent(
      'Komentar tidak valid (INVALID_PAYLOAD)',
    );
  });

  it('Manual Bid hanya aktif saat LIVE dan mengirim payload tervalidasi', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    const { update } = setup({ state: liveState(), emit });
    let panel = region('Manual Bid');

    expect(within(panel).getByRole('button', { name: 'Kirim Manual Bid' })).toBeEnabled();
    expect(within(panel).getByText(/Minimum bid berikutnya: Rp 160\.000/)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: /Isi minimum/ }));
    expect(within(panel).getByLabelText(/^Nominal Bid/)).toHaveValue(160000);

    fireEvent.click(within(panel).getByRole('button', { name: 'Kirim Manual Bid' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Nama penawar wajib diisi',
    );
    expect(emit).not.toHaveBeenCalled();

    fireEvent.change(within(panel).getByLabelText('Nama Penawar'), {
      target: { value: '  Budi Santoso ' },
    });
    fireEvent.change(within(panel).getByLabelText(/Username/), {
      target: { value: ' budi_s ' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Kirim Manual Bid' }));

    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('auction:manual_bid', {
        displayName: 'Budi Santoso',
        username: 'budi_s',
        amount: 160000,
      }),
    );
    expect(await within(panel).findByRole('status')).toHaveTextContent(
      'Manual bid berhasil dikirim.',
    );

    emit.mockClear();
    update(liveState({ status: 'PAUSED', remainingSeconds: 30 }));
    panel = region('Manual Bid');
    expect(within(panel).getByRole('button', { name: 'Kirim Manual Bid' })).toBeDisabled();
    expect(within(panel).getByText('Hanya saat LIVE')).toBeInTheDocument();
  });
});

describe('Dashboard — Leaderboard KICK, Blacklist, dan Riwayat', () => {
  it('KICK membuka modal konfirmasi lalu mengirim auction:kick_bidder', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    setup({ state: liveState(), emit });
    const leaderboard = region('Leaderboard');

    const kickButtons = within(leaderboard).getAllByRole('button', { name: 'Kick' });
    expect(kickButtons).toHaveLength(2);
    fireEvent.click(kickButtons[0]);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Budi Santoso');
    expect(dialog).toHaveTextContent('@budi');
    expect(dialog).toHaveTextContent('Rp 150.000');

    fireEvent.change(within(dialog).getByLabelText('Alasan (opsional)'), {
      target: { value: ' hit and run ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'KICK & Blacklist' }));

    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('auction:kick_bidder', {
        platform: 'tiktok',
        username: 'budi',
        reason: 'hit and run',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('KICK menampilkan error ack di dalam modal dan tidak menutup modal', async () => {
    const emit = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'BIDDER_NOT_FOUND', message: 'Penawar tidak ditemukan' },
    });
    setup({ state: liveState(), emit });

    fireEvent.click(within(region('Leaderboard')).getAllByRole('button', { name: 'Kick' })[0]);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'KICK & Blacklist' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Penawar tidak ditemukan (BIDDER_NOT_FOUND)',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(emit).toHaveBeenCalledWith('auction:kick_bidder', {
      platform: 'tiktok',
      username: 'budi',
    });
  });

  it('KICK nonaktif saat lelang IDLE', () => {
    setup({ state: makeState({ status: 'IDLE', topBidders: [] }) });
    expect(screen.getByText('Belum ada penawar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kick' })).not.toBeInTheDocument();
  });

  it('menampilkan blacklist dari snapshot dan menambah via REST POST', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      if (String(url).startsWith('/api/auctions/history')) return Promise.resolve(jsonResponse([]));
      if (url === '/api/blacklist' && options.method === 'POST') {
        return Promise.resolve(
          jsonResponse({ id: 2, platform: 'youtube', username: 'spam', reason: 'spam' }, { status: 201 }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    setup({
      state: liveState(),
      blacklist: [
        { id: 1, platform: 'tiktok', username: 'budi', reason: 'iseng', createdAt: 1000 },
      ],
    });
    const panel = region('Blacklist');
    expect(within(panel).getByText('@budi')).toBeInTheDocument();
    expect(within(panel).getByText('iseng')).toBeInTheDocument();
    expect(within(panel).getByText('1 entri')).toBeInTheDocument();

    fireEvent.change(within(panel).getByLabelText('Platform'), { target: { value: 'youtube' } });
    fireEvent.change(within(panel).getByLabelText('Username'), { target: { value: ' spam ' } });
    fireEvent.change(within(panel).getByLabelText('Alasan (opsional)'), {
      target: { value: 'spam' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Tambah ke Blacklist' }));

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('/api/blacklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'youtube', username: 'spam', reason: 'spam' }),
      }),
    );
    expect(await within(panel).findByRole('status')).toHaveTextContent('Blacklist ditambahkan.');
    expect(within(panel).getByLabelText('Username')).toHaveValue('');
  });

  it('menghapus blacklist via REST DELETE dan menampilkan error server', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      if (String(url).startsWith('/api/auctions/history')) return Promise.resolve(jsonResponse([]));
      if (String(url).startsWith('/api/blacklist/tiktok/budi')) {
        if (options.method === 'DELETE') return Promise.resolve(jsonResponse({ ok: true }));
      }
      if (options.method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'VALIDATION_ERROR', message: 'Username sudah diblacklist' } },
            { ok: false, status: 409 },
          ),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    setup({
      state: liveState(),
      blacklist: [
        { id: 1, platform: 'tiktok', username: 'budi', reason: null, createdAt: 1000 },
      ],
    });
    const panel = region('Blacklist');

    fireEvent.click(within(panel).getByRole('button', { name: 'Hapus @budi dari blacklist' }));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('/api/blacklist/tiktok/budi', {
        method: 'DELETE',
      }),
    );
    expect(await within(panel).findByRole('status')).toHaveTextContent(
      '@budi dihapus dari blacklist.',
    );

    fireEvent.change(within(panel).getByLabelText('Username'), { target: { value: 'troll' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Tambah ke Blacklist' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Username sudah diblacklist',
    );
  });

  it('memuat riwayat lelang dan menyediakan tautan Export CSV', async () => {
    global.fetch.mockImplementation((url) => {
      if (String(url).startsWith('/api/auctions/history')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 5,
              itemName: 'Action Figure Rare',
              status: 'SOLD',
              winnerUsername: 'budi',
              winnerDisplayName: 'Budi Santoso',
              winnerPlatform: 'tiktok',
              openBid: 100000,
              finalPrice: 350000,
              endReason: 'BIN',
              startedAt: new Date(2026, 11, 23, 20, 0).getTime(),
              endedAt: new Date(2026, 11, 23, 20, 5).getTime(),
            },
          ]),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    setup({ state: makeState({ status: 'IDLE' }) });

    expect(await screen.findByText('Action Figure Rare')).toBeInTheDocument();
    const panel = region('Riwayat Lelang');
    expect(within(panel).getByText('Rp 350.000')).toBeInTheDocument();
    expect(within(panel).getByText('Beli langsung (BIN)')).toBeInTheDocument();
    expect(within(panel).getByText('Budi Santoso')).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith('/api/auctions/history?limit=50&offset=0');

    const exportLink = within(panel).getByRole('link', { name: /Export/ });
    expect(exportLink).toHaveAttribute('href', '/api/auctions/export');
    expect(exportLink).toHaveAttribute('download');
  });

  it('menampilkan error saat riwayat gagal dimuat', async () => {
    global.fetch.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(
          { error: { code: 'INTERNAL_ERROR', message: 'Database sibuk' } },
          { ok: false, status: 500 },
        ),
      ),
    );
    setup({ state: makeState({ status: 'IDLE' }) });

    const panel = region('Riwayat Lelang');
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Database sibuk');
  });
});

describe('Dashboard - Panel Konektor', () => {
  it('menerima status connectors dari useSocket, menampilkan error, dan mengirim connector:toggle', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    const connectors = {
      youtube: {
        platform: 'youtube',
        enabled: true,
        status: 'CONNECTED',
        targetId: 'dQw4w9WgXcQ',
        error: null,
      },
      twitch: {
        platform: 'twitch',
        enabled: true,
        status: 'ERROR',
        targetId: 'budi_88',
        error: 'Koneksi Twitch terputus',
      },
    };
    setup({ emit, connectors });

    const panel = region('Konektor');
    expect(within(panel).getByTestId('connector-status-youtube')).toHaveTextContent('Connected');
    expect(within(panel).getByTestId('connector-status-tiktok')).toHaveTextContent('Disconnected');
    expect(within(panel).getByTestId('connector-error-twitch')).toHaveTextContent(
      'Koneksi Twitch terputus',
    );
    expect(within(panel).getByLabelText('Target YouTube')).toHaveValue('dQw4w9WgXcQ');
    expect(within(panel).getByTestId('connector-summary')).toHaveTextContent('1/3 Connected');

    // Nyalakan konektor TikTok dengan target yang diketik host.
    fireEvent.change(within(panel).getByLabelText('Target TikTok'), {
      target: { value: '  budi_store  ' },
    });
    fireEvent.click(within(panel).getByRole('switch', { name: 'Toggle konektor TikTok' }));
    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('connector:toggle', {
        platform: 'tiktok',
        targetId: 'budi_store',
        enabled: true,
      }),
    );

    // Matikan konektor YouTube yang sedang Connected.
    fireEvent.click(within(panel).getByRole('switch', { name: 'Toggle konektor YouTube' }));
    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('connector:toggle', {
        platform: 'youtube',
        enabled: false,
      }),
    );

    // Panel tidak mengganggu aksi lelang lain di dashboard.
    expect(within(region('Leaderboard')).getByText('Leaderboard')).toBeInTheDocument();
  });

  it('menonaktifkan toggle Konektor saat socket dashboard terputus', () => {
    setup({ connected: false });
    const panel = region('Konektor');
    for (const platform of ['YouTube', 'TikTok', 'Twitch']) {
      expect(
        within(panel).getByRole('switch', { name: `Toggle konektor ${platform}` }),
      ).toBeDisabled();
    }
  });
});
