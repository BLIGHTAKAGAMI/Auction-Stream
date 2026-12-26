import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSocket from '../hooks/useSocket';
import SettingsContext from '../context/SettingsContext';
import { resolveMediaUrl } from '../config/server';
import {
  AUCTION_STATUS,
  DEFAULT_CURRENCY,
  DEFAULT_OVERLAY,
  DEFAULT_SETTINGS,
  ITEM_DISPLAY_MODES,
  OVERLAY_POSITIONS,
} from '../utils/constants';
import { formatTimer } from '../utils/format';
import { playSound } from '../utils/sound';
import { translate } from '../i18n';
import CurrencyAmount from '../components/CurrencyAmount';
import PlatformBadge from '../components/PlatformBadge';
import Leaderboard from '../components/Leaderboard';
import ConfettiEffect from '../components/ConfettiEffect';

const SOLD_REASON_KEYS = Object.freeze({
  TIMER: 'overlay.soldReasonTimer',
  BIN: 'overlay.soldReasonBin',
  HOST_STOP: 'overlay.soldReasonHostStop',
  FALLBACK: 'overlay.soldReasonFallback',
});

const RECENT_BID_MS = 2600;
const EXTENSION_NOTICE_MS = 4500;

function normalizeOverlaySettings(raw) {
  if (!raw || typeof raw !== 'object') return DEFAULT_SETTINGS;
  const position = OVERLAY_POSITIONS.includes(raw.overlay?.position)
    ? raw.overlay.position
    : DEFAULT_OVERLAY.position;

  return {
    language: raw.language === 'en' ? 'en' : 'id',
    currency:
      raw.currency && typeof raw.currency === 'object'
        ? { ...DEFAULT_CURRENCY, ...raw.currency }
        : DEFAULT_CURRENCY,
    overlay: {
      position,
      compact: Boolean(raw.overlay?.compact),
    },
  };
}

/**
 * OBS Browser Source Overlay (`/overlay`).
 * Root transparan, tanpa scrollbar, aman untuk 1920×1080. Seluruh tampilan
 * diturunkan dari snapshot `state:update` dan `settings:update` sehingga pulih
 * otomatis setelah reconnect.
 */
