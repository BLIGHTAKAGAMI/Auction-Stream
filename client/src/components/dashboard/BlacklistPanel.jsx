import { useEffect, useRef, useState } from 'react';
import PlatformBadge from '../PlatformBadge';
import { apiUrl, authHeaders } from '../../config/server';
import { useSettings } from '../../context/SettingsContext';
import { ALL_PLATFORMS } from '../../utils/constants';
import { formatDateTime } from '../../utils/format';

function apiErrorMessage(data, fallback) {
  if (data && data.error && typeof data.error.message === 'string' && data.error.message !== '') {
    return data.error.message;
  }
  return fallback;
}

function entryKey(entry) {
  return `${entry.platform}:${entry.username}`;
}

/**
 * Manajemen blacklist via REST `/api/blacklist`.
 * Daftar tidak diubah lokal: pembaruan datang dari broadcast `blacklist:update`
 * yang dikirim server setelah POST/DELETE (maupun KICK dari dashboard).
 */
export default function BlacklistPanel({ entries = [], hostKey }) {
  const { t, hostKey: ctxHostKey, language } = useSettings();
  const effectiveHostKey = hostKey ?? ctxHostKey ?? '';
  const [platform, setPlatform] = useState('youtube');
  const [username, setUsername] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [removingKey, setRemovingKey] = useState(null);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleAdd = async (event) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      setError(t('blacklist.usernameRequired'));
      setInfo(null);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setInfo(null);
    try {
      const response = await fetch(apiUrl('/api/blacklist'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(effectiveHostKey),
        },
        body: JSON.stringify({
          platform,
          username: trimmedUsername,
          reason: reason.trim() || undefined,
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (mountedRef.current) {
          setError(
            apiErrorMessage(
              data,
              language === 'en'
                ? `Failed to add blacklist entry (HTTP ${response.status})`
                : `Gagal menambahkan blacklist (HTTP ${response.status})`,
            ),
          );
        }
        return;
      }
      if (mountedRef.current) {
        setUsername('');
        setReason('');
        setInfo(t('blacklist.added'));
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err?.message ||
            (language === 'en' ? 'Cannot reach server.' : 'Tidak dapat menghubungi server.'),
        );
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleRemove = async (entry) => {
    const key = entryKey(entry);
    if (removingKey) return;
    setRemovingKey(key);
    setError(null);
    setInfo(null);
    try {
      const extraHeaders = authHeaders(effectiveHostKey);
      const options =
        Object.keys(extraHeaders).length > 0
          ? { method: 'DELETE', headers: extraHeaders }
          : { method: 'DELETE' };
      const response = await fetch(
        apiUrl(
          `/api/blacklist/${encodeURIComponent(entry.platform)}/${encodeURIComponent(entry.username)}`,
        ),
        options,
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (mountedRef.current) {
          setError(
            apiErrorMessage(
              data,
              language === 'en'
                ? `Failed to remove blacklist entry (HTTP ${response.status})`
                : `Gagal menghapus blacklist (HTTP ${response.status})`,
            ),
          );
        }
        return;
      }
      if (mountedRef.current) {
        setInfo(t('blacklist.removed', { username: entry.username }));
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err?.message ||
            (language === 'en' ? 'Cannot reach server.' : 'Tidak dapat menghubungi server.'),
        );
      }
    } finally {
      if (mountedRef.current) setRemovingKey(null);
    }
  };

  return (
    <section className="panel flex flex-col p-5 sm:p-6" aria-labelledby="blacklist-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('blacklist.eyebrow')}</p>
          <h2 id="blacklist-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('blacklist.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('blacklist.subtitle')}</p>
        </div>
        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-slate-400">
          {t('blacklist.count', { count: entries.length })}
        </span>
      </div>

      <form onSubmit={handleAdd} className="mt-5 space-y-3.5">
        <div className="grid gap-3.5 sm:grid-cols-2">
          <label htmlFor="blacklist-platform" className="block">
            <span className="field-label">{t('blacklist.platform')}</span>
            <select
              id="blacklist-platform"
              name="blacklistPlatform"
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
              className="field-select"
            >
              {ALL_PLATFORMS.map((item) => (
                <option key={item} value={item}>
                  {item === 'youtube'
                    ? 'YouTube'
                    : item === 'tiktok'
                      ? 'TikTok'
                      : item === 'twitch'
                        ? 'Twitch'
                        : 'Manual'}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="blacklist-username" className="block">
            <span className="field-label">{t('blacklist.username')}</span>
            <input
              id="blacklist-username"
              name="blacklistUsername"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="budi_santoso"
              className="field-input"
              autoComplete="off"
            />
          </label>
        </div>
        <label htmlFor="blacklist-reason" className="block">
          <span className="field-label">{t('blacklist.reason')}</span>
          <input
            id="blacklist-reason"
            name="blacklistReason"
            type="text"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={language === 'en' ? 'Example: hit and run' : 'Contoh: bid iseng / hit and run'}
            className="field-input"
            autoComplete="off"
          />
        </label>
        <button type="submit" className="btn-secondary w-full sm:w-auto" disabled={submitting}>
          {submitting
            ? language === 'en'
              ? 'Adding…'
              : 'Menambahkan…'
            : t('blacklist.add')}
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
        >
          {error}
        </p>
      ) : null}
      {info ? (
        <p
          role="status"
          className="mt-4 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-3.5 py-2.5 text-sm text-emerald-200"
        >
          {info}
        </p>
      ) : null}

      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
          {language === 'en' ? 'Blacklist Entries' : 'Daftar Blacklist'}
        </p>
        <div className="scroll-slim max-h-[300px] space-y-2 overflow-y-auto pr-1">
          {entries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
              <p className="text-sm font-medium text-slate-300">{t('blacklist.empty')}</p>
            </div>
          ) : (
            entries.map((entry) => {
              const key = entryKey(entry);
              const isRemoving = removingKey === key;
              return (
                <div
                  key={key}
                  className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <PlatformBadge platform={entry.platform} size="sm" />
                      <span className="truncate text-sm font-semibold text-slate-100">
                        @{entry.username}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-400">
                      {entry.reason || (language === 'en' ? 'No reason' : 'Tanpa alasan')}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-600">
                      {language === 'en' ? 'Added' : 'Ditambahkan'} {formatDateTime(entry.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemove(entry)}
                    disabled={removingKey !== null}
                    aria-label={
                      language === 'en'
                        ? `Remove @${entry.username} from blacklist`
                        : `Hapus @${entry.username} dari blacklist`
                    }
                    className="shrink-0 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {isRemoving
                      ? language === 'en'
                        ? 'Removing…'
                        : 'Menghapus…'
                      : t('blacklist.remove')}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
