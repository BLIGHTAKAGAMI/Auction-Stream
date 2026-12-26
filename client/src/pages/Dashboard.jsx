import { useCallback, useEffect, useRef, useState } from 'react';
import useSocket from '../hooks/useSocket';
import {
  AUCTION_STATUS,
  isActiveStatus,
  isKickableStatus,
  isUndoableStatus,
} from '../utils/constants';
import {
  buildStartPayload,
  DEFAULT_AUCTION_FORM,
} from '../utils/auctionForm';
import { formatRupiah, formatTimer } from '../utils/format';
import StatusBadge from '../components/StatusBadge';
import PlatformBadge from '../components/PlatformBadge';
import Leaderboard from '../components/Leaderboard';
import AuctionSetupForm from '../components/dashboard/AuctionSetupForm';
import SimulatorPanel from '../components/dashboard/SimulatorPanel';
import ManualBidPanel from '../components/dashboard/ManualBidPanel';
import LiveFeed from '../components/dashboard/LiveFeed';
import BlacklistPanel from '../components/dashboard/BlacklistPanel';
import HistoryPanel from '../components/dashboard/HistoryPanel';
import ConnectorPanel from '../components/dashboard/ConnectorPanel';
import KickBidderModal from '../components/dashboard/KickBidderModal';

const ACTION_LABELS = Object.freeze({
  'auction:start': 'Mulai lelang',
  'auction:pause': 'Jeda lelang',
  'auction:resume': 'Lanjutkan lelang',
  'auction:stop': 'Hentikan lelang',
  'auction:reset_timer': 'Reset timer',
  'auction:undo_bid': 'Undo bid',
  'auction:kick_bidder': 'Kick penawar',
  'auction:manual_bid': 'Manual bid',
  'simulator:send': 'Kirim komentar simulator',
});

function statusHint(state) {
  switch (state.status) {
    case AUCTION_STATUS.LIVE:
      return 'Lelang berjalan — bid dari chat dan simulator diproses real-time.';
    case AUCTION_STATUS.PAUSED:
      return 'Lelang dijeda. Timer dibekukan dan bid akan ditolak sampai host menekan RESUME.';
    case AUCTION_STATUS.SOLD:
      return `Terjual kepada ${
        state.highestBidder?.displayName ?? 'pemenang'
      }. UNDO BID dapat mem-fallback pemenang ke peringkat berikutnya.`;
    case AUCTION_STATUS.CANCELLED:
      return 'Lelang dibatalkan tanpa pemenang. Siapkan item berikutnya lalu tekan START.';
    case AUCTION_STATUS.IDLE:
    default:
      return 'Isi pengaturan item lalu tekan START untuk memulai lelang.';
  }
}

/**
 * Host Dashboard (`/dashboard`): kontrol lelang, simulator, manual bid,
 * live feed, leaderboard + KICK, blacklist, dan riwayat/export CSV.
 */
