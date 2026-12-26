import { useCallback, useEffect, useRef, useState } from 'react';
import PlatformBadge from '../PlatformBadge';
import StatusBadge from '../StatusBadge';
import CurrencyAmount from '../CurrencyAmount';
import { apiUrl, authHeaders, resolveMediaUrl } from '../../config/server';
import { useSettings } from '../../context/SettingsContext';
import { DEFAULT_CURRENCY } from '../../utils/constants';
import { formatDateTime, getEndReasonLabel } from '../../utils/format';

const HISTORY_LIMIT = 50;

const KNOWN_END_REASONS = new Set([
  'TIMER',
  'BIN',
  'HOST_STOP',
  'FALLBACK',
  'NO_BIDS',
  'FALLBACK_EXHAUSTED',
  'SERVER_RESTART',
]);

function HistorySkeleton() {
  return (
    <div className="space-y-2.5 p-4" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-12 animate-pulse rounded-xl bg-white/[0.045]" />
      ))}
    </div>
  );
}

function HistoryItemThumbnail({ url, alt }) {
  const [failed, setFailed] = useState(false);
  const resolved = resolveMediaUrl(url);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (!resolved || failed) return null;

  return (
    <img
      src={resolved}
      alt={alt}
      onError={() => setFailed(true)}
      className="h-9 w-9 shrink-0 rounded-lg border border-white/10 bg-ink-950 object-cover"
    />
  );
}

/**
 * Tabel riwayat lelang (REST `/api/auctions/history`) + tombol Export CSV.
 * Setiap baris merender harga dengan mata uang historis (`row.currency`),
 * bukan mata uang global `SettingsContext`.
 */
export default function HistoryPanel({
  status = 'IDLE',
  auctionId = null,
  endedAt = null,
  hostKey,
}) {
  const { t, hostKey: ctxHostKey, language } = useSettings();
  const effectiveHostKey = hostKey ?? ctxHostKey ?? '';
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const languageRef = useRef(language);
  languageRef.current = language;

  const loadHistory = useCallback(async () => {
    const requestId = ++requestSeqRef.current;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const headers = authHeaders(effectiveHostKey);
      const response = await fetch(
        apiUrl(`/api/auctions/history?limit=${HISTORY_LIMIT}&offset=0`),
        Object.keys(headers).length > 0 ? { headers } : undefined,
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          data && data.error && typeof data.error.message === 'string'
            ? data.error.message
            : languageRef.current === 'en'
              ? `Failed to load auction history (HTTP ${response.status})`
              : `Gagal memuat riwayat lelang (HTTP ${response.status})`;
        throw new Error(message);
      }
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setHistory(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setError(
          err?.message ||
            (languageRef.current === 'en'
              ? 'Failed to load auction history'
              : 'Gagal memuat riwayat lelang'),
        );
      }
    } finally {
      if (requestId === requestSeqRef.current && mountedRef.current) {
        setLoading(false);
      }
    }
  }, [effectiveHostKey]);

  useEffect(() => {
    mountedRef.current = true;
    loadHistory();
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [loadHistory]);

  useEffect(() => {
    if ((status === 'SOLD' || status === 'CANCELLED') && endedAt !== null && endedAt !== undefined) {
      loadHistory();
    }
  }, [status, auctionId, endedAt, loadHistory]);

  const exportHref = apiUrl(
    '/api/auctions/export' +
      (effectiveHostKey ? `?hostKey=${encodeURIComponent(effectiveHostKey)}` : ''),
  );

  const endReasonLabel = (reason) => {
    if (!reason) return t('common.none');
    if (KNOWN_END_REASONS.has(reason)) return t(`endReason.${reason}`);
    return getEndReasonLabel(reason);
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="history-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">{t('history.eyebrow')}</p>
          <h2 id="history-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('history.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {t('history.subtitle', { limit: HISTORY_LIMIT })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadHistory}
            disabled={loading}
            className="btn-secondary"
            aria-label={t('common.reload')}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            >
              <path d="M20 11a8 8 0 1 0-2.3 5.7" />
              <path d="M20 4v7h-7" />
            </svg>
            {t('common.reload')}
          </button>
          <a
            href={exportHref}
            download
            className="btn-primary"
            aria-label={t('history.exportCsv')}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-4 w-4"
            >
              <path d="M12 3v12" />
              <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
              <path d="M4 20h16" />
            </svg>
            {t('history.exportCsv')}
          </a>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadHistory}
            className="rounded-lg border border-rose-400/40 px-2.5 py-1 text-xs font-semibold hover:bg-rose-500/20"
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}

      <div className="mt-5 overflow-hidden rounded-xl border border-white/10">
        {loading && history.length === 0 ? (
          <HistorySkeleton />
        ) : history.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
            <p className="text-sm font-medium text-slate-300">{t('history.empty')}</p>
          </div>
        ) : (
          <div className="scroll-slim overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/10 bg-white/[0.03] text-[11px] uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    ID
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    {t('history.colItem')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    {t('history.colStatus')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    {t('history.colWinner')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 text-right font-semibold">
                    {t('history.colOpenBid')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 text-right font-semibold">
                    {t('history.colFinalPrice')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    {t('history.colEndReason')}
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    {t('history.colTime')}
                  </th>
                </tr>
              </thead>
              <tbody className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
                {history.map((auction) => {
                  const rowCurrency = auction.currency || DEFAULT_CURRENCY;
                  return (
                    <tr
                      key={auction.id}
                      className="border-b border-white/[0.06] align-top last:border-b-0 hover:bg-white/[0.025]"
                    >
                      <td className="whitespace-nowrap px-3.5 py-3 font-mono text-xs text-slate-400">
                        #{auction.id}
                      </td>
                      <td className="max-w-[240px] px-3.5 py-3">
                        <div className="flex items-start gap-2.5">
                          <HistoryItemThumbnail
                            url={auction.itemImageUrl}
                            alt={auction.itemName || ''}
                          />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-100">
                              {auction.itemName}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {formatDateTime(auction.startedAt)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3">
                        <StatusBadge status={auction.status} size="sm" />
                      </td>
                      <td className="px-3.5 py-3">
                        {auction.winnerUsername ? (
                          <div className="space-y-1">
                            <p className="font-medium text-slate-100">
                              {auction.winnerDisplayName || auction.winnerUsername}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <PlatformBadge platform={auction.winnerPlatform} size="sm" />
                              <span className="text-[11px] text-slate-500">
                                @{auction.winnerUsername}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-600">{t('common.none')}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3 text-right font-mono text-xs text-slate-300">
                        <CurrencyAmount amount={auction.openBid} currency={rowCurrency} />
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3 text-right font-mono text-sm font-bold text-gold-300">
                        <CurrencyAmount amount={auction.finalPrice} currency={rowCurrency} />
                      </td>
                      <td className="px-3.5 py-3">
                        <p className="text-xs text-slate-300">
                          {endReasonLabel(auction.endReason)}
                        </p>
                        {auction.endReason ? (
                          <code className="mt-1 inline-block rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
                            {auction.endReason}
                          </code>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-3 text-xs text-slate-400">
                        {formatDateTime(auction.endedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
