import { useCallback, useEffect, useRef, useState } from 'react';
import useSocket from '../hooks/useSocket';
import {
  apiUrl,
  authHeaders,
  getStoredHostKey,
  resolveMediaUrl,
  setStoredHostKey,
} from '../config/server';
import { useSettings } from '../context/SettingsContext';
import {
  AUCTION_STATUS,
  DEFAULT_CURRENCY,
  DEFAULT_SETTINGS,
  isActiveStatus,
  isKickableStatus,
  isUndoableStatus,
} from '../utils/constants';
import { buildStartPayload, DEFAULT_AUCTION_FORM } from '../utils/auctionForm';
import { formatAmountWithCurrency, formatTimer } from '../utils/format';
import StatusBadge from '../components/StatusBadge';
import PlatformBadge from '../components/PlatformBadge';
import CurrencyAmount from '../components/CurrencyAmount';
import Leaderboard from '../components/Leaderboard';
import HostUnlockScreen from '../components/dashboard/HostUnlockScreen';
import AuctionSetupForm from '../components/dashboard/AuctionSetupForm';
import AppearancePanel from '../components/dashboard/AppearancePanel';
import SimulatorPanel from '../components/dashboard/SimulatorPanel';
import ManualBidPanel from '../components/dashboard/ManualBidPanel';
import LiveFeed from '../components/dashboard/LiveFeed';
import BlacklistPanel from '../components/dashboard/BlacklistPanel';
import HistoryPanel from '../components/dashboard/HistoryPanel';
import ConnectorPanel from '../components/dashboard/ConnectorPanel';
import KickBidderModal from '../components/dashboard/KickBidderModal';

const WORKSPACE_TABS = Object.freeze([
  { id: 'feed', idLabel: 'Live Feed', enLabel: 'Live Feed' },
  { id: 'setup', idLabel: 'Setup Item', enLabel: 'Item Setup' },
  { id: 'appearance', idLabel: 'Tampilan', enLabel: 'Appearance' },
  { id: 'connectors', idLabel: 'Konektor', enLabel: 'Connectors' },
  { id: 'sim', idLabel: 'Simulator', enLabel: 'Simulator' },
  { id: 'history', idLabel: 'Riwayat', enLabel: 'History' },
]);

function getActionLabel(event, language) {
  if (language === 'en') {
    const enMap = {
      'auction:start': 'Start auction',
      'auction:pause': 'Pause auction',
      'auction:resume': 'Resume auction',
      'auction:stop': 'Stop auction',
      'auction:reset_timer': 'Reset timer',
      'auction:undo_bid': 'Undo bid',
      'auction:kick_bidder': 'Kick bidder',
      'auction:manual_bid': 'Manual bid',
      'simulator:send': 'Send simulator comment',
      'settings:update': 'Update settings',
    };
    return enMap[event] ?? event;
  }
  const idMap = {
    'auction:start': 'Mulai lelang',
    'auction:pause': 'Jeda lelang',
    'auction:resume': 'Lanjutkan lelang',
    'auction:stop': 'Hentikan lelang',
    'auction:reset_timer': 'Reset timer',
    'auction:undo_bid': 'Undo bid',
    'auction:kick_bidder': 'Kick penawar',
    'auction:manual_bid': 'Manual bid',
    'simulator:send': 'Kirim komentar simulator',
    'settings:update': 'Simpan pengaturan',
  };
  return idMap[event] ?? event;
}

function getStatusHint(state, t, language) {
  switch (state.status) {
    case AUCTION_STATUS.LIVE:
      return t('stage.hintLive');
    case AUCTION_STATUS.PAUSED:
      return t('stage.hintPaused');
    case AUCTION_STATUS.SOLD:
      return t('stage.hintSold', {
        name: state.highestBidder?.displayName ?? (language === 'en' ? 'winner' : 'pemenang'),
      });
    case AUCTION_STATUS.CANCELLED:
      return t('stage.hintCancelled');
    case AUCTION_STATUS.IDLE:
    default:
      return t('stage.hintIdle');
  }
}

