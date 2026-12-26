import { useRef, useState } from 'react';
import { useSettings } from '../../context/SettingsContext';
import { CHAT_PLATFORMS, SIMULATOR_QUICK_MESSAGES } from '../../utils/constants';

/** Panel Simulator Komentar: kirim komentar manual atau acak melalui pipeline chat. */
export default function SimulatorPanel({ emitAction, connected }) {
  const { t } = useSettings();
  const [message, setMessage] = useState('');
  const [platform, setPlatform] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [pending, setPending] = useState(null); // 'manual' | 'random' | null
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const pendingRef = useRef(false);

  const send = async (mode, payload) => {
    if (pendingRef.current) return;
    if (!connected) {
      setError(t('header.reconnectingAlert'));
      setInfo(null);
      return;
    }
    pendingRef.current = true;
    setPending(mode);
    setError(null);
    setInfo(null);
    try {
      const response = await emitAction('simulator:send', payload);
      if (!response.ok) {
        setError(`${response.error.message} (${response.error.code})`);
        return false;
      }
      return true;
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const handleManualSubmit = async (event) => {
    event.preventDefault();
    const trimmedMessage = message.trim();
    if (!trimmedMessage) {
      setError(t('simulator.errorEmpty'));
      setInfo(null);
      return;
    }

    const payload = { message: trimmedMessage };
    if (platform) payload.platform = platform;
    if (username.trim()) payload.username = username.trim();
    if (displayName.trim()) payload.displayName = displayName.trim();

    const ok = await send('manual', payload);
    if (ok) {
      setMessage('');
      setInfo(t('simulator.sentManual'));
    }
  };

  const handleRandom = async () => {
    const randomMessage =
      SIMULATOR_QUICK_MESSAGES[
        Math.floor(Math.random() * SIMULATOR_QUICK_MESSAGES.length)
      ];
    const ok = await send('random', { message: randomMessage });
    if (ok) {
      setInfo(t('simulator.sentRandom'));
    }
  };

  const busy = pending !== null;

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="simulator-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('simulator.eyebrow')}</p>
          <h2 id="simulator-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('simulator.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('simulator.subtitle')}</p>
        </div>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200">
          {t('simulator.badge')}
        </span>
      </div>

      <form onSubmit={handleManualSubmit} className="mt-5 space-y-4">
        <label htmlFor="simulator-message" className="block">
          <span className="field-label">{t('simulator.messageLabel')}</span>
          <input
            id="simulator-message"
            name="simulatorMessage"
            type="text"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={t('simulator.messagePlaceholder')}
            className="field-input font-mono"
            autoComplete="off"
          />
          <span className="field-hint">{t('simulator.messageHint')}</span>
        </label>

        <div className="grid gap-4 sm:grid-cols-3">
          <label htmlFor="simulator-platform" className="block">
            <span className="field-label">{t('simulator.platform')}</span>
            <select
              id="simulator-platform"
              name="simulatorPlatform"
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
              className="field-select"
            >
              <option value="">{t('simulator.randomOption')}</option>
              {CHAT_PLATFORMS.map((item) => (
                <option key={item} value={item}>
                  {item === 'youtube' ? 'YouTube' : item === 'tiktok' ? 'TikTok' : 'Twitch'}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="simulator-username" className="block">
            <span className="field-label">{t('simulator.username')}</span>
            <input
              id="simulator-username"
              name="simulatorUsername"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t('simulator.randomIfEmpty')}
              className="field-input"
              autoComplete="off"
            />
          </label>
          <label htmlFor="simulator-display-name" className="block">
            <span className="field-label">{t('simulator.displayName')}</span>
            <input
              id="simulator-display-name"
              name="simulatorDisplayName"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={t('simulator.randomIfEmpty')}
              className="field-input"
              autoComplete="off"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button type="submit" className="btn-primary" disabled={busy || !connected}>
            {pending === 'manual' ? t('simulator.sending') : t('simulator.sendComment')}
          </button>
          <button
            type="button"
            onClick={handleRandom}
            className="btn-secondary"
            disabled={busy || !connected}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-4 w-4"
            >
              <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
              <circle cx="8.5" cy="8.5" r="1" fill="currentColor" />
              <circle cx="15.5" cy="8.5" r="1" fill="currentColor" />
              <circle cx="12" cy="12" r="1" fill="currentColor" />
              <circle cx="8.5" cy="15.5" r="1" fill="currentColor" />
              <circle cx="15.5" cy="15.5" r="1" fill="currentColor" />
            </svg>
            {pending === 'random' ? t('simulator.sending') : t('simulator.sendRandom')}
          </button>
        </div>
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
    </section>
  );
}
