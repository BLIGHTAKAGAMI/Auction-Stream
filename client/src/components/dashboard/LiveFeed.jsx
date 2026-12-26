import PlatformBadge from '../PlatformBadge';
import CurrencyAmount from '../CurrencyAmount';
import { useSettings } from '../../context/SettingsContext';
import { formatClockTime, getRejectionReasonLabel } from '../../utils/format';

const KNOWN_REJECTION_CODES = new Set([
  'INVALID_FORMAT',
  'AUCTION_NOT_LIVE',
  'BLACKLISTED',
  'BIN_NOT_AVAILABLE',
  'BID_TOO_LOW',
  'ANTI_TYPO_CAP',
]);

function AcceptedIcon() {
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-400/35 bg-emerald-400/10 text-emerald-300">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-4 w-4"
      >
        <path d="m5 12.5 4.2 4.2L19 7" />
      </svg>
    </span>
  );
}

function RejectedIcon() {
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-rose-400/35 bg-rose-400/10 text-rose-300">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="h-4 w-4"
      >
        <path d="M7 7l10 10M17 7 7 17" />
      </svg>
    </span>
  );
}

/**
 * Live Feed komentar bid: diterima (hijau) & ditolak (merah) beserta alasannya.
 * Item terbaru berada di paling atas.
 */
export default function LiveFeed({ items = [] }) {
  const { t } = useSettings();

  const rejectionLabel = (reason) => {
    if (KNOWN_REJECTION_CODES.has(reason)) {
      return t(`rejection.${reason}`);
    }
    return reason ? getRejectionReasonLabel(reason) : t('rejection.UNKNOWN');
  };

  return (
    <section className="panel flex flex-col p-5 sm:p-6" aria-labelledby="live-feed-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('feed.eyebrow')}</p>
          <h2 id="live-feed-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('feed.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('feed.subtitle')}</p>
        </div>
        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-slate-400">
          {t('feed.count', { count: items.length })}
        </span>
      </div>

      <div className="scroll-slim mt-4 space-y-2.5 pr-1">
        {items.length === 0 ? (
          <div className="flex min-h-[180px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center">
            <p className="text-sm font-medium text-slate-300">{t('feed.emptyTitle')}</p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">{t('feed.emptyHint')}</p>
          </div>
        ) : (
          items.map((item) => {
            const accepted = item.type === 'accepted';
            return (
              <article
                key={item.key}
                className={`feed-enter rounded-xl border px-3.5 py-3 ${
                  accepted
                    ? 'border-emerald-400/20 bg-emerald-400/[0.05]'
                    : 'border-rose-400/20 bg-rose-400/[0.05]'
                }`}
              >
                <div className="flex items-start gap-3">
                  {accepted ? <AcceptedIcon /> : <RejectedIcon />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-slate-100">
                        {item.displayName || item.username}
                      </span>
                      <span className="text-xs text-slate-500">@{item.username}</span>
                      <PlatformBadge platform={item.platform} size="sm" />
                      <span className="ml-auto font-mono text-[11px] text-slate-500">
                        {formatClockTime(item.serverTimestamp)}
                      </span>
                    </div>

                    <p className="mt-1.5 break-words rounded-lg bg-black/25 px-2.5 py-1.5 font-mono text-[13px] text-slate-200">
                      {item.message}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      {accepted ? (
                        <>
                          <span className="font-semibold text-emerald-300">
                            {item.isBin ? t('feed.acceptedBin') : t('feed.accepted')}
                          </span>
                          <CurrencyAmount
                            amount={item.amount}
                            className="font-mono font-bold text-gold-300"
                          />
                        </>
                      ) : (
                        <>
                          <span className="font-semibold text-rose-300">
                            {t('feed.rejectedPrefix', {
                              reason: rejectionLabel(item.reason),
                            })}
                          </span>
                          <code className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] text-rose-200/90">
                            {item.reason}
                          </code>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
