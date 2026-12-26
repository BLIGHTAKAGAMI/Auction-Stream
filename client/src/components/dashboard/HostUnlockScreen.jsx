import { useEffect, useRef, useState } from 'react';
import { useSettings } from '../../context/SettingsContext';

/**
 * Layar kunci host saat server mengaktifkan perlindungan `HOST_KEY`.
 */
export default function HostUnlockScreen({ onUnlock, error = null }) {
  const { t } = useSettings();
  const [key, setKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const displayedError = localError || error;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const trimmed = key.trim();
    if (!trimmed) {
      setLocalError(t('unlock.invalidKey'));
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setLocalError(null);

    try {
      const result = await onUnlock?.(trimmed);
      if (!mountedRef.current) return;
      if (result && result.ok === false) {
        setLocalError(result.error || t('unlock.invalidKey'));
      }
    } catch (err) {
      if (mountedRef.current) {
        setLocalError(err?.message || t('unlock.invalidKey'));
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <section
        className="panel w-full max-w-md p-6 sm:p-8"
        aria-labelledby="host-unlock-title"
      >
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-gold-400/35 bg-gold-400/10 text-gold-300"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-5 w-5"
            >
              <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <div>
            <p className="eyebrow">{t('unlock.eyebrow')}</p>
            <h1 id="host-unlock-title" className="mt-0.5 text-xl font-bold text-slate-50">
              {t('unlock.title')}
            </h1>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-400">
          {t('unlock.description')}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label htmlFor="host-key-input" className="block">
            <span className="field-label">{t('unlock.label')}</span>
            <input
              id="host-key-input"
              name="hostKey"
              type="password"
              value={key}
              onChange={(event) => {
                setKey(event.target.value);
                if (localError) setLocalError(null);
              }}
              disabled={submitting}
              placeholder={t('unlock.placeholder')}
              autoComplete="current-password"
              className="field-input font-mono"
            />
          </label>

          {displayedError ? (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
            >
              {displayedError}
            </p>
          ) : null}

          <button type="submit" disabled={submitting} className="btn-primary w-full">
            {submitting ? t('common.loading') : t('unlock.submit')}
          </button>
        </form>
      </section>
    </main>
  );
}
