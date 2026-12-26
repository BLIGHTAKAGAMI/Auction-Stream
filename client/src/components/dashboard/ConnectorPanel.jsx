import { useCallback, useEffect, useRef, useState } from 'react';
import PlatformBadge from '../PlatformBadge';
import { apiUrl } from '../../config/server';
import { useSettings } from '../../context/SettingsContext';
import { CONNECTOR_PLATFORMS } from '../../utils/constants';
import { getPlatformLabel } from '../../utils/format';

const CONNECTOR_STATUS_VALUES = new Set([
  'CONNECTED',
  'CONNECTING',
  'DISCONNECTED',
  'ERROR',
]);

const STATUS_STYLES = Object.freeze({
  CONNECTED: {
    chip: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200',
    dot: 'bg-emerald-400',
  },
  CONNECTING: {
    chip: 'border-sky-400/35 bg-sky-400/10 text-sky-200',
    dot: 'animate-pulse bg-sky-400',
  },
  DISCONNECTED: {
    chip: 'border-white/10 bg-white/[0.04] text-slate-400',
    dot: 'bg-slate-500',
  },
  ERROR: {
    chip: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
    dot: 'bg-rose-400',
  },
});

function defaultStatus(platform) {
  return { platform, enabled: false, status: 'DISCONNECTED', targetId: null, error: null };
}

function sanitizeStatus(platform, raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!CONNECTOR_STATUS_VALUES.has(raw.status)) return null;
  return {
    platform,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : raw.status !== 'DISCONNECTED',
    status: raw.status,
    targetId: typeof raw.targetId === 'string' && raw.targetId !== '' ? raw.targetId : null,
    error:
      raw.error === null || raw.error === undefined || raw.error === ''
        ? null
        : String(raw.error),
  };
}

function initialTargets(connectors) {
  const targets = {};
  for (const platform of CONNECTOR_PLATFORMS) {
    const raw = connectors?.[platform];
    targets[platform] =
      raw && typeof raw.targetId === 'string' && raw.targetId !== '' ? raw.targetId : '';
  }
  return targets;
}

function buildStatuses(connectors, health) {
  const statuses = {};
  for (const platform of CONNECTOR_PLATFORMS) {
    statuses[platform] =
      sanitizeStatus(platform, connectors?.[platform]) ??
      sanitizeStatus(platform, health?.[platform]) ??
      defaultStatus(platform);
  }
  return statuses;
}

/**
 * Panel Konektor: atur target + toggle per platform (YouTube/TikTok/Twitch).
 * Status & pesan error utama berasal dari `connector:status` (via `useSocket`);
 * `/api/health` dipakai sebagai snapshot cadangan saat socket tersambung.
 */
