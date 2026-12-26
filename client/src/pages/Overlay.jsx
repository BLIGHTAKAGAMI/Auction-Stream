import { useCallback, useEffect, useRef, useState } from 'react';
import useSocket from '../hooks/useSocket';
import { AUCTION_STATUS } from '../utils/constants';
import { formatRupiah, formatTimer } from '../utils/format';
import { playSound } from '../utils/sound';
import PlatformBadge from '../components/PlatformBadge';
import Leaderboard from '../components/Leaderboard';
import ConfettiEffect from '../components/ConfettiEffect';

const SOLD_REASON_TEXT = Object.freeze({
  TIMER: 'Waktu habis — penawar tertinggi menang',
  BIN: 'Menang via Beli Langsung (BIN)',
  HOST_STOP: 'Dihentikan oleh host',
  FALLBACK: 'Pemenang pengganti (fallback)',
});

const RECENT_BID_MS = 2600;
const EXTENSION_NOTICE_MS = 4500;

/**
 * OBS Browser Source Overlay (`/overlay`).
 * Root transparan, tanpa scrollbar, aman untuk 1920×1080. Seluruh tampilan
 * diturunkan dari snapshot `state:update` sehingga pulih otomatis setelah reconnect.
 */
export default function Overlay() {
  const [pricePulseKey, setPricePulseKey] = useState(0);
  const [recentBid, setRecentBid] = useState(null);
  const [extensionNotice, setExtensionNotice] = useState(null);
  const [soldReason, setSoldReason] = useState(null);
  const [celebrationKey, setCelebrationKey] = useState(0);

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

  const { state, remainingSeconds } = useSocket('overlay', {
    handlers: {
      onBidAccepted: handleBidAccepted,
      onTimerExtended: handleTimerExtended,
      onAuctionSold: handleAuctionSold,
      onAuctionCancelled: handleAuctionCancelled,
    },
  });

  const status = state.status ?? AUCTION_STATUS.IDLE;

  // Pastikan dokumen OBS benar-benar transparan tanpa scrollbar selama /overlay aktif.
  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    document.body.classList.add('overlay-mode');
    return () => {
      document.documentElement.classList.remove('overlay-mode');
      document.body.classList.remove('overlay-mode');
    };
  }, []);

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
      />
    );
  }

  if (isSold) {
    const winner = state.highestBidder;
    const kicker = soldReason === 'FALLBACK' ? 'PEMENANG PENGGANTI' : 'TERJUAL';
    const reasonText = soldReason
      ? SOLD_REASON_TEXT[soldReason] ?? soldReason
      : 'Lelang selesai';

    return (
      <div className="overlay-root" data-testid="overlay-root" data-overlay-state="sold">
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
            <h1 className="overlay-sold-item">{state.itemName}</h1>
            <div className="overlay-sold-price" data-testid="overlay-sold-price">
              {formatRupiah(state.currentHighestBid)}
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
    );
  }

  const hasBid = state.currentHighestBid !== null && state.currentHighestBid !== undefined;
  const threshold = Number.isFinite(state.antiSnipeThresholdSec)
    ? state.antiSnipeThresholdSec
    : 0;
  const timerDanger = isLive && threshold > 0 && remainingSeconds <= threshold;
  const highestBidder = state.highestBidder;
  const itemName = state.itemName || 'Lelang MultiBid';

  return (
    <div
      className="overlay-root"
      data-testid="overlay-root"
      data-overlay-state={isPaused ? 'paused' : 'live'}
    >
      {recentBid ? (
        <div key={recentBid.id} className="overlay-bid-toast" data-testid="overlay-bid-toast">
          <span className="overlay-bid-toast-label">BID MASUK</span>
          <span className="overlay-bid-toast-amount">+ {formatRupiah(recentBid.amount)}</span>
          <span className="overlay-bid-toast-name">{recentBid.displayName}</span>
        </div>
      ) : null}

      <div className="overlay-stage">
        <div className="overlay-grid">
          <section className="overlay-card overlay-main" aria-label="Status lelang">
            <div className="overlay-main-top">
              <div className="min-w-0 flex-1">
                <div className="overlay-pill-row">
                  <span className={`overlay-live-pill ${isPaused ? 'is-paused' : ''}`}>
                    <span className="overlay-live-dot" aria-hidden="true" />
                    {isPaused ? 'JEDA' : 'LIVE'}
                  </span>
                  {extensionNotice ? (
                    <span
                      key={extensionNotice.seq}
                      className="overlay-extend-pill"
                      data-testid="overlay-extend-indicator"
                    >
                      <span aria-hidden="true">⚡</span> ANTI-SNIPING +
                      {extensionNotice.addedSeconds} DETIK
                    </span>
                  ) : null}
                </div>
                <h1 className="overlay-item-name" title={itemName}>
                  {itemName}
                </h1>
              </div>

              <div
                className={`overlay-timer-box ${timerDanger ? 'overlay-timer-danger' : ''}`}
                data-testid="overlay-timer"
              >
                <span className="overlay-label">SISA WAKTU</span>
                <span className="overlay-timer-value">{formatTimer(remainingSeconds)}</span>
                {timerDanger ? (
                  <span className="overlay-timer-warning">ANTI-SNIPE</span>
                ) : isPaused ? (
                  <span className="overlay-timer-paused">DIBEKUKAN</span>
                ) : null}
              </div>
            </div>

            <div className="overlay-price-row">
              <div className="overlay-price-block">
                <span className="overlay-label">
                  {hasBid ? 'HARGA TERTINGGI' : 'HARGA PEMBUKA'}
                </span>
                <div
                  key={pricePulseKey}
                  className={`overlay-price ${pricePulseKey > 0 ? 'overlay-price-pop' : ''}`}
                  data-testid="overlay-price"
                >
                  {hasBid
                    ? formatRupiah(state.currentHighestBid)
                    : formatRupiah(state.openBid)}
                </div>
                {!hasBid ? (
                  <span className="overlay-price-note">Belum ada bid — harga pembuka</span>
                ) : null}
              </div>

              <div className="overlay-bidder-block">
                <span className="overlay-label">PENAWAR TERTINGGI</span>
                {highestBidder ? (
                  <div className="overlay-bidder">
                    <PlatformBadge platform={highestBidder.platform} size="xl" />
                    <div className="min-w-0">
                      <div className="overlay-bidder-name">{highestBidder.displayName}</div>
                      <div className="overlay-bidder-username">@{highestBidder.username}</div>
                    </div>
                  </div>
                ) : (
                  <div className="overlay-no-bidder">Belum ada penawar</div>
                )}
              </div>
            </div>
          </section>

          <aside className="overlay-card overlay-side" aria-label="Top 3 penawar">
            <div className="overlay-side-head">
              <span className="overlay-label">TOP 3 PENAWAR</span>
              <span className="overlay-side-live">
                <span className="overlay-side-dot" aria-hidden="true" />
                REALTIME
              </span>
            </div>
            <Leaderboard bidders={state.topBidders} variant="overlay" />
          </aside>
        </div>
      </div>
    </div>
  );
}