function HeaderCurrencyIndicator({ currency, onClick, label }) {
  const active = currency ?? DEFAULT_CURRENCY;
  const type = active.type ?? DEFAULT_CURRENCY.type;
  const rawValue =
    typeof active.value === 'string' && active.value.trim() !== ''
      ? active.value.trim()
      : DEFAULT_CURRENCY.value;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [type, rawValue]);

  const safeUrl = type === 'image' ? resolveMediaUrl(rawValue) : '';
  const showImage = type === 'image' && safeUrl !== '' && !imgFailed;

  return (
    <button
      type="button"
      data-testid="header-currency-button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs font-bold text-gold-300 transition hover:border-gold-400/40 hover:bg-gold-400/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70"
    >
      {showImage ? (
        <img
          src={safeUrl}
          alt=""
          onError={() => setImgFailed(true)}
          className="h-4 w-4 rounded-sm object-contain"
        />
      ) : (
        <span>{type === 'image' ? '¤' : rawValue}</span>
      )}
    </button>
  );
}

function StageItemPreview({ state, noActiveItemText }) {
  const mode = state.itemDisplayMode || 'text';
  const itemName = state.itemName || noActiveItemText;
  const resolvedUrl = resolveMediaUrl(state.itemImageUrl);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedUrl, state.auctionId]);

  const canShowImage = Boolean(resolvedUrl) && !imgFailed;

  if (mode === 'image_only' && canShowImage) {
    return (
      <div className="mt-3">
        <h1 id="auction-status-title" className="sr-only">
          {itemName}
        </h1>
        <div className="flex max-h-44 w-full items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-ink-950/80 p-2">
          <img
            src={resolvedUrl}
            alt={itemName}
            onError={() => setImgFailed(true)}
            className="max-h-40 w-auto max-w-full rounded-lg object-contain"
          />
        </div>
      </div>
    );
  }

  if (mode === 'image_text' && canShowImage) {
    return (
      <div className="mt-3 flex items-center gap-3">
        <img
          src={resolvedUrl}
          alt={itemName}
          onError={() => setImgFailed(true)}
          className="h-14 w-14 shrink-0 rounded-xl border border-white/10 bg-ink-950/80 object-cover"
        />
        <h1
          id="auction-status-title"
          className="min-w-0 break-words text-xl font-black tracking-tight text-slate-50 sm:text-2xl"
        >
          {itemName}
        </h1>
      </div>
    );
  }

  return (
    <h1
      id="auction-status-title"
      className="mt-2.5 break-words text-xl font-black tracking-tight text-slate-50 sm:text-2xl"
    >
      {itemName}
    </h1>
  );
}