export default function ConnectorPanel({ connectors = {}, emitAction, connected = false }) {
  const { t, language } = useSettings();
  const [health, setHealth] = useState(null);
  const [targets, setTargets] = useState(() => initialTargets(connectors));
  const [pending, setPending] = useState({});
  const [errors, setErrors] = useState({});
  const mountedRef = useRef(true);

  const statuses = buildStatuses(connectors, health);
  const remoteTargetsKey = CONNECTOR_PLATFORMS.map(
    (platform) => `${platform}:${statuses[platform].targetId ?? ''}`,
  ).join('|');
  const lastRemoteRef = useRef(
    Object.fromEntries(
      CONNECTOR_PLATFORMS.map((platform) => [platform, statuses[platform].targetId ?? '']),
    ),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadHealth = useCallback(async () => {
    try {
      const response = await fetch(apiUrl('/api/health'));
      if (!response || !response.ok) return;
      const data = await response.json().catch(() => null);
      const snapshot = data?.connectors;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
      if (mountedRef.current) setHealth(snapshot);
    } catch {
      // Status dari `connector:status` tetap dipakai bila health tidak tersedia.
    }
  }, []);

  useEffect(() => {
    if (!connected) return;
    void loadHealth();
  }, [connected, loadHealth]);

  useEffect(() => {
    setTargets((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const platform of CONNECTOR_PLATFORMS) {
        const remote = statuses[platform].targetId ?? '';
        if (remote === lastRemoteRef.current[platform]) continue;
        lastRemoteRef.current[platform] = remote;
        if (remote !== '' && previous[platform] !== remote) {
          next[platform] = remote;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteTargetsKey]);

  const handleTargetChange = (platform, value) => {
    setTargets((previous) => ({ ...previous, [platform]: value }));
    setErrors((previous) =>
      previous[platform] ? { ...previous, [platform]: null } : previous,
    );
  };

  const handleToggle = async (platform) => {
    if (!connected || pending[platform]) return;
    const status = statuses[platform];
    const label = getPlatformLabel(platform);
    const turningOff = status.enabled;
    const trimmedTarget = (targets[platform] ?? '').trim();

    if (!turningOff && trimmedTarget === '') {
      setErrors((previous) => ({
        ...previous,
        [platform]:
          language === 'en'
            ? `${label} target is required before enabling the connector.`
            : `Target ${label} wajib diisi sebelum mengaktifkan konektor.`,
      }));
      return;
    }

    setErrors((previous) => (previous[platform] ? { ...previous, [platform]: null } : previous));
    setPending((previous) => ({ ...previous, [platform]: true }));
    try {
      const payload = turningOff
        ? { platform, enabled: false }
        : { platform, targetId: trimmedTarget, enabled: true };
      const response = await emitAction('connector:toggle', payload);
      if (!mountedRef.current) return;
      if (!response || response.ok !== true) {
        const code = response?.error?.code;
        const message =
          response?.error?.message ||
          (language === 'en'
            ? 'Failed to update connector status'
            : 'Gagal mengubah status konektor');
        setErrors((previous) => ({
          ...previous,
          [platform]: code ? `${message} (${code})` : message,
        }));
      }
    } catch (error) {
      if (mountedRef.current) {
        setErrors((previous) => ({
          ...previous,
          [platform]:
            error?.message ||
            (language === 'en'
              ? 'Failed to send connector request.'
              : 'Gagal mengirim permintaan konektor.'),
        }));
      }
    } finally {
      if (mountedRef.current) {
        setPending((previous) => ({ ...previous, [platform]: false }));
      }
    }
  };

  const activeCount = CONNECTOR_PLATFORMS.filter(
    (platform) => statuses[platform].status === 'CONNECTED',
  ).length;

  const platformHint = (platform) => {
    if (platform === 'youtube') {
      return {
        placeholder: t('connectors.youtubePlaceholder'),
        hint: t('connectors.youtubeHint'),
      };
    }
    if (platform === 'tiktok') {
      return {
        placeholder: t('connectors.tiktokPlaceholder'),
        hint: t('connectors.tiktokHint'),
      };
    }
    return {
      placeholder: t('connectors.twitchPlaceholder'),
      hint: t('connectors.twitchHint'),
    };
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="connectors-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('connectors.eyebrow')}</p>
          <h2 id="connectors-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('connectors.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('connectors.subtitle')}</p>
        </div>
        <span
          data-testid="connector-summary"
          className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-slate-400"
        >
          {activeCount}/{CONNECTOR_PLATFORMS.length} Connected
        </span>
      </div>

      <div className="mt-5 grid gap-3.5 md:grid-cols-3">
        {CONNECTOR_PLATFORMS.map((platform) => {
          const label = getPlatformLabel(platform);
          const status = statuses[platform];
          const statusLabel = t(`connectorStatus.${status.status}`);
          const style = STATUS_STYLES[status.status] ?? STATUS_STYLES.DISCONNECTED;
          const hint = platformHint(platform);
          const isPending = Boolean(pending[platform]);
          const errorMessage =
            errors[platform] ?? (status.error ? status.error : null);
          const enabled = status.enabled;

          return (
            <div
              key={platform}
              data-testid={`connector-card-${platform}`}
              className="rounded-2xl border border-white/10 bg-ink-950/55 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <PlatformBadge platform={platform} size="sm" />
                <span
                  role="status"
                  data-testid={`connector-status-${platform}`}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${style.chip}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${style.dot}`}
                    aria-hidden="true"
                  />
                  {statusLabel}
                </span>
              </div>

              <label htmlFor={`connector-target-${platform}`} className="mt-3.5 block">
                <span className="field-label">{t('connectors.targetLabel')}</span>
                <input
                  id={`connector-target-${platform}`}
                  name={`connectorTarget-${platform}`}
                  aria-label={`Target ${label}`}
                  type="text"
                  value={targets[platform]}
                  onChange={(event) => handleTargetChange(platform, event.target.value)}
                  placeholder={hint.placeholder}
                  className="field-input font-mono text-xs"
                  autoComplete="off"
                  spellCheck="false"
                  disabled={isPending}
                />
                <span className="field-hint">{hint.hint}</span>
              </label>

              {enabled && status.targetId ? (
                <p className="mt-2 truncate font-mono text-[11px] text-slate-500">
                  {language === 'en' ? 'Active target:' : 'Target aktif:'}{' '}
                  <span className="text-slate-300">{status.targetId}</span>
                </p>
              ) : null}

              <div className="mt-3.5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={
                    language === 'en'
                      ? `Toggle ${label} connector`
                      : `Toggle konektor ${label}`
                  }
                  onClick={() => handleToggle(platform)}
                  disabled={!connected || isPending}
                  title={
                    !connected
                      ? t('header.reconnectingAlert')
                      : enabled
                        ? t('connectors.disconnect')
                        : t('connectors.connect')
                  }
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70 disabled:cursor-not-allowed disabled:opacity-50 ${
                    enabled
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-100'
                      : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-4 w-7 items-center rounded-full transition ${
                      enabled ? 'bg-emerald-400/80' : 'bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 rounded-full bg-white shadow transition ${
                        enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                  {isPending
                    ? language === 'en'
                      ? 'Processing…'
                      : 'Memproses…'
                    : enabled
                      ? t('common.active')
                      : t('common.inactive')}
                </button>
                {status.status === 'CONNECTING' ? (
                  <span className="text-[11px] text-sky-300/80">{t('header.connecting')}</span>
                ) : null}
                {status.status === 'ERROR' ? (
                  <span className="text-[11px] font-semibold text-rose-300">
                    {t('connectorStatus.ERROR')}
                  </span>
                ) : null}
              </div>

              {errorMessage ? (
                <p
                  role="alert"
                  data-testid={`connector-error-${platform}`}
                  className="mt-3 break-words rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  {errorMessage}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <p className="mt-4 text-xs leading-relaxed text-slate-500">
        {language === 'en' ? (
          <>
            Twitch credentials are optional via <code>TWITCH_USERNAME</code> and{' '}
            <code>TWITCH_OAUTH</code>; without them chat is read anonymously. Connectors retry
            automatically with backoff on failure.
          </>
        ) : (
          <>
            Kredensial Twitch bersifat opsional melalui env <code>TWITCH_USERNAME</code> dan{' '}
            <code>TWITCH_OAUTH</code>; tanpa itu konektor membaca chat secara anonim. Saat
            gagal, konektor mencoba menyambung ulang otomatis dengan backoff.
          </>
        )}
      </p>
    </section>
  );
}
