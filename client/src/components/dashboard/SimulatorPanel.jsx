import { useRef, useState } from 'react';
import { CHAT_PLATFORMS, SIMULATOR_QUICK_MESSAGES } from '../../utils/constants';

/** Panel Simulator Komentar: kirim komentar manual atau acak melalui pipeline chat. */
export default function SimulatorPanel({ emitAction, connected }) {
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
      setError('Tidak terhubung ke server.');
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
      setError('Teks komentar wajib diisi.');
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
      setInfo('Komentar manual terkirim ke pipeline lelang.');
    }
  };

  const handleRandom = async () => {
    const randomMessage =
      SIMULATOR_QUICK_MESSAGES[
        Math.floor(Math.random() * SIMULATOR_QUICK_MESSAGES.length)
      ];
    // Field lain sengaja tidak dikirim agar server mengacak platform & identitas.
    const ok = await send('random', { message: randomMessage });
    if (ok) {
      setInfo('Komentar acak terkirim (platform & identitas diacak server).');
    }
  };

  const busy = pending !== null;

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="simulator-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Uji Alur Lelang</p>
          <h2 id="simulator-title" className="mt-1 text-lg font-bold text-slate-50">
            Simulator Komentar
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Komentar palsu masuk lewat pipeline yang sama dengan chat asli.
          </p>
        </div>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200">
          Tanpa konektor
        </span>
      </div>

      <form onSubmit={handleManualSubmit} className="mt-5 space-y-4">
        <label htmlFor="simulator-message" className="block">
          <span className="field-label">Komentar</span>
          <input
            id="simulator-message"
            name="simulatorMessage"
            type="text"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Contoh: !bid 150k, 150, BIN, mantap bos"
            className="field-input font-mono"
            autoComplete="off"
          />
          <span className="field-hint">
            Format didukung: <code>!bid 50k</code>, <code>50rb</code>, <code>1.5jt</code>,{' '}
            <code>150</code>, <code>BIN</code>.
          </span>
        </label>

        <div className="grid gap-4 sm:grid-cols-3">
          <label htmlFor="simulator-platform" className="block">
            <span className="field-label">Platform</span>
            <select
              id="simulator-platform"
              name="simulatorPlatform"
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
              className="field-select"
            >
              <option value="">Acak</option>
              {CHAT_PLATFORMS.map((item) => (
                <option key={item} value={item}>
                  {item === 'youtube' ? 'YouTube' : item === 'tiktok' ? 'TikTok' : 'Twitch'}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="simulator-username" className="block">
            <span className="field-label">Username (opsional)</span>
            <input
              id="simulator-username"
              name="simulatorUsername"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="Acak bila kosong"
              className="field-input"
              autoComplete="off"
            />
          </label>
          <label htmlFor="simulator-display-name" className="block">
            <span className="field-label">Nama Tampilan (opsional)</span>
            <input
              id="simulator-display-name"
              name="simulatorDisplayName"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Acak bila kosong"
              className="field-input"
              autoComplete="off"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button type="submit" className="btn-primary" disabled={busy || !connected}>
            {pending === 'manual' ? 'Mengirim…' : 'Kirim Komentar'}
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
            {pending === 'random' ? 'Mengirim…' : 'Kirim Acak'}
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
