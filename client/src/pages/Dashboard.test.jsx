import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';
import { SettingsProvider } from '../context/SettingsContext';
import { HOST_KEY_STORAGE_KEY } from '../config/server';
import {
  DEFAULT_SETTINGS,
  EMPTY_AUCTION_STATE,
  SIMULATOR_QUICK_MESSAGES,
} from '../utils/constants';

const mockSocket = vi.hoisted(() => ({
  role: null,
  options: null,
  result: null,
  callCount: 0,
}));

vi.mock('../hooks/useSocket', () => ({
  default: (role, options) => {
    mockSocket.role = role;
    mockSocket.options = options;
    mockSocket.callCount += 1;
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

async function setup({
  state = makeState(),
  settings = DEFAULT_SETTINGS,
  initialSettings = DEFAULT_SETTINGS,
  initialHostKey = '',
  blacklist = [],
  connectors = {},
  connected = true,
  authError = false,
  emit: emitOption,
} = {}) {
  const emit = emitOption ?? vi.fn().mockResolvedValue({ ok: true });
  const result = {
    connected,
    connectionError: null,
    authError,
    state,
    settings,
    remainingSeconds: state.remainingSeconds ?? 0,
    connectors,
    blacklist,
    emitAction: emit,
    clearConnectionError: vi.fn(),
  };
  mockSocket.result = result;

  const ui = (currentSettings = initialSettings) => (
    <SettingsProvider initialSettings={currentSettings} initialHostKey={initialHostKey}>
      <Dashboard />
    </SettingsProvider>
  );

  const utils = render(ui());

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
    utils.rerender(ui(overrides.providerSettings ?? initialSettings));
  };

  const handlers = () => mockSocket.options.handlers;
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  return { ...utils, emit, update, handlers };
}

function region(name) {
  return screen.getByRole('region', { name });
}

function clickTab(name) {
  fireEvent.click(screen.getByRole('tab', { name }));
}

beforeEach(() => {
  mockSocket.role = null;
  mockSocket.options = null;
  mockSocket.result = null;
  mockSocket.callCount = 0;
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: false }));
      }
      if (target.startsWith('/api/auctions/history')) {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Dashboard — autentikasi host & HostUnlockScreen', () => {
  it('menampilkan HostUnlockScreen saat /api/auth/status required:true tanpa key lalu membuka dashboard setelah verifikasi', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: true }));
      }
      if (target.startsWith('/api/auth/verify') && options.method === 'POST') {
        if (options.headers?.['x-host-key'] === 'rahasia-123') {
          return Promise.resolve(jsonResponse({ ok: true }));
        }
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'UNAUTHORIZED', message: 'Host key salah' } },
            { ok: false, status: 401 },
          ),
        );
      }
      if (target.startsWith('/api/auctions/history')) {
        return Promise.resolve(jsonResponse([]));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    await setup({ state: liveState() });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(mockSocket.callCount).toBe(0);

    fireEvent.change(screen.getByLabelText('Host Key'), {
      target: { value: 'salah' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka Dashboard' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Host key salah');
    expect(mockSocket.callCount).toBe(0);

    fireEvent.change(screen.getByLabelText('Host Key'), {
      target: { value: 'rahasia-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka Dashboard' }));

    expect(await screen.findByRole('button', { name: 'START' })).toBeInTheDocument();
    expect(mockSocket.role).toBe('dashboard');
    expect(mockSocket.options.hostKey).toBe('rahasia-123');
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBe('rahasia-123');

    const lockButton = screen.getByRole('button', { name: /Kunci|Lock/i });
    fireEvent.click(lockButton);

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBeNull();
  });

  it('tetap menampilkan HostUnlockScreen dengan error saat POST /api/auth/verify gagal jaringan', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: true }));
      }
      if (target.startsWith('/api/auth/verify') && options.method === 'POST') {
        return Promise.reject(new Error('Network down'));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    window.localStorage.setItem(HOST_KEY_STORAGE_KEY, 'stored-valid-key');
    await setup({ state: liveState(), initialHostKey: 'stored-valid-key' });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Network down|tidak dapat|Host key/i,
    );
    expect(screen.queryByRole('button', { name: 'START' })).not.toBeInTheDocument();
    expect(mockSocket.callCount).toBe(0);
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBe('stored-valid-key');
  });

  it('mempertahankan HOST_KEY tersimpan saat POST /api/auth/verify mengembalikan HTTP 503', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: true }));
      }
      if (target.startsWith('/api/auth/verify') && options.method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'SERVICE_UNAVAILABLE', message: 'Starting up' } },
            { ok: false, status: 503 },
          ),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    window.localStorage.setItem(HOST_KEY_STORAGE_KEY, 'stored-valid-key');
    await setup({ state: liveState(), initialHostKey: 'stored-valid-key' });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/503/);
    expect(alert).not.toHaveTextContent('Host key tidak valid atau ditolak server.');
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBe('stored-valid-key');
    expect(mockSocket.callCount).toBe(0);
  });

  it('menghapus HOST_KEY tersimpan dan menampilkan invalidKey saat POST /api/auth/verify mengembalikan HTTP 401', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: true }));
      }
      if (target.startsWith('/api/auth/verify') && options.method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'UNAUTHORIZED', message: 'Host key salah' } },
            { ok: false, status: 401 },
          ),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    window.localStorage.setItem(HOST_KEY_STORAGE_KEY, 'expired-key');
    await setup({ state: liveState(), initialHostKey: 'expired-key' });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Host key tidak valid atau ditolak server.',
    );
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBeNull();
    expect(mockSocket.callCount).toBe(0);
  });

  it('menjaga state terkunci dan HOST_KEY saat GET /api/auth/status mengembalikan HTTP 503 dengan key tersimpan', async () => {
    global.fetch.mockImplementation((url) => {
      if (String(url).startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({}, { ok: false, status: 503 }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    window.localStorage.setItem(HOST_KEY_STORAGE_KEY, 'stored-valid-key');
    await setup({ state: liveState(), initialHostKey: 'stored-valid-key' });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/503/);
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBe('stored-valid-key');
    expect(mockSocket.callCount).toBe(0);
  });

  it('kembali ke HostUnlockScreen saat socket melaporkan authError', async () => {
    const { update } = await setup({
      state: liveState(),
      initialHostKey: 'expired-key',
    });

    expect(await screen.findByRole('button', { name: 'START' })).toBeInTheDocument();

    update(liveState(), { authError: true });

    expect(await screen.findByLabelText('Host Key')).toBeInTheDocument();
    expect(window.localStorage.getItem(HOST_KEY_STORAGE_KEY)).toBeNull();
  });
});

describe('Dashboard — layout Broadcast Control Room, header, & tabs', () => {
  it('mempertahankan panel kontrol kiri & timer serta draft AuctionSetupForm saat berpindah tab', async () => {
    await setup({ state: liveState() });

    expect(await screen.findByTestId('dashboard-timer')).toHaveTextContent('00:42');
    expect(screen.getByRole('button', { name: 'START' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'PAUSE' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'STOP' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'UNDO BID' })).toBeEnabled();

    clickTab(/Setup Item/i);
    fireEvent.change(screen.getByLabelText(/Nama Barang/), {
      target: { value: 'Draft Keyboard Vintage' },
    });

    clickTab(/Riwayat/i);
    expect(screen.getByRole('region', { name: 'Riwayat Lelang' })).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-timer')).toHaveTextContent('00:42');
    expect(screen.getByRole('button', { name: 'PAUSE' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'STOP' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'UNDO BID' })).toBeEnabled();

    clickTab(/Setup Item/i);
    expect(screen.getByLabelText(/Nama Barang/)).toHaveValue('Draft Keyboard Vintage');
  });

  it('toggle bahasa ID | EN di header mengirim settings:update { language: "en" } dan tombol mata uang membuka tab Appearance', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    await setup({ state: liveState(), emit });

    const enButton = await screen.findByRole('button', { name: 'EN' });
    fireEvent.click(enButton);

    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('settings:update', { language: 'en' }),
    );

    const currencyBtn = screen.getByTestId('header-currency-button');
    fireEvent.click(currencyBtn);

    expect(screen.getByRole('tab', { name: /Tampilan|Appearance/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('heading', { name: /Bahasa, Mata Uang/i })).toBeInTheDocument();
  });

  it('tombol Salin URL Overlay menyalin origin/overlay dan menampilkan feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    await setup({ state: liveState() });
    const copyBtn = await screen.findByRole('button', { name: /Salin URL Overlay/i });
    fireEvent.click(copyBtn);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/overlay`),
    );
    expect(await screen.findByText(/URL Overlay Disalin/i)).toBeInTheDocument();
  });

  it('preview item pada Live Stage menghormati mode image_only dan fallback ke nama saat gambar error', async () => {
    await setup({
      state: liveState({
        itemName: 'Figur Langka',
        itemDisplayMode: 'image_only',
        itemImageUrl: 'https://cdn.example.com/item.png',
      }),
    });

    const img = await screen.findByRole('img', { name: 'Figur Langka' });
    expect(img).toHaveAttribute('src', 'https://cdn.example.com/item.png');

    fireEvent.error(img);
    expect(await screen.findByRole('heading', { name: 'Figur Langka' })).toBeInTheDocument();
  });
});

describe('Dashboard — form & kontrol lelang', () => {
  it('memakai role dashboard, menampilkan state IDLE, dan menonaktifkan tombol sesuai status', async () => {
    await setup();

    expect(mockSocket.role).toBe('dashboard');
    const btn = (name) => screen.getByRole('button', { name });

    expect(await screen.findByRole('button', { name: 'START' })).toBeEnabled();
    expect(btn('PAUSE')).toBeDisabled();
    expect(btn('RESUME')).toBeDisabled();
    expect(btn('STOP')).toBeDisabled();
    expect(btn('RESET TIMER')).toBeDisabled();
    expect(btn('UNDO BID')).toBeDisabled();
    expect(screen.getByTestId('dashboard-timer')).toHaveTextContent('00:00');
  });

  it('memvalidasi form sebelum START dan menampilkan pesan error tanpa emit', async () => {
    const { emit } = await setup();

    fireEvent.click(await screen.findByRole('button', { name: 'START' }));
    expect(await screen.findByText('Nama barang wajib diisi')).toBeInTheDocument();
    expect(emit).not.toHaveBeenCalled();

    clickTab(/Setup Item/i);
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
    const { emit } = await setup();

    await screen.findByRole('button', { name: 'START' });
    clickTab(/Setup Item/i);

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
      itemDisplayMode: 'text',
      itemImageUrl: null,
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

  it('menampilkan kontrol URL dan upload gambar pada AuctionSetupForm saat mode image_text dipilih', async () => {
    await setup();

    await screen.findByRole('button', { name: 'START' });
    clickTab(/Setup Item/i);

    expect(screen.queryByLabelText(/Gambar Barang/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Gambar + Teks' }));

    expect(screen.getByLabelText(/Gambar Barang/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload Gambar' })).toBeInTheDocument();
  });

  it('tidak menimpa perubahan itemName saat upload gambar item selesai secara asinkron', async () => {
    let resolveUpload;
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: false }));
      }
      if (target.startsWith('/api/auctions/history')) {
        return Promise.resolve(jsonResponse([]));
      }
      if (target === '/api/uploads' && options.method === 'POST') {
        return new Promise((resolve) => {
          resolveUpload = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    await setup();
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Setup Item/i);
    fireEvent.click(screen.getByRole('button', { name: 'Gambar + Teks' }));

    const fileInput = screen.getByLabelText('Upload Gambar', { selector: 'input[type="file"]' });
    const file = new File(['png-data'], 'photo.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(resolveUpload).toBeTypeOf('function'));

    fireEvent.change(screen.getByLabelText(/Nama Barang/), {
      target: { value: 'Keyboard Diedit Saat Upload' },
    });

    await act(async () => {
      resolveUpload(
        jsonResponse({
          url: '/uploads/item/uploaded-keyboard.png',
          mimeType: 'image/png',
          size: 8,
        }),
      );
    });

    await waitFor(() =>
      expect(screen.getByLabelText(/Gambar Barang/)).toHaveValue(
        '/uploads/item/uploaded-keyboard.png',
      ),
    );
    expect(screen.getByLabelText(/Nama Barang/)).toHaveValue('Keyboard Diedit Saat Upload');
  });

  it('status LIVE mengaktifkan PAUSE/STOP/RESET/UNDO dan menonaktifkan START/RESUME', async () => {
    const emit = vi.fn().mockResolvedValue({ ok: true });
    await setup({ state: liveState(), emit });
    const btn = (name) => screen.getByRole('button', { name });

    expect(await screen.findByRole('button', { name: 'START' })).toBeDisabled();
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
    const { update } = await setup({
      state: liveState({ status: 'PAUSED', remainingSeconds: 30 }),
    });
    const btn = (name) => screen.getByRole('button', { name });

    expect(await screen.findByRole('button', { name: 'PAUSE' })).toBeDisabled();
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
    await setup({
      state: liveState({
        currentHighestBid: null,
        highestBidder: null,
        topBidders: [],
        minNextBid: 100000,
      }),
    });
    expect(await screen.findByRole('button', { name: 'UNDO BID' })).toBeDisabled();
  });

  it('menampilkan pesan error ack saat aksi gagal dan menonaktifkan tombol saat terputus', async () => {
    const emit = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INVALID_STATE', message: 'Lelang tidak dapat dijeda' },
      })
      .mockResolvedValue({ ok: true });
    const { update } = await setup({ state: liveState(), emit });

    fireEvent.click(await screen.findByRole('button', { name: 'PAUSE' }));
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

  it('menandai timer danger saat LIVE di bawah ambang anti-sniping', async () => {
    await setup({
      state: liveState({ remainingSeconds: 8, antiSnipeThresholdSec: 10 }),
      remainingSeconds: 8,
    });
    const timer = await screen.findByTestId('dashboard-timer');
    expect(timer).toHaveClass('timer-danger');
    expect(screen.getByText('Anti-snipe zone')).toBeInTheDocument();
  });
});

describe('Dashboard — Live Feed, Simulator, dan Manual Bid', () => {
  it('mencatat bid:accepted & bid:rejected ke Live Feed dengan alasan, lalu reset saat lelang baru', async () => {
    const { handlers, update } = await setup({ state: liveState() });

    expect(await screen.findByText('Belum ada aktivitas bid')).toBeInTheDocument();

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

    const articles = within(feed).getAllByRole('article');
    expect(articles[0]).toHaveTextContent('Citra');

    update(liveState({ auctionId: 8, itemName: 'Item Baru' }));
    await waitFor(() => expect(screen.getByText('Belum ada aktivitas bid')).toBeInTheDocument());
  });

  it('Simulator mengirim komentar manual dan acak melalui simulator:send', async () => {
    const { emit } = await setup({ state: liveState() });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Simulator/i);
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
    await setup({ emit, state: liveState() });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Simulator/i);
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
    const { update } = await setup({ state: liveState(), emit });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Simulator/i);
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
    await setup({ state: liveState(), emit });
    const leaderboard = await screen.findByRole('region', { name: 'Leaderboard' });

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
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi Kick' }));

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
    await setup({ state: liveState(), emit });

    fireEvent.click(
      within(await screen.findByRole('region', { name: 'Leaderboard' })).getAllByRole(
        'button',
        { name: 'Kick' },
      )[0],
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Konfirmasi Kick' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Penawar tidak ditemukan (BIDDER_NOT_FOUND)',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(emit).toHaveBeenCalledWith('auction:kick_bidder', {
      platform: 'tiktok',
      username: 'budi',
    });
  });

  it('KICK nonaktif saat lelang IDLE', async () => {
    await setup({ state: makeState({ status: 'IDLE', topBidders: [] }) });
    expect(await screen.findByText('Belum ada penawar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kick' })).not.toBeInTheDocument();
  });

  it('menampilkan blacklist dari snapshot dan menambah via REST POST dengan x-host-key saat hostKey tersedia', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) return Promise.resolve(jsonResponse({ required: false }));
      if (target.startsWith('/api/auctions/history')) return Promise.resolve(jsonResponse([]));
      if (target === '/api/blacklist' && options.method === 'POST') {
        return Promise.resolve(
          jsonResponse({ id: 2, platform: 'youtube', username: 'spam', reason: 'spam' }, { status: 201 }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    await setup({
      state: liveState(),
      initialHostKey: 'secret-host-key',
      blacklist: [
        { id: 1, platform: 'tiktok', username: 'budi', reason: 'iseng', createdAt: 1000 },
      ],
    });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Riwayat/i);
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
        headers: {
          'Content-Type': 'application/json',
          'x-host-key': 'secret-host-key',
        },
        body: JSON.stringify({ platform: 'youtube', username: 'spam', reason: 'spam' }),
      }),
    );
    expect(await within(panel).findByRole('status')).toHaveTextContent('Blacklist ditambahkan.');
    expect(within(panel).getByLabelText('Username')).toHaveValue('');
  });

  it('menghapus blacklist via REST DELETE (mengirim x-host-key bila ada) dan menampilkan error server', async () => {
    global.fetch.mockImplementation((url, options = {}) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) return Promise.resolve(jsonResponse({ required: false }));
      if (target.startsWith('/api/auctions/history')) return Promise.resolve(jsonResponse([]));
      if (target.startsWith('/api/blacklist/tiktok/budi')) {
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

    await setup({
      state: liveState(),
      initialHostKey: 'secret-host-key',
      blacklist: [
        { id: 1, platform: 'tiktok', username: 'budi', reason: null, createdAt: 1000 },
      ],
    });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Riwayat/i);
    const panel = region('Blacklist');

    fireEvent.click(within(panel).getByRole('button', { name: 'Hapus @budi dari blacklist' }));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith('/api/blacklist/tiktok/budi', {
        method: 'DELETE',
        headers: { 'x-host-key': 'secret-host-key' },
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

  it('memuat riwayat lelang dengan mata uang per-baris meskipun mata uang global berubah dan Export CSV membawa hostKey', async () => {
    global.fetch.mockImplementation((url) => {
      const target = String(url);
      if (target.startsWith('/api/auth/status')) return Promise.resolve(jsonResponse({ required: false }));
      if (target.startsWith('/api/auctions/history')) {
        return Promise.resolve(
          jsonResponse([
            {
              id: 5,
              itemName: 'Action Figure Rare',
              itemImageUrl: '/uploads/item/figure.png',
              status: 'SOLD',
              winnerUsername: 'budi',
              winnerDisplayName: 'Budi Santoso',
              winnerPlatform: 'tiktok',
              openBid: 100000,
              finalPrice: 350000,
              currency: { type: 'text', value: 'Rp', position: 'prefix', thousandSeparator: '.' },
              endReason: 'BIN',
              startedAt: new Date(2026, 11, 23, 20, 0).getTime(),
              endedAt: new Date(2026, 11, 23, 20, 5).getTime(),
            },
            {
              id: 6,
              itemName: 'Mechanical Keycap',
              itemImageUrl: null,
              status: 'SOLD',
              winnerUsername: 'alex',
              winnerDisplayName: 'Alex US',
              winnerPlatform: 'twitch',
              openBid: 50,
              finalPrice: 120,
              currency: { type: 'text', value: '$', position: 'prefix', thousandSeparator: ',' },
              endReason: 'TIMER',
              startedAt: new Date(2026, 11, 23, 21, 0).getTime(),
              endedAt: new Date(2026, 11, 23, 21, 5).getTime(),
            },
          ]),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const diamondSettings = {
      ...DEFAULT_SETTINGS,
      currency: { type: 'emoji', value: '💎', position: 'suffix', thousandSeparator: ',' },
    };

    await setup({
      state: makeState({ status: 'IDLE' }),
      settings: diamondSettings,
      initialSettings: diamondSettings,
      initialHostKey: 'key 123',
    });

    await screen.findByRole('button', { name: 'START' });
    clickTab(/Riwayat/i);

    expect(await screen.findByText('Action Figure Rare')).toBeInTheDocument();
    const panel = region('Riwayat Lelang');
    expect(within(panel).getByText('Rp 100.000')).toBeInTheDocument();
    expect(within(panel).getByText('Rp 350.000')).toBeInTheDocument();
    expect(within(panel).getByText('$ 50')).toBeInTheDocument();
    expect(within(panel).getByText('$ 120')).toBeInTheDocument();
    expect(within(panel).queryByText(/💎/)).not.toBeInTheDocument();
    expect(within(panel).getByText('Beli langsung (BIN)')).toBeInTheDocument();
    expect(within(panel).getByText('Budi Santoso')).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/auctions/history?limit=50&offset=0',
      { headers: { 'x-host-key': 'key 123' } },
    );

    const exportLink = within(panel).getByRole('link', { name: /Export/ });
    expect(exportLink).toHaveAttribute('href', '/api/auctions/export?hostKey=key%20123');
    expect(exportLink).toHaveAttribute('download');
  });

  it('menampilkan error saat riwayat gagal dimuat', async () => {
    global.fetch.mockImplementation((url) => {
      if (String(url).startsWith('/api/auth/status')) {
        return Promise.resolve(jsonResponse({ required: false }));
      }
      return Promise.resolve(
        jsonResponse(
          { error: { code: 'INTERNAL_ERROR', message: 'Database sibuk' } },
          { ok: false, status: 500 },
        ),
      );
    });
    await setup({ state: makeState({ status: 'IDLE' }) });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Riwayat/i);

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
    await setup({ emit, connectors });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Konektor/i);

    const panel = region('Konektor Platform');
    expect(within(panel).getByTestId('connector-status-youtube')).toHaveTextContent('Connected');
    expect(within(panel).getByTestId('connector-status-tiktok')).toHaveTextContent('Disconnected');
    expect(within(panel).getByTestId('connector-error-twitch')).toHaveTextContent(
      'Koneksi Twitch terputus',
    );
    expect(within(panel).getByLabelText('Target YouTube')).toHaveValue('dQw4w9WgXcQ');
    expect(within(panel).getByTestId('connector-summary')).toHaveTextContent('1/3 Connected');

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

    fireEvent.click(within(panel).getByRole('switch', { name: 'Toggle konektor YouTube' }));
    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('connector:toggle', {
        platform: 'youtube',
        enabled: false,
      }),
    );

    expect(within(region('Leaderboard')).getByText('Leaderboard')).toBeInTheDocument();
  });

  it('menonaktifkan toggle Konektor saat socket dashboard terputus', async () => {
    await setup({ connected: false });
    await screen.findByRole('button', { name: 'START' });
    clickTab(/Konektor/i);
    const panel = region('Konektor Platform');
    for (const platform of ['YouTube', 'TikTok', 'Twitch']) {
      expect(
        within(panel).getByRole('switch', { name: `Toggle konektor ${platform}` }),
      ).toBeDisabled();
    }
  });
});
