import { useRef, useState } from 'react';
import { useSettings } from '../../context/SettingsContext';
import { AUCTION_STATUS } from '../../utils/constants';
import { buildManualBidPayload } from '../../utils/auctionForm';
import { formatAmountWithCurrency } from '../../utils/format';

/** Panel Manual Bid Override: host memasukkan bid atas nama penonton (platform manual). */
export default function ManualBidPanel({
  emitAction,
  status = AUCTION_STATUS.IDLE,
  connected,
  minNextBid,
  binPrice,
}) {
  const { t, currency, language } = useSettings();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);
  const pendingRef = useRef(false);

  const isLive = status === AUCTION_STATUS.LIVE;
  const disabled = pending || !connected || !isLive;
  const currencySuffix =
    currency?.type === 'text' && typeof currency?.value === 'string' && currency.value.trim()
      ? ` (${currency.value.trim()})`
      : '';
  const minBidText =
    typeof minNextBid === 'number' ? formatAmountWithCurrency(minNextBid, currency) : null;
  const binText =
    typeof binPrice === 'number' ? formatAmountWithCurrency(binPrice, currency) : null;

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
      setError(t('header.reconnectingAlert'));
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
      setInfo(t('manual.sentSuccess'));
    } catch (err) {
      setError(
        err?.message ||
          (language === 'en' ? 'Failed to send manual bid.' : 'Gagal mengirim manual bid.'),
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="manual-bid-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('manual.eyebrow')}</p>
          <h2 id="manual-bid-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('manual.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('manual.subtitle')}</p>
        </div>
        <span
          className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
            isLive
              ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
              : 'border-white/10 bg-white/[0.04] text-slate-400'
          }`}
        >
          {isLive ? t('manual.ready') : t('manual.liveOnly')}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label htmlFor="manual-display-name" className="block">
            <span className="field-label">{t('manual.bidderName')}</span>
            <input
              id="manual-display-name"
              name="manualDisplayName"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={t('manual.bidderNamePlaceholder')}
              className="field-input"
              autoComplete="off"
            />
          </label>
          <label htmlFor="manual-username" className="block">
            <span className="field-label">{t('simulator.username')}</span>
            <input
              id="manual-username"
              name="manualUsername"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t('manual.usernamePlaceholder')}
              className="field-input"
              autoComplete="off"
            />
          </label>
        </div>

        <label htmlFor="manual-amount" className="block">
          <span className="field-label">{`${t('manual.amountLabel')}${currencySuffix}`}</span>
          <input
            id="manual-amount"
            name="manualAmount"
            type="number"
            inputMode="numeric"
            min={1}
            step="1"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder={typeof minNextBid === 'number' ? String(minNextBid) : '150000'}
            className="field-input font-mono"
          />
          <span className="field-hint">
            {minBidText
              ? t('manual.amountHintMin', { amount: minBidText })
              : t('manual.amountHintIdle')}{' '}
            {t('manual.amountHintExtra')}
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2.5">
          <button type="submit" className="btn-primary" disabled={disabled}>
            {pending ? t('simulator.sending') : t('manual.submit')}
          </button>
          {minBidText ? (
            <button
              type="button"
              onClick={() => setAmount(String(minNextBid))}
              disabled={pending || !isLive}
              className="btn-ghost"
            >
              {t('manual.fillMin', { amount: minBidText })}
            </button>
          ) : null}
        </div>

        {binText ? (
          <p className="text-xs text-slate-500">
            {t('manual.binNotice', { amount: binText })}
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
