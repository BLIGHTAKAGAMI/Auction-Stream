import { getPlatformLabel } from '../utils/format';

const PLATFORM_STYLES = Object.freeze({
  youtube: {
    badge: 'border-red-500/40 bg-red-500/10 text-red-100',
    icon: 'bg-red-500 text-white',
  },
  tiktok: {
    badge: 'border-cyan-400/40 bg-cyan-400/10 text-cyan-100',
    icon: 'bg-gradient-to-br from-cyan-300 via-sky-400 to-fuchsia-500 text-slate-950',
  },
  twitch: {
    badge: 'border-violet-400/40 bg-violet-400/10 text-violet-100',
    icon: 'bg-violet-500 text-white',
  },
  manual: {
    badge: 'border-amber-400/40 bg-amber-400/10 text-amber-100',
    icon: 'bg-amber-400 text-slate-950',
  },
});

const FALLBACK_STYLE = Object.freeze({
  badge: 'border-slate-500/40 bg-slate-500/10 text-slate-200',
  icon: 'bg-slate-600 text-white',
});

const SIZE_STYLES = Object.freeze({
  sm: { badge: 'gap-1 px-2 py-0.5 text-[10px]', icon: 'h-4 w-4' },
  md: { badge: 'gap-1.5 px-2.5 py-1 text-xs', icon: 'h-5 w-5' },
  lg: { badge: 'gap-2 px-3 py-1.5 text-sm', icon: 'h-6 w-6' },
  xl: {
    badge: 'gap-[0.5em] px-[0.7em] py-[0.35em] text-[clamp(14px,1.05vw,21px)]',
    icon: 'h-[1.65em] w-[1.65em]',
  },
});

function PlatformIcon({ platform }) {
  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    className: 'h-[62%] w-[62%]',
  };

  if (platform === 'youtube') {
    return (
      <svg {...common}>
        <rect x="3" y="5.5" width="18" height="13" rx="4" fill="currentColor" stroke="none" />
        <path d="M10 9.2v5.6l4.8-2.8L10 9.2z" fill="var(--icon-contrast, #0b1220)" stroke="none" />
      </svg>
    );
  }
  if (platform === 'tiktok') {
    return (
      <svg {...common}>
        <path d="M14.2 4v9.4a3.6 3.6 0 1 1-3-3.54" />
        <path d="M14.2 4c.5 2.5 2.2 4 4.8 4.2" />
      </svg>
    );
  }
  if (platform === 'twitch') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="h-[70%] w-[70%]">
        <path d="M4.2 3h15.6v10.6l-4 4h-3.1l-2.7 2.7H7.6v-2.7H4.2V3zm1.9 1.9v9.9h3.2v2.5l2.4-2.5h3.7l2.5-2.5V4.9H6.1zm4.1 2.4h1.9v4.6h-1.9V7.3zm4.2 0H16v4.6h-1.6V7.3z" />
      </svg>
    );
  }
  if (platform === 'manual') {
    return (
      <svg {...common}>
        <circle cx="12" cy="8" r="3.2" />
        <path d="M5.5 19.2c.6-3.2 3-5 6.5-5s5.9 1.8 6.5 5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 8.5v7M8.5 12h7" />
    </svg>
  );
}

/**
 * Badge platform: youtube | tiktok | twitch | manual.
 * @param {{ platform: string, size?: 'sm'|'md'|'lg'|'xl', showLabel?: boolean, className?: string }} props
 */
export default function PlatformBadge({
  platform,
  size = 'md',
  showLabel = true,
  className = '',
}) {
  const key = typeof platform === 'string' ? platform.toLowerCase() : '';
  const style = PLATFORM_STYLES[key] ?? FALLBACK_STYLE;
  const sizing = SIZE_STYLES[size] ?? SIZE_STYLES.md;
  const label = getPlatformLabel(key || 'unknown');

  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border font-semibold leading-none tracking-wide ${style.badge} ${sizing.badge} ${className}`}
      data-platform={key}
      title={label}
    >
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full ${style.icon} ${sizing.icon}`}
      >
        <PlatformIcon platform={key} />
      </span>
      {showLabel ? <span>{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}