export default function Dashboard() {
  const [form, setForm] = useState(DEFAULT_AUCTION_FORM);
  const [formError, setFormError] = useState('');
  const [feed, setFeed] = useState([]);
  const [busyAction, setBusyAction] = useState(null);
  const [ackError, setAckError] = useState(null);
  const [kickTarget, setKickTarget] = useState(null);

  const feedSeqRef = useRef(0);
  const busyRef = useRef(null);
  const activeAuctionRef = useRef(null);

  const pushFeed = useCallback((entry) => {
    feedSeqRef.current += 1;
    const key = `${entry.type}-${feedSeqRef.current}`;
    setFeed((previous) => [{ ...entry, key }, ...previous].slice(0, 80));
  }, []);

  const handleBidAccepted = useCallback(
    (payload) => {
      const bid = payload?.bid;
      if (!bid) return;
      pushFeed({
        type: 'accepted',
        platform: bid.platform,
        username: bid.username,
        displayName: bid.displayName,
        message: bid.rawMessage,
        amount: bid.amount,
        isBin: Boolean(payload.isBin),
        serverTimestamp: bid.serverTimestamp,
      });
    },
    [pushFeed],
  );

  const handleBidRejected = useCallback(
    (payload) => {
      if (!payload) return;
      pushFeed({
        type: 'rejected',
        platform: payload.platform,
        username: payload.username,
        displayName: payload.displayName,
        message: payload.message,
        reason: payload.reason,
        serverTimestamp: payload.serverTimestamp,
      });
    },
    [pushFeed],
  );

  const {
    connected,
    connectionError,
    state,
    remainingSeconds,
    connectors,
    blacklist,
    emitAction,
  } = useSocket('dashboard', {
    handlers: {
      onBidAccepted: handleBidAccepted,
      onBidRejected: handleBidRejected,
    },
  });

  const status = state.status ?? AUCTION_STATUS.IDLE;
  const isLive = status === AUCTION_STATUS.LIVE;
  const isPaused = status === AUCTION_STATUS.PAUSED;
  const isSold = status === AUCTION_STATUS.SOLD;
  const isActive = isActiveStatus(status);
  const hasBid = state.currentHighestBid !== null && state.currentHighestBid !== undefined;
  const threshold = Number.isFinite(state.antiSnipeThresholdSec)
    ? state.antiSnipeThresholdSec
    : 0;
  const timerDanger = isLive && threshold > 0 && remainingSeconds <= threshold;
  const duration = Number.isFinite(state.durationSeconds) && state.durationSeconds > 0
    ? state.durationSeconds
    : 0;
  const progress = duration > 0
    ? Math.min(100, Math.max(0, (remainingSeconds / duration) * 100))
    : 0;
  const canKick =
    connected && busyAction === null && isKickableStatus(status) && state.topBidders.length > 0;

  // Bersihkan Live Feed saat lelang baru dimulai (auctionId berbeda).
  useEffect(() => {
    if (isActiveStatus(state.status) && state.auctionId !== null) {
      if (activeAuctionRef.current !== null && activeAuctionRef.current !== state.auctionId) {
        setFeed([]);
      }
      activeAuctionRef.current = state.auctionId;
    }
  }, [state.status, state.auctionId]);

  // Tutup modal KICK bila status tidak lagi mengizinkan.
  useEffect(() => {
    if (kickTarget && !isKickableStatus(state.status)) {
      setKickTarget(null);
    }
  }, [state.status, kickTarget]);

  const runControlAction = useCallback(
    async (event, payload) => {
      if (busyRef.current) {
        return {
          ok: false,
          error: { code: 'BUSY', message: 'Masih memproses aksi lain' },
        };
      }
      busyRef.current = event;
      setBusyAction(event);
      setAckError(null);
      try {
        const response = await emitAction(event, payload);
        if (!response.ok) {
          setAckError({
            event,
            code: response.error.code,
            message: response.error.message,
          });
        }
        return response;
      } finally {
        busyRef.current = null;
        setBusyAction(null);
      }
    },
    [emitAction],
  );

  const handleStart = async () => {
    const built = buildStartPayload(form);
    if (!built.ok) {
      setFormError(built.error);
      return;
    }
    setFormError('');
    await runControlAction('auction:start', built.payload);
  };

  const handleKickConfirm = useCallback(
    (payload) => emitAction('auction:kick_bidder', payload),
    [emitAction],
  );

  const closeKickModal = useCallback(() => setKickTarget(null), []);

  const controlsDisabled = !connected || busyAction !== null;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-ink-950/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 xl:px-8">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-gold-300 to-gold-600 text-ink-950 shadow-gold">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-5 w-5"
              >
                <path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z" />
              </svg>
            </span>
            <div>
              <p className="text-base font-black tracking-tight text-slate-50">
                MultiBid <span className="text-gold-400">Live</span>
              </p>
              <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-slate-500">
                Host Dashboard
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <StatusBadge status={status} />
            <span
              role="status"
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${
                connected
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  connected ? 'animate-pulse bg-emerald-400' : 'bg-rose-400'
                }`}
                aria-hidden="true"
              />
              {connected ? 'Terhubung' : connectionError ? 'Terputus' : 'Menyambung…'}
            </span>
            <a
              href="/overlay"
              target="_blank"
              rel="noreferrer"
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4"
              >
                <rect x="3" y="4" width="18" height="13" rx="2.5" />
                <path d="M8 21h8M12 17v4" />
              </svg>
              Buka Overlay
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-6 xl:px-8">
        {!connected ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100"
          >
            <span className="font-semibold">Tidak terhubung ke server.</span>
            <span className="text-amber-100/80">
              Menyambung ulang otomatis…{connectionError ? ` (${connectionError})` : ''}
            </span>
          </div>
        ) : null}

        {ackError ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3.5 text-sm text-rose-100"
          >
            <div>
              <p className="font-semibold">
                Aksi gagal: {ACTION_LABELS[ackError.event] ?? ackError.event}
              </p>
              <p className="mt-0.5 text-rose-200/90">
                {ackError.message}{' '}
                <code className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[11px]">
                  {ackError.code}
                </code>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAckError(null)}
              className="shrink-0 rounded-lg border border-rose-400/30 px-2.5 py-1 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/20"
            >
              Tutup
            </button>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* ---------------------------------------------------------------- */}
          {/* Status lelang + kontrol utama                                    */}
          {/* ---------------------------------------------------------------- */}
          <section
            className="panel relative overflow-hidden p-5 sm:p-6 xl:col-span-8"
            aria-labelledby="auction-status-title"
          >
            <div
              className="pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full bg-gold-500/10 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <StatusBadge status={status} />
                    {state.auctionId !== null ? (
                      <span className="font-mono text-xs text-slate-500">
                        Auction #{state.auctionId}
                      </span>
                    ) : null}
                    {isPaused ? (
                      <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-amber-200">
                        Timer dibekukan
                      </span>
                    ) : null}
                  </div>
                  <h1
                    id="auction-status-title"
                    className="mt-3 max-w-2xl break-words text-2xl font-black tracking-tight text-slate-50 sm:text-3xl"
                  >
                    {state.itemName || 'Belum ada lelang aktif'}
                  </h1>
                  <p className="mt-1.5 max-w-2xl text-sm text-slate-400">{statusHint(state)}</p>
                </div>

                <div
                  className={`shrink-0 rounded-2xl border px-4 py-3 text-right ${
                    timerDanger
                      ? 'border-rose-400/40 bg-rose-500/10'
                      : 'border-white/10 bg-white/[0.035]'
                  }`}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Sisa Waktu
                  </p>
                  <p
                    data-testid="dashboard-timer"
                    className={`mt-1 font-mono text-3xl font-black tabular-nums sm:text-4xl ${
                      timerDanger
                        ? 'timer-danger'
                        : isActive
                          ? 'text-slate-50'
                          : 'text-slate-500'
                    }`}
                  >
                    {formatTimer(remainingSeconds)}
                  </p>
                  {timerDanger ? (
                    <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-rose-300">
                      Anti-snipe zone
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className={`h-full rounded-full transition-[width] duration-500 ease-linear ${
                    timerDanger
                      ? 'bg-rose-400'
                      : isPaused
                        ? 'bg-amber-400/70'
                        : 'bg-gradient-to-r from-gold-500 to-gold-300'
                  }`}
                  style={{ width: `${progress}%` }}
                />
              </div>

              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-gold-500/25 bg-gold-500/[0.07] p-4">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-gold-300/80">
                    Harga Berjalan
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-black text-gold-300">
                    {hasBid ? formatRupiah(state.currentHighestBid) : '—'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {hasBid
                      ? isSold
                        ? 'Harga akhir lelang'
                        : 'Bid valid tertinggi saat ini'
                      : typeof state.openBid === 'number'
                        ? `Bid pembuka ${formatRupiah(state.openBid)}`
                        : 'Belum ada bid'}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                    Minimum Bid Berikutnya
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-black text-slate-100">
                    {isActive && typeof state.minNextBid === 'number'
                      ? formatRupiah(state.minNextBid)
                      : '—'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {isActive
                      ? hasBid
                        ? 'Harga tertinggi + bid increment'
                        : 'Bid pertama = open bid'
                      : 'Tersedia saat lelang LIVE/PAUSED'}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                    Harga BIN
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-black text-slate-100">
                    {typeof state.binPrice === 'number' ? formatRupiah(state.binPrice) : 'Tidak aktif'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {typeof state.binPrice === 'number'
                      ? 'Nominal ≥ BIN langsung SOLD'
                      : 'Isi harga BIN di form untuk mengaktifkan'}
                  </p>
                </div>
              </div>

              {state.highestBidder ? (
                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    {isSold ? 'Pemenang' : 'Penawar Tertinggi'}
                  </span>
                  <PlatformBadge platform={state.highestBidder.platform} size="sm" />
                  <span className="text-sm font-semibold text-slate-100">
                    {state.highestBidder.displayName}
                  </span>
                  <span className="text-xs text-slate-500">@{state.highestBidder.username}</span>
                </div>
              ) : null}

              <div className="mt-5 border-t border-white/10 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Kontrol Lelang
                  </p>
                  {busyAction ? (
                    <span role="status" className="text-xs font-medium text-gold-300">
                      Memproses {ACTION_LABELS[busyAction] ?? busyAction}…
                    </span>
                  ) : null}
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                  <button
                    type="button"
                    onClick={handleStart}
                    disabled={controlsDisabled || isActive}
                    title={
                      isActive
                        ? 'START hanya aktif saat IDLE, SOLD, atau CANCELLED'
                        : 'Mulai lelang dengan pengaturan di form'
                    }
                    className="btn-primary"
                  >
                    START
                  </button>
                  <button
                    type="button"
                    onClick={() => runControlAction('auction:pause')}
                    disabled={controlsDisabled || !isLive}
                    title="Bekukan timer (hanya saat LIVE)"
                    className="btn-secondary"
                  >
                    PAUSE
                  </button>
                  <button
                    type="button"
                    onClick={() => runControlAction('auction:resume')}
                    disabled={controlsDisabled || !isPaused}
                    title="Lanjutkan timer (hanya saat PAUSED)"
                    className="btn-success"
                  >
                    RESUME
                  </button>
                  <button
                    type="button"
                    onClick={() => runControlAction('auction:stop')}
                    disabled={controlsDisabled || !isActive}
                    title="Hentikan lelang: ada bid → SOLD, tanpa bid → CANCELLED"
                    className="btn-danger"
                  >
                    STOP
                  </button>
                  <button
                    type="button"
                    onClick={() => runControlAction('auction:reset_timer')}
                    disabled={controlsDisabled || !isActive}
                    title="Kembalikan sisa waktu ke durasi awal lelang"
                    className="btn-secondary"
                  >
                    RESET TIMER
                  </button>
                  <button
                    type="button"
                    onClick={() => runControlAction('auction:undo_bid')}
                    disabled={
                      controlsDisabled || !isUndoableStatus(status) || !hasBid
                    }
                    title={
                      hasBid
                        ? 'Batalkan bid valid tertinggi (fallback saat SOLD)'
                        : 'Belum ada bid yang dapat dibatalkan'
                    }
                    className="btn-secondary"
                  >
                    UNDO BID
                  </button>
                </div>

                <p className="mt-3 text-xs leading-relaxed text-slate-500">
                  Tombol nonaktif otomatis bila status tidak sesuai. Saat <strong>SOLD</strong>,{' '}
                  <strong>UNDO BID</strong> mem-fallback pemenang ke penawar tertinggi berikutnya
                  atau membatalkan lelang bila tidak ada bid tersisa.
                </p>
              </div>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* Leaderboard + KICK                                               */}
          {/* ---------------------------------------------------------------- */}
          <section
            className="panel flex flex-col p-5 sm:p-6 xl:col-span-4"
            aria-labelledby="leaderboard-title"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="eyebrow">Peringkat Penawar</p>
                <h2 id="leaderboard-title" className="mt-1 text-lg font-bold text-slate-50">
                  Leaderboard
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  Top 3 penawar unik berdasarkan bid valid tertinggi.
                </p>
              </div>
              <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-400">
                Top 3
              </span>
            </div>

            <Leaderboard
              bidders={state.topBidders}
              onKick={setKickTarget}
              canKick={canKick}
              className="mt-5"
            />

            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              <strong className="text-slate-400">KICK</strong> menambahkan penawar ke blacklist dan
              membatalkan seluruh bid-nya di lelang aktif. Bila pemenang SOLD terkena KICK,
              pemenang berpindah ke penawar tertinggi berikutnya.
            </p>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* Konektor platform live                                           */}
          {/* ---------------------------------------------------------------- */}
          <div className="xl:col-span-12">
            <ConnectorPanel
              connectors={connectors}
              emitAction={emitAction}
              connected={connected}
            />
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Form pengaturan item                                             */}
          {/* ---------------------------------------------------------------- */}
          <div className="xl:col-span-7">
            <AuctionSetupForm
              form={form}
              onChange={setForm}
              error={formError}
              status={status}
            />
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Simulator + Manual Bid                                           */}
          {/* ---------------------------------------------------------------- */}
          <div className="space-y-6 xl:col-span-5">
            <SimulatorPanel emitAction={emitAction} connected={connected} />
            <ManualBidPanel
              emitAction={emitAction}
              status={status}
              connected={connected}
              minNextBid={state.minNextBid}
              binPrice={state.binPrice}
            />
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Live Feed                                                        */}
          {/* ---------------------------------------------------------------- */}
          <div className="xl:col-span-7">
            <LiveFeed items={feed} />
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Blacklist                                                        */}
          {/* ---------------------------------------------------------------- */}
          <div className="xl:col-span-5">
            <BlacklistPanel entries={blacklist} />
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Riwayat + Export CSV                                             */}
          {/* ---------------------------------------------------------------- */}
          <div className="xl:col-span-12">
            <HistoryPanel
              status={status}
              auctionId={state.auctionId}
              endedAt={state.endedAt}
            />
          </div>
        </div>

        <footer className="pb-2 pt-1 text-center text-xs text-slate-600">
          MultiBid Live · local-first · bind 127.0.0.1
        </footer>
      </main>

      <KickBidderModal
        target={kickTarget}
        onClose={closeKickModal}
        onConfirm={handleKickConfirm}
      />
    </div>
  );
}
