import { useSettings } from '../context/SettingsContext';
import { getAuctionStatusLabel } from '../utils/format';

const STATUS_STYLES = Object.freeze({
  IDLE: { pill: 'border-white/15 bg-white/[0.04] text-slate-300', dot: 'bg-slate-400' },
  LIVE: {
    pill: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200',
    dot: 'bg-emerald-400 animate-pulse',
  },
  PAUSED: {
    pill: 'border-amber-400/40 bg-amber-400/10 text-amber-200',
    dot: 'bg-amber-300',
  },
  SOLD: {
    pill: 'border-gold-500/45 bg-gold-500/15 text-gold-300',
    dot: 'bg-gold-400',
  },
  CANCELLED: {
    pill: 'border-rose-400/40 bg-rose-400/10 text-rose-200',
    dot: 'bg-rose-400',
  },
});

export default function StatusBadge({ status, size = 'md', className = '' }) {
  const { t } = useSettings();
  const key = typeof status === 'string' ? status.toUpperCase() : 'IDLE';
  const style = STATUS_STYLES[key] ?? STATUS_STYLES.IDLE;
  const label = key in STATUS_STYLES ? t(`status.${key}`) : getAuctionStatusLabel(key);
  const sizing =
    size === 'sm' ? 'gap-1.5 px-2 py-0.5 text-[10px]' : 'gap-2 px-2.5 py-1 text-xs';

  return (
    <span
      className={`inline-flex items-center rounded-full border font-semibold uppercase tracking-wider ${style.pill} ${sizing} ${className}`}
      data-status={key}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {label}
    </span>
  );
}
