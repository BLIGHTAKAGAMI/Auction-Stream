import PlatformBadge from './PlatformBadge';
import CurrencyAmount from './CurrencyAmount';
import { useSettings } from '../context/SettingsContext';

const RANK_STYLES = Object.freeze({
  1: 'border-gold-400/60 bg-gold-500 text-ink-950',
  2: 'border-slate-300/50 bg-slate-300 text-ink-950',
  3: 'border-amber-600/60 bg-amber-700 text-amber-50',
});

function bidderKey(bidder, index) {
  return `${bidder?.platform ?? 'unknown'}:${bidder?.username ?? index}`;
}

/**
 * Leaderboard Top 3 penawar unik.
 * - `variant="default"`: dipakai di Dashboard, mendukung aksi KICK.
 * - `variant="overlay"`: baris besar untuk OBS Overlay, tanpa aksi.
 */
export default function Leaderboard({
  bidders = [],
  variant = 'default',
  onKick,
  canKick = false,
  className = '',
}) {
  const { t } = useSettings();
  const entries = Array.isArray(bidders) ? bidders.slice(0, 3) : [];

  if (variant === 'overlay') {
    return (
      <ol className={`overlay-leaderboard ${className}`} data-testid="overlay-leaderboard">
        {entries.length === 0 ? (
          <li className="overlay-leaderboard-empty">{t('leaderboard.emptyTitle')}</li>
        ) : (
          entries.map((bidder, index) => (
            <li
              key={bidderKey(bidder, index)}
              className={`overlay-leaderboard-row ${index === 0 ? 'is-leader' : ''}`}
            >
              <span className={`overlay-rank ${index === 0 ? 'is-leader' : ''}`}>
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="overlay-leaderboard-name">{bidder.displayName}</div>
                <div className="overlay-leaderboard-meta">
                  <PlatformBadge platform={bidder.platform} size="xl" />
                  <span className="truncate">@{bidder.username}</span>
                </div>
              </div>
              <span className="overlay-leaderboard-amount">
                <CurrencyAmount amount={bidder.amount} />
              </span>
            </li>
          ))
        )}
      </ol>
    );
  }

  if (entries.length === 0) {
    return (
      <div
        className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center ${className}`}
      >
        <p className="text-sm font-medium text-slate-300">{t('leaderboard.emptyTitle')}</p>
        <p className="mt-1 text-xs text-slate-500">{t('leaderboard.emptyHint')}</p>
      </div>
    );
  }

  return (
    <ol className={`space-y-2 ${className}`}>
      {entries.map((bidder, index) => {
        const rank = index + 1;
        return (
          <li
            key={bidderKey(bidder, index)}
            className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 transition hover:border-gold-500/30 hover:bg-white/[0.05]"
          >
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-black ${
                RANK_STYLES[rank] ?? RANK_STYLES[3]
              }`}
            >
              {rank}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-slate-100">
                {bidder.displayName}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <PlatformBadge platform={bidder.platform} size="sm" />
                <span className="truncate text-xs text-slate-500">@{bidder.username}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <CurrencyAmount
                amount={bidder.amount}
                className="font-mono text-sm font-bold text-gold-300"
              />
              {onKick ? (
                <button
                  type="button"
                  onClick={() => onKick(bidder)}
                  disabled={!canKick}
                  title={
                    canKick
                      ? t('leaderboard.kickHint', { name: bidder.displayName })
                      : t('leaderboard.kickDisabledHint')
                  }
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-rose-200 transition hover:bg-rose-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  {t('leaderboard.kick')}
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
