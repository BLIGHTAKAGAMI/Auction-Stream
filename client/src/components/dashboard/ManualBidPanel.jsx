import { useRef, useState } from 'react';
import { AUCTION_STATUS } from '../../utils/constants';
import { buildManualBidPayload } from '../../utils/auctionForm';
import { formatRupiah } from '../../utils/format';

/** Panel Manual Bid Override: host memasukkan bid atas nama penonton (platform manual). */
export default function ManualBidPanel({
  emitAction,
  status = AUCTION_STATUS.IDLE,
  connected,
  minNextBid,
  binPrice,
}) {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const pendingRef = useRef(false);

  const isLive = status === AUCTION_STATUS.LIVE;
  const disabled = pending || !connected || !isLive;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (pendingRef.current) return;

    const built = buildManualBidPayload({ displayName, username, amount });
    if (!built.ok) {
      setError(built.error);
      setInfo(null);
      return;
    }
    if (!connected) {
      setError('Tidak terhubung ke server.');
      setInfo(null);
      return;
    }

    pendingRef.current = true;
    setPending(true);
    setError(null);
    setInfo(null);
    try {
      const response = await emitAction('auction:manual_bid', built.payload);
      if (!response.ok) {
        setError(`${response.error.message} (${response.error.code})`);
        return;
      }
      setAmount('');
      setInfo('Manual bid berhasil dikirim.');
    } catch (err) {
      setError(err?.message || 'Gagal mengirim manual bid.');
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="manual-bid-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Override Host</p>
          <h2 id="manual-bid-title" className="mt-1 text-lg font-bold text-slate-50">
            Manual Bid
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Catat bid atas nama penonton dengan platform <strong>Manual</strong>.
          </p>
        </div>
        <span
          className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
            isLive
              ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
              : 'border-slate-500/30 bg-slate-500/10 text-slate-400'
          }`}
        >
          {isLive ? 'Siap menerima bid' : 'Hanya saat LIVE'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label htmlFor="manual-display-name" className="block">
            <span className="field-label">Nama Penawar</span>
            <input
              id="manual-display-name"
              name="manualDisplayName"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Contoh: Budi Santoso"
              className="field-input"
              autoComplete="off"
            />
          </label>
          <label htmlFor="manual-username" className="block">
            <span className="field-label">Username (opsional)</span>
            <input
              id="manual-username"
              name="manualUsername"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="Default: nama lowercase"
              className="field-input"
              autoComplete="off"
            />
          </label>
        </div>

        <label htmlFor="manual-amount" className="block">
          <span className="field-label">Nominal Bid (Rp)</span>
          <input
            id="manual-amount"
            name="manualAmount"
            type="number"
            inputMode="numeric"
            min={1}
            step="1"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder={
              typeof minNextBid === 'number' ? String(minNextBid) : 'Contoh: 150000'
            }
            className="field-input font-mono"
          />
          <span className="field-hint">
            {typeof minNextBid === 'number'
              ? `Minimum bid berikutnya: ${formatRupiah(minNextBid)}.`
              : 'Minimum bid muncul setelah lelang LIVE.'}{' '}
            Melewati blacklist &amp; anti-typo; BIN dan anti-snipe tetap berlaku.
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2.5">
          <button type="submit" className="btn-primary" disabled={disabled}>
            {pending ? 'Mengirim…' : 'Kirim Manual Bid'}
          </button>
          {typeof minNextBid === 'number' ? (
            <button
              type="button"
              onClick={() => setAmount(String(minNextBid))}
              disabled={pending || !isLive}
              className="btn-ghost"
            >
              Isi minimum {formatRupiah(minNextBid)}
            </button>
          ) : null}
        </div>

        {typeof binPrice === 'number' ? (
          <p className="text-xs text-slate-500">
            BIN aktif di {formatRupiah(binPrice)} — nominal ≥ BIN akan langsung SOLD.
          </p>
        ) : null}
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