export default function Overlay() {
  const [pricePulseKey, setPricePulseKey] = useState(0);
  const [recentBid, setRecentBid] = useState(null);
  const [extensionNotice, setExtensionNotice] = useState(null);
  const [soldReason, setSoldReason] = useState(null);
  const [celebrationKey, setCelebrationKey] = useState(0);
  const [itemImageFailed, setItemImageFailed] = useState(false);

  const recentTimerRef = useRef(null);
  const extensionTimerRef = useRef(null);
  const extensionSeqRef = useRef(0);

  const clearRecentTimer = useCallback(() => {
    if (recentTimerRef.current !== null) {
      clearTimeout(recentTimerRef.current);
      recentTimerRef.current = null;
    }
  }, []);

  const clearExtensionTimer = useCallback(() => {
    if (extensionTimerRef.current !== null) {
      clearTimeout(extensionTimerRef.current);
      extensionTimerRef.current = null;
    }
  }, []);

  const handleBidAccepted = useCallback(
    (payload) => {
      const bid = payload?.bid;
      if (!bid) return;
      setPricePulseKey((value) => value + 1);

      // BIN langsung menuju layar SOLD; SFX bid dilewati agar tidak menumpuk SFX sold.
      if (payload.isBin) return;

      playSound('bid');
      clearRecentTimer();
      setRecentBid({
        id: `${bid.id ?? bid.serverTimestamp ?? 'bid'}-${bid.serverTimestamp ?? ''}`,
        displayName: bid.displayName || bid.username,
        username: bid.username,
        platform: bid.platform,
        amount: bid.amount,
      });
      recentTimerRef.current = setTimeout(() => {
        setRecentBid(null);
        recentTimerRef.current = null;
      }, RECENT_BID_MS);
    },
    [clearRecentTimer],
  );

  const handleTimerExtended = useCallback(
    (payload) => {
      if (!payload) return;
      playSound('extend');
      extensionSeqRef.current += 1;
      setExtensionNotice({
        seq: extensionSeqRef.current,
        addedSeconds: payload.addedSeconds ?? 0,
      });
      clearExtensionTimer();
      extensionTimerRef.current = setTimeout(() => {
        setExtensionNotice(null);
        extensionTimerRef.current = null;
      }, EXTENSION_NOTICE_MS);
    },
    [clearExtensionTimer],
  );

  const handleAuctionSold = useCallback(
    (payload) => {
      setSoldReason(payload?.reason ?? null);
      setCelebrationKey((value) => value + 1);
      clearRecentTimer();
      setRecentBid(null);
      clearExtensionTimer();
      setExtensionNotice(null);
      playSound('sold');
    },
    [clearRecentTimer, clearExtensionTimer],
  );

  const handleAuctionCancelled = useCallback(() => {
    setSoldReason(null);
    setCelebrationKey(0);
    clearRecentTimer();
    setRecentBid(null);
    clearExtensionTimer();
    setExtensionNotice(null);
  }, [clearRecentTimer, clearExtensionTimer]);

  const { state, remainingSeconds, settings } = useSocket('overlay', {
    handlers: {
      onBidAccepted: handleBidAccepted,
      onTimerExtended: handleTimerExtended,
      onAuctionSold: handleAuctionSold,
      onAuctionCancelled: handleAuctionCancelled,
    },
  });

  const activeSettings = useMemo(() => normalizeOverlaySettings(settings), [settings]);
  const language = activeSettings.language;
  const currency = activeSettings.currency;
  const overlayPosition = activeSettings.overlay.position;
  const overlayCompact = activeSettings.overlay.compact;

  const t = useCallback((key, params) => translate(language, key, params), [language]);

  const settingsContextValue = useMemo(
    () => ({
      settings: activeSettings,
      setSettings: () => {},
      language,
      currency,
      overlay: activeSettings.overlay,
      hostKey: '',
      setHostKey: () => {},
      t,
    }),
    [activeSettings, language, currency, t],
  );

  const status = state.status ?? AUCTION_STATUS.IDLE;
  const displayMode = ITEM_DISPLAY_MODES.includes(state.itemDisplayMode)
    ? state.itemDisplayMode
    : 'text';
  const safeItemImageUrl = resolveMediaUrl(state.itemImageUrl);
  const canShowItemImage =
    (displayMode === 'image_text' || displayMode === 'image_only') &&
    safeItemImageUrl !== '' &&
    !itemImageFailed;
  const itemName = state.itemName || t('overlay.defaultItemName');

  // Pastikan dokumen OBS benar-benar transparan tanpa scrollbar selama /overlay aktif.
  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    document.body.classList.add('overlay-mode');
    return () => {
      document.documentElement.classList.remove('overlay-mode');
      document.body.classList.remove('overlay-mode');
    };
  }, []);

  // Reset status gagal gambar setiap kali URL barang berubah.
  useEffect(() => {
    setItemImageFailed(false);
  }, [state.itemImageUrl]);

  // Reset tampilan transien saat masuk sesi lelang baru / kembali ke IDLE/CANCELLED.
  useEffect(() => {
    if (status === AUCTION_STATUS.LIVE || status === AUCTION_STATUS.PAUSED) {
      setSoldReason(null);
      setCelebrationKey(0);
      setPricePulseKey(0);
      setRecentBid(null);
      clearRecentTimer();
      setExtensionNotice(null);
      clearExtensionTimer();
    } else if (status === AUCTION_STATUS.IDLE || status === AUCTION_STATUS.CANCELLED) {
      setSoldReason(null);
      setCelebrationKey(0);
      setPricePulseKey(0);
      setRecentBid(null);
      clearRecentTimer();
      setExtensionNotice(null);
      clearExtensionTimer();
    }
  }, [status, state.auctionId, clearRecentTimer, clearExtensionTimer]);

  // Bersihkan seluruh timer saat unmount.
  useEffect(
    () => () => {
      clearRecentTimer();
      clearExtensionTimer();
    },
    [clearRecentTimer, clearExtensionTimer],
  );

  const isLive = status === AUCTION_STATUS.LIVE;
  const isPaused = status === AUCTION_STATUS.PAUSED;
  const isSold = status === AUCTION_STATUS.SOLD;
  const isHidden = !isLive && !isPaused && !isSold;

  if (isHidden) {
    return (
      <div
        className="overlay-root"
        data-testid="overlay-root"
        data-overlay-state="hidden"
        data-overlay-position={overlayPosition}
        data-overlay-compact={String(overlayCompact)}
      />
    );
  }

  if (isSold) {
    const winner = state.highestBidder;
    const kicker =
      soldReason === 'FALLBACK' ? t('overlay.fallbackKicker') : t('overlay.soldKicker');
    const reasonText = soldReason
      ? SOLD_REASON_KEYS[soldReason]
        ? t(SOLD_REASON_KEYS[soldReason])
        : soldReason
      : t('overlay.soldComplete');
    const showSoldHeading = displayMode !== 'image_only' || !canShowItemImage;

    return (
      <SettingsContext.Provider value={settingsContextValue}>
        <div
          className="overlay-root"
          data-testid="overlay-root"
          data-overlay-state="sold"
          data-overlay-position={overlayPosition}
          data-overlay-compact={String(overlayCompact)}
        >
          <ConfettiEffect
            key={`confetti-${state.auctionId ?? 'sold'}-${celebrationKey}`}
            active
            count={110}
            seed={(Number(state.auctionId) || 1) + celebrationKey * 17}
          />
          <div className="overlay-stage overlay-stage-sold">
            <section
              key={`sold-${state.auctionId ?? 'sold'}-${celebrationKey}`}
              className="overlay-sold-card"
              aria-live="polite"
              data-testid="overlay-sold-card"
            >
              <div className="overlay-sold-kicker">
                <span className="overlay-sold-spark" aria-hidden="true">
                  ✦
                </span>
                {kicker}
                <span className="overlay-sold-spark" aria-hidden="true">
                  ✦
                </span>
              </div>
              {canShowItemImage ? (
                <div className="overlay-sold-image-wrap">
                  <img
                    src={safeItemImageUrl}
                    alt={itemName}
                    className="overlay-sold-image"
                    onError={() => setItemImageFailed(true)}
                  />
                </div>
              ) : null}
              {showSoldHeading ? <h1 className="overlay-sold-item">{itemName}</h1> : null}
              <div className="overlay-sold-price" data-testid="overlay-sold-price">
                <CurrencyAmount amount={state.currentHighestBid} currency={currency} />
              </div>
              {winner ? (
                <div className="overlay-sold-winner">
                  <PlatformBadge platform={winner.platform} size="xl" />
                  <div className="min-w-0">
                    <div className="overlay-sold-name">{winner.displayName}</div>
                    <div className="overlay-sold-username">@{winner.username}</div>
                  </div>
                </div>
              ) : null}
              <div className="overlay-sold-reason">{reasonText}</div>
            </section>
          </div>
        </div>
      </SettingsContext.Provider>
    );
  }

  const hasBid = state.currentHighestBid !== null && state.currentHighestBid !== undefined;
  const threshold = Number.isFinite(state.antiSnipeThresholdSec)
    ? state.antiSnipeThresholdSec
    : 0;
  const timerDanger = isLive && threshold > 0 && remainingSeconds <= threshold;
  const highestBidder = state.highestBidder;
  const statusRegionLabel = language === 'en' ? 'Auction status' : 'Status lelang';
  const leaderboardRegionLabel = language === 'en' ? 'Top 3 bidders' : 'Top 3 penawar';

  return (
    <SettingsContext.Provider value={settingsContextValue}>
      <div
        className="overlay-root"
        data-testid="overlay-root"
        data-overlay-state={isPaused ? 'paused' : 'live'}
        data-overlay-position={overlayPosition}
        data-overlay-compact={String(overlayCompact)}
      >
        {recentBid ? (
          <div key={recentBid.id} className="overlay-bid-toast" data-testid="overlay-bid-toast">
            <span className="overlay-bid-toast-label">{t('overlay.bidToastLabel')}</span>
            <span className="overlay-bid-toast-amount">
              + <CurrencyAmount amount={recentBid.amount} currency={currency} />
            </span>
            <span className="overlay-bid-toast-name">{recentBid.displayName}</span>
          </div>
        ) : null}

        <div className="overlay-stage">
          <div className="overlay-grid">
            <section className="overlay-card overlay-main" aria-label={statusRegionLabel}>
              <div className="overlay-main-top">
                <div className="min-w-0 flex-1">
                  <div className="overlay-pill-row">
                    <span className={`overlay-live-pill ${isPaused ? 'is-paused' : ''}`}>
                      <span className="overlay-live-dot" aria-hidden="true" />
                      {isPaused ? t('overlay.paused') : t('overlay.live')}
                    </span>
                    {extensionNotice ? (
                      <span
                        key={extensionNotice.seq}
                        className="overlay-extend-pill"
                        data-testid="overlay-extend-indicator"
                      >
                        <span aria-hidden="true">⚡</span>{' '}
                        {t('overlay.antiSnipeExtended', {
                          seconds: extensionNotice.addedSeconds,
                        })}
                      </span>
                    ) : null}
                  </div>
                  {displayMode === 'image_only' && canShowItemImage ? (
                    <div className="overlay-item-showcase" data-testid="overlay-item-showcase">
                      <img
                        src={safeItemImageUrl}
                        alt={itemName}
                        className="overlay-item-showcase-img"
                        onError={() => setItemImageFailed(true)}
                      />
                    </div>
                  ) : displayMode === 'image_text' && canShowItemImage ? (
                    <div className="overlay-item-media-row">
                      <div className="overlay-item-thumb-wrap">
                        <img
                          src={safeItemImageUrl}
                          alt={itemName}
                          className="overlay-item-thumb"
                          onError={() => setItemImageFailed(true)}
                        />
                      </div>
                      <h1 className="overlay-item-name" title={itemName}>
                        {itemName}
                      </h1>
                    </div>
                  ) : (
                    <h1 className="overlay-item-name" title={itemName}>
                      {itemName}
                    </h1>
                  )}
                </div>

                <div
                  className={`overlay-timer-box ${timerDanger ? 'overlay-timer-danger' : ''}`}
                  data-testid="overlay-timer"
                >
                  <span className="overlay-label">{t('overlay.timeLeft')}</span>
                  <span className="overlay-timer-value">{formatTimer(remainingSeconds)}</span>
                  {timerDanger ? (
                    <span className="overlay-timer-warning">{t('overlay.antiSnipe')}</span>
                  ) : isPaused ? (
                    <span className="overlay-timer-paused">{t('overlay.frozen')}</span>
                  ) : null}
                </div>
              </div>

              <div className="overlay-price-row">
                <div className="overlay-price-block">
                  <span className="overlay-label">
                    {hasBid ? t('overlay.highestBid') : t('overlay.openingBid')}
                  </span>
                  <div
                    key={pricePulseKey}
                    className={`overlay-price ${pricePulseKey > 0 ? 'overlay-price-pop' : ''}`}
                    data-testid="overlay-price"
                  >
                    <CurrencyAmount
                      amount={hasBid ? state.currentHighestBid : state.openBid}
                      currency={currency}
                    />
                  </div>
                  {!hasBid ? (
                    <span className="overlay-price-note">{t('overlay.noBidsOpeningNote')}</span>
                  ) : null}
                </div>

                <div className="overlay-bidder-block">
                  <span className="overlay-label">{t('overlay.highestBidder')}</span>
                  {highestBidder ? (
                    <div className="overlay-bidder">
                      <PlatformBadge platform={highestBidder.platform} size="xl" />
                      <div className="min-w-0">
                        <div className="overlay-bidder-name">{highestBidder.displayName}</div>
                        <div className="overlay-bidder-username">@{highestBidder.username}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="overlay-no-bidder">{t('overlay.noBidder')}</div>
                  )}
                </div>
              </div>
            </section>

            <aside className="overlay-card overlay-side" aria-label={leaderboardRegionLabel}>
              <div className="overlay-side-head">
                <span className="overlay-label">{t('overlay.topBidders')}</span>
                <span className="overlay-side-live">
                  <span className="overlay-side-dot" aria-hidden="true" />
                  {t('overlay.realtime')}
                </span>
              </div>
              <Leaderboard bidders={state.topBidders} variant="overlay" />
            </aside>
          </div>
        </div>
      </div>
    </SettingsContext.Provider>
  );
}
