import { useEffect, useRef, useState } from 'react';
import PlatformBadge from '../PlatformBadge';
import CurrencyAmount from '../CurrencyAmount';
import { useSettings } from '../../context/SettingsContext';

/**
 * Modal konfirmasi KICK: blacklist penawar dan batalkan seluruh bid-nya
 * di lelang aktif. `onConfirm(payload)` mengembalikan ack `{ ok, error? }`.
 */
export default function KickBidderModal({ target, onClose, onConfirm }) {
  const { t, language } = useSettings();
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const pendingRef = useRef(false);
  const reasonInputRef = useRef(null);
  const targetKey = target ? `${target.platform}:${target.username}` : null;

  useEffect(() => {
    setReason('');
    setError(null);
    setPending(false);
    pendingRef.current = false;
    if (targetKey && reasonInputRef.current) {
      reasonInputRef.current.focus();
    }
  }, [targetKey]);

  useEffect(() => {
    if (!targetKey) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !pendingRef.current) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [targetKey, onClose]);

  if (!target) return null;

  const handleBackdrop = (event) => {
    if (event.target === event.currentTarget && !pendingRef.current) onClose();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const payload = {
        platform: target.platform,
        username: target.username,
      };
      if (reason.trim()) payload.reason = reason.trim();
      const response = await onConfirm(payload);
      if (!response || response.ok !== true) {
        setError(
          response && response.error
            ? `${response.error.message} (${response.error.code})`
            : t('kick.failed'),
        );
        return;
      }
      onClose();
    } catch (err) {
      setError(err?.message || t('kick.failed'));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={handleBackdrop}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="kick-modal-title"
        className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-ink-900 p-5 shadow-panel sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow text-rose-300">{t('kick.eyebrow')}</p>
            <h2 id="kick-modal-title" className="mt-1 text-lg font-bold text-slate-50">
              {t('kick.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            aria-label={t('kick.closeLabel')}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-slate-100 disabled:opacity-40"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
              className="h-5 w-5"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.035] p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <PlatformBadge platform={target.platform} size="sm" />
            <span className="font-semibold text-slate-100">{target.displayName}</span>
            <span className="text-xs text-slate-500">@{target.username}</span>
          </div>
          <p className="mt-2">
            <CurrencyAmount
              amount={target.amount}
              className="font-mono text-sm font-bold text-gold-300"
            />
          </p>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-400">{t('kick.description')}</p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label htmlFor="kick-reason" className="block">
            <span className="field-label">{t('kick.reasonLabel')}</span>
            <input
              ref={reasonInputRef}
              id="kick-reason"
              name="kickReason"
              type="text"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t('kick.reasonPlaceholder')}
              className="field-input"
              autoComplete="off"
            />
          </label>

          {error ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
            >
              {error}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} disabled={pending} className="btn-secondary">
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={pending}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/50 bg-rose-500/20 px-4 py-2.5 text-sm font-bold text-rose-100 transition hover:bg-rose-500/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {pending
                ? language === 'en'
                  ? 'Processing…'
                  : 'Memproses…'
                : t('kick.confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