function DashboardWorkspace({ hostKey, authRequired, onLock, onAuthError }) {
  const {
    settings: ctxSettings,
    setSettings: setCtxSettings,
    currency: ctxCurrency,
    language: ctxLanguage,
    t,
  } = useSettings();

  const [activeTab, setActiveTab] = useState('feed');
  const [form, setForm] = useState(DEFAULT_AUCTION_FORM);
  const [formError, setFormError] = useState('');
  const [feed, setFeed] = useState([]);
  const [busyAction, setBusyAction] = useState(null);
  const [ackError, setAckError] = useState(null);
  const [kickTarget, setKickTarget] = useState(null);
  const [copiedOverlay, setCopiedOverlay] = useState(false);

  const feedSeqRef = useRef(0);
  const busyRef = useRef(null);
  const activeAuctionRef = useRef(null);
  const copyTimerRef = useRef(null);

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
    authError,
    state,
    settings: socketSettings,
    remainingSeconds,
    connectors,
    blacklist,
    emitAction,
  } = useSocket('dashboard', {
    hostKey,
    handlers: {
      onBidAccepted: handleBidAccepted,
      onBidRejected: handleBidRejected,
    },
  });

  useEffect(() => {
    if (socketSettings && typeof socketSettings === 'object') {
      setCtxSettings(socketSettings);
    }
  }, [socketSettings, setCtxSettings]);

  useEffect(() => {
    if (authError) {
      onAuthError?.();
    }
  }, [authError, onAuthError]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeSettings = ctxSettings ?? socketSettings ?? DEFAULT_SETTINGS;
  const language = ctxLanguage === 'en' ? 'en' : 'id';
  const currency = ctxCurrency ?? activeSettings.currency ?? DEFAULT_CURRENCY;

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
  const duration =
    Number.isFinite(state.durationSeconds) && state.durationSeconds > 0
      ? state.durationSeconds
      : 0;
  const progress =
    duration > 0 ? Math.min(100, Math.max(0, (remainingSeconds / duration) * 100)) : 0;
  const canKick =
    connected && busyAction === null && isKickableStatus(status) && state.topBidders.length > 0;

  useEffect(() => {
    if (isActiveStatus(state.status) && state.auctionId !== null) {
      if (activeAuctionRef.current !== null && activeAuctionRef.current !== state.auctionId) {
        setFeed([]);
      }
      activeAuctionRef.current = state.auctionId;
    }
  }, [state.status, state.auctionId]);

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
          error: {
            code: 'BUSY',
            message: language === 'en' ? 'Another action is in progress' : 'Masih memproses aksi lain',
          },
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
    [emitAction, language],
  );

  const handleStart = async () => {
    const built = buildStartPayload(form);
    if (!built.ok) {
      setFormError(built.error);
      setActiveTab('setup');
      return;
    }
    setFormError('');
    await runControlAction('auction:start', built.payload);
  };

  const handleLanguageSwitch = async (nextLang) => {
    if (nextLang === language) return;
    await runControlAction('settings:update', { language: nextLang });
  };

  const handleCopyOverlayUrl = async () => {
    const overlayUrl = `${window.location.origin}/overlay`;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(overlayUrl);
      } else {
        return;
      }
      setCopiedOverlay(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedOverlay(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      // Clipboard blocked in unsupported context; keep UI silent without crashing.
    }
  };

  const handleKickConfirm = useCallback(
    (payload) => emitAction('auction:kick_bidder', payload),
    [emitAction],
  );

  const closeKickModal = useCallback(() => setKickTarget(null), []);

  const controlsDisabled = !connected || busyAction !== null;
  const connectedConnectorsCount = ['youtube', 'tiktok', 'twitch'].filter(
    (p) => connectors?.[p]?.status === 'CONNECTED',
  ).length;

  const openingBidFormatted =
    typeof state.openBid === 'number'
      ? formatAmountWithCurrency(state.openBid, currency)
      : null;

  return (
    <div className="min-h-screen overflow-x-clip bg-ink-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-ink-950/90 backdrop-blur-xl">
        <div className="mx-auto flex min-h-[4rem] max-w-[1680px] flex-wrap items-center justify-between gap-2.5 px-4 py-2 sm:px-5 lg:flex-nowrap">
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-gold-300 to-gold-600 text-ink-950 shadow-gold">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-4 w-4"
              >
                <path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z" />
              </svg>
            </span>
            <p className="whitespace-nowrap text-sm font-black tracking-tight text-slate-50 sm:text-base">
              MultiBid <span className="text-gold-400">Live</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
            <span
              role="status"
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold ${
                connected
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connected ? 'animate-pulse bg-emerald-400' : 'bg-rose-400'
                }`}
                aria-hidden="true"
              />
              {connected
                ? t('header.connected')
                : connectionError
                  ? t('header.disconnected')
                  : t('header.connecting')}
            </span>

            <HeaderCurrencyIndicator
              currency={currency}
              onClick={() => setActiveTab('appearance')}
              label={
                language === 'en'
                  ? 'Open appearance & currency settings'
                  : 'Buka pengaturan tampilan & mata uang'
              }
            />

            <div
              className="inline-flex h-8 shrink-0 items-center rounded-lg border border-white/10 bg-ink-900 p-0.5"
              role="group"
              aria-label={t('appearance.language')}
            >
              {['id', 'en'].map((lang) => {
                const active = language === lang;
                return (
                  <button
                    key={lang}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleLanguageSwitch(lang)}
                    disabled={!connected || busyAction !== null}
                    className={`h-full rounded-md px-2 text-[11px] font-bold transition ${
                      active
                        ? 'bg-gold-500 text-ink-950'
                        : 'text-slate-400 hover:text-slate-100'
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {lang === 'id' ? t('header.langId') : t('header.langEn')}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleCopyOverlayUrl}
              className="btn-secondary h-8 shrink-0 px-2.5 py-0 text-xs whitespace-nowrap"
            >
              {copiedOverlay ? t('header.overlayCopied') : t('header.copyOverlayUrl')}
            </button>

            <a
              href="/overlay"
              target="_blank"
              rel="noreferrer"
              className="btn-secondary h-8 shrink-0 px-2.5 py-0 text-xs whitespace-nowrap"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="h-3.5 w-3.5"
              >
                <rect x="3" y="4" width="18" height="13" rx="2.5" />
                <path d="M8 21h8M12 17v4" />
              </svg>
              {t('header.openOverlay')}
            </a>

            {authRequired ? (
              <button
                type="button"
                onClick={onLock}
                className="btn-danger h-8 shrink-0 px-2.5 py-0 text-xs whitespace-nowrap"
              >
                {language === 'en' ? 'Lock' : 'Kunci'}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1680px] flex-col gap-3 p-4 lg:h-[calc(100vh-4rem)] lg:overflow-hidden lg:p-5">
        {!connected ? (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-100 sm:text-sm"
          >
            <span className="font-semibold">{t('header.reconnectingAlert')}</span>
            <span className="text-amber-100/80">
              {t('header.reconnectingDetail')}
              {connectionError ? ` (${connectionError})` : ''}
            </span>
          </div>
        ) : null}

        {ackError ? (
          <div
            role="alert"
            className="flex shrink-0 items-start justify-between gap-4 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-100 sm:text-sm"
          >
            <div>
              <p className="font-semibold">
                {t('stage.actionFailed', {
                  action: getActionLabel(ackError.event, language),
                })}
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
              {t('common.close')}
            </button>
          </div>
        ) : null}

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
          {/* ---------------------------------------------------------------- */}
          {/* Left column: Pinned Live Stage + Compact Top 3 Leaderboard       */}
          {/* ---------------------------------------------------------------- */}
          <div className="scroll-slim flex min-h-0 flex-col gap-3 lg:col-span-5 lg:overflow-y-auto lg:pb-4 lg:pr-1">
            <section
              className="panel relative shrink-0 overflow-hidden p-4"
              aria-labelledby="auction-status-title"
            >
              <div
                className="pointer-events-none absolute -right-24 -top-28 h-60 w-60 rounded-full bg-gold-500/10 blur-3xl"
                aria-hidden="true"
              />
              <div className="relative">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={status} size="sm" />
                    {state.auctionId !== null ? (
                      <span className="font-mono text-xs text-slate-500">
                        #{state.auctionId}
                      </span>
                    ) : null}
                    {isPaused ? (
                      <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-200">
                        {t('stage.timerFrozen')}
                      </span>
                    ) : null}
                  </div>
                  <p className="eyebrow">{t('stage.eyebrow')}</p>
                </div>

                <StageItemPreview
                  state={state}
                  noActiveItemText={t('stage.noActiveItem')}
                />
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {getStatusHint(state, t, language)}
                </p>

                {/* Timer + Progress + Anti-snipe zone */}
                <div
                  className={`mt-3 rounded-xl border px-3.5 py-2 ${
                    timerDanger
                      ? 'border-rose-400/40 bg-rose-500/10'
                      : 'border-white/10 bg-ink-950/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                        {t('stage.timeLeft')}
                      </p>
                      {timerDanger ? (
                        <p className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-300">
                          {t('stage.antiSnipeZone')}
                        </p>
                      ) : null}
                    </div>
                    <p
                      data-testid="dashboard-timer"
                      className={`font-mono text-3xl font-black tabular-nums leading-none ${
                        timerDanger
                          ? 'timer-danger'
                          : isActive
                            ? 'text-slate-50'
                            : 'text-slate-500'
                      }`}
                    >
                      {formatTimer(remainingSeconds)}
                    </p>
                  </div>
                  <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/[0.07]">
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
                </div>

                {/* Prices */}
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="rounded-xl border border-gold-500/25 bg-gold-500/[0.07] p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gold-300/80">
                      {t('stage.currentPrice')}
                    </p>
                    <p className="mt-1 font-mono text-lg font-black text-gold-300">
                      <CurrencyAmount amount={hasBid ? state.currentHighestBid : null} />
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                      {hasBid
                        ? isSold
                          ? t('stage.finalPriceHint')
                          : t('stage.highestValidBidHint')
                        : openingBidFormatted
                          ? t('stage.openingBidHint', { amount: openingBidFormatted })
                          : t('stage.noBidsYet')}
                    </p>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                      {t('stage.minNextBid')}
                    </p>
                    <p className="mt-1 font-mono text-lg font-black text-slate-100">
                      <CurrencyAmount
                        amount={isActive && typeof state.minNextBid === 'number' ? state.minNextBid : null}
                      />
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                      {isActive
                        ? hasBid
                          ? t('stage.minNextBidIncrementHint')
                          : t('stage.minNextBidFirstHint')
                        : t('stage.minNextBidInactiveHint')}
                    </p>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                      {t('stage.binPrice')}
                    </p>
                    <p className="mt-1 font-mono text-lg font-black text-slate-100">
                      <CurrencyAmount
                        amount={typeof state.binPrice === 'number' ? state.binPrice : null}
                        fallback={t('common.inactive')}
                      />
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                      {typeof state.binPrice === 'number'
                        ? t('stage.binActiveHint')
                        : t('stage.binInactiveHint')}
                    </p>
                  </div>
                </div>

                {/* Highest bidder pill */}
                {state.highestBidder ? (
                  <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {isSold ? t('stage.winner') : t('stage.highestBidder')}
                    </span>
                    <PlatformBadge platform={state.highestBidder.platform} size="sm" />
                    <span className="truncate text-sm font-semibold text-slate-100">
                      {state.highestBidder.displayName}
                    </span>
                    <span className="truncate text-xs text-slate-500">
                      @{state.highestBidder.username}
                    </span>
                  </div>
                ) : null}

                {/* 6 Control Buttons */}
                <div className="mt-3 border-t border-white/10 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {t('stage.controls')}
                    </p>
                    {busyAction ? (
                      <span role="status" className="text-xs font-medium text-gold-300">
                        {t('stage.processing', {
                          action: getActionLabel(busyAction, language),
                        })}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      onClick={handleStart}
                      disabled={controlsDisabled || isActive}
                      className="btn-primary px-3 py-2 text-xs"
                    >
                      {t('stage.start')}
                    </button>
                    <button
                      type="button"
                      onClick={() => runControlAction('auction:pause')}
                      disabled={controlsDisabled || !isLive}
                      className="btn-secondary px-3 py-2 text-xs"
                    >
                      {t('stage.pause')}
                    </button>
                    <button
                      type="button"
                      onClick={() => runControlAction('auction:resume')}
                      disabled={controlsDisabled || !isPaused}
                      className="btn-success px-3 py-2 text-xs"
                    >
                      {t('stage.resume')}
                    </button>
                    <button
                      type="button"
                      onClick={() => runControlAction('auction:stop')}
                      disabled={controlsDisabled || !isActive}
                      className="btn-danger px-3 py-2 text-xs"
                    >
                      {t('stage.stop')}
                    </button>
                    <button
                      type="button"
                      onClick={() => runControlAction('auction:reset_timer')}
                      disabled={controlsDisabled || !isActive}
                      className="btn-secondary px-3 py-2 text-xs"
                    >
                      {t('stage.resetTimer')}
                    </button>
                    <button
                      type="button"
                      onClick={() => runControlAction('auction:undo_bid')}
                      disabled={controlsDisabled || !isUndoableStatus(status) || !hasBid}
                      className="btn-secondary px-3 py-2 text-xs"
                    >
                      {t('stage.undoBid')}
                    </button>
                  </div>

                  <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500">
                    {t('stage.controlsFootnote')}
                  </p>
                </div>
              </div>
            </section>

            <section
              className="panel shrink-0 p-4"
              aria-labelledby="leaderboard-title"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="eyebrow">{t('leaderboard.eyebrow')}</p>
                  <h2 id="leaderboard-title" className="mt-0.5 text-base font-bold text-slate-50">
                    {t('leaderboard.title')}
                  </h2>
                </div>
                <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-slate-400">
                  {t('leaderboard.topBadge')}
                </span>
              </div>

              <Leaderboard
                bidders={state.topBidders}
                onKick={setKickTarget}
                canKick={canKick}
                className="mt-3"
              />

              <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                {t('leaderboard.footnote')}
              </p>
            </section>
          </div>

          {/* ---------------------------------------------------------------- */}
          {/* Right column: Tabbed Workspace                                   */}
          {/* ---------------------------------------------------------------- */}
          <div className="flex min-h-0 flex-col lg:col-span-7 lg:overflow-hidden">
            <div
              role="tablist"
              aria-label={t('tabs.ariaLabel')}
              className="scroll-slim flex shrink-0 items-center gap-1.5 overflow-x-auto rounded-2xl border border-white/10 bg-ink-900/95 p-1.5"
            >
              {WORKSPACE_TABS.map((tab) => {
                const selected = activeTab === tab.id;
                const label = language === 'en' ? tab.enLabel : tab.idLabel;
                return (
                  <button
                    key={tab.id}
                    id={`workspace-tab-${tab.id}`}
                    role="tab"
                    type="button"
                    aria-selected={selected}
                    aria-controls={`workspace-panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70 ${
                      selected
                        ? 'border-gold-400/45 bg-gold-500/15 text-gold-300'
                        : 'border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
                    }`}
                  >
                    <span>{label}</span>
                    {tab.id === 'feed' && feed.length > 0 ? (
                      <span className="rounded-full bg-white/10 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-200">
                        {feed.length}
                      </span>
                    ) : null}
                    {tab.id === 'connectors' && connectedConnectorsCount > 0 ? (
                      <span className="rounded-full bg-emerald-400/20 px-1.5 py-0.5 font-mono text-[10px] leading-none text-emerald-200">
                        {connectedConnectorsCount}/3
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div
              role="tabpanel"
              id={`workspace-panel-${activeTab}`}
              aria-labelledby={`workspace-tab-${activeTab}`}
              className="scroll-slim mt-3 min-h-0 flex-1 space-y-4 lg:overflow-y-auto lg:pb-4 lg:pr-1"
            >
              {activeTab === 'feed' ? <LiveFeed items={feed} /> : null}

              {activeTab === 'setup' ? (
                <AuctionSetupForm
                  form={form}
                  onChange={setForm}
                  error={formError}
                  status={status}
                  hostKey={hostKey}
                />
              ) : null}

              {activeTab === 'appearance' ? (
                <AppearancePanel
                  settings={activeSettings}
                  emitAction={emitAction}
                  connected={connected}
                  hostKey={hostKey}
                />
              ) : null}

              {activeTab === 'connectors' ? (
                <ConnectorPanel
                  connectors={connectors}
                  emitAction={emitAction}
                  connected={connected}
                />
              ) : null}

              {activeTab === 'sim' ? (
                <>
                  <SimulatorPanel emitAction={emitAction} connected={connected} />
                  <ManualBidPanel
                    emitAction={emitAction}
                    status={status}
                    connected={connected}
                    minNextBid={state.minNextBid}
                    binPrice={state.binPrice}
                  />
                </>
              ) : null}

              {activeTab === 'history' ? (
                <>
                  <HistoryPanel
                    status={status}
                    auctionId={state.auctionId}
                    endedAt={state.endedAt}
                    hostKey={hostKey}
                  />
                  <BlacklistPanel entries={blacklist} hostKey={hostKey} />
                </>
              ) : null}
            </div>
          </div>
        </div>
      </main>

      <KickBidderModal
        target={kickTarget}
        onClose={closeKickModal}
        onConfirm={handleKickConfirm}
      />
    </div>
  );
}

/**
 * Host Dashboard (`/dashboard`): gerbang autentikasi `HOST_KEY` +
 * Broadcast Control Room 2-kolom dengan workspace bertab.
 */
export default function Dashboard() {
  const { hostKey: ctxHostKey, setHostKey: setCtxHostKey, t } = useSettings();
  const [authStatus, setAuthStatus] = useState('checking'); // 'checking' | 'open' | 'locked' | 'unlocked'
  const [authRequired, setAuthRequired] = useState(false);
  const [activeHostKey, setActiveHostKey] = useState(() => ctxHostKey || getStoredHostKey());
  const [unlockError, setUnlockError] = useState(null);
  const mountedRef = useRef(true);

  const persistHostKey = useCallback(
    (nextKey) => {
      const normalized = typeof nextKey === 'string' ? nextKey.trim() : '';
      setActiveHostKey(normalized);
      setCtxHostKey(normalized);
      setStoredHostKey(normalized);
    },
    [setCtxHostKey],
  );

  useEffect(() => {
    mountedRef.current = true;
    const initialKey = (ctxHostKey || getStoredHostKey() || '').trim();

    async function checkAuth() {
      let required = false;
      try {
        const res = await fetch(apiUrl('/api/auth/status'));
        if (!res || !res.ok) {
          if (mountedRef.current) {
            if (initialKey) {
              const detail = res?.status ? ` (HTTP ${res.status})` : '';
              setAuthRequired(true);
              setUnlockError(`${t('header.reconnectingAlert')}${detail}`);
              setAuthStatus('locked');
            } else {
              setAuthRequired(false);
              setAuthStatus('open');
            }
          }
          return;
        }
        const data = await res.json().catch(() => null);
        required = data?.required === true;
      } catch (err) {
        if (mountedRef.current) {
          if (initialKey) {
            const detail = err?.message ? ` (${err.message})` : '';
            setAuthRequired(true);
            setUnlockError(`${t('header.reconnectingAlert')}${detail}`);
            setAuthStatus('locked');
          } else {
            setAuthRequired(false);
            setAuthStatus('open');
          }
        }
        return;
      }

      if (!required) {
        if (mountedRef.current) {
          setAuthRequired(false);
          setAuthStatus('open');
        }
        return;
      }

      if (mountedRef.current) {
        setAuthRequired(true);
      }

      if (!initialKey) {
        if (mountedRef.current) {
          setAuthStatus('locked');
        }
        return;
      }

      try {
        const verifyRes = await fetch(apiUrl('/api/auth/verify'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(initialKey),
          },
          body: JSON.stringify({ hostKey: initialKey }),
        });

        if (!mountedRef.current) return;
        if (verifyRes && verifyRes.ok) {
          persistHostKey(initialKey);
          setUnlockError(null);
          setAuthStatus('unlocked');
        } else if (verifyRes && verifyRes.status === 401) {
          persistHostKey('');
          setUnlockError(t('unlock.invalidKey'));
          setAuthStatus('locked');
        } else {
          const detail = verifyRes?.status ? ` (HTTP ${verifyRes.status})` : '';
          setUnlockError(`${t('header.reconnectingAlert')}${detail}`);
          setAuthStatus('locked');
        }
      } catch (err) {
        if (mountedRef.current) {
          const detail = err?.message ? ` (${err.message})` : '';
          setUnlockError(`${t('header.reconnectingAlert')}${detail}`);
          setAuthStatus('locked');
        }
      }
    }

    void checkAuth();
    return () => {
      mountedRef.current = false;
    };
    // Run only once on mount to gate socket creation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUnlock = useCallback(
    async (candidateKey) => {
      const trimmed = typeof candidateKey === 'string' ? candidateKey.trim() : '';
      if (!trimmed) {
        return { ok: false, error: t('unlock.invalidKey') };
      }

      const response = await fetch(apiUrl('/api/auth/verify'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(trimmed),
        },
        body: JSON.stringify({ hostKey: trimmed }),
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          data && data.error && typeof data.error.message === 'string'
            ? data.error.message
            : t('unlock.invalidKey');
        return { ok: false, error: message };
      }

      persistHostKey(trimmed);
      setUnlockError(null);
      setAuthStatus('unlocked');
      return { ok: true };
    },
    [persistHostKey, t],
  );

  const handleLock = useCallback(() => {
    persistHostKey('');
    setUnlockError(null);
    setAuthStatus('locked');
  }, [persistHostKey]);

  const handleAuthError = useCallback(() => {
    persistHostKey('');
    setAuthRequired(true);
    setUnlockError(t('unlock.invalidKey'));
    setAuthStatus('locked');
  }, [persistHostKey, t]);

  if (authStatus === 'checking') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-ink-950 px-4 text-sm text-slate-400">
        {t('common.loading')}
      </main>
    );
  }

  if (authStatus === 'locked') {
    return <HostUnlockScreen onUnlock={handleUnlock} error={unlockError} />;
  }

  return (
    <DashboardWorkspace
      hostKey={activeHostKey}
      authRequired={authRequired}
      onLock={handleLock}
      onAuthError={handleAuthError}
    />
  );
}
