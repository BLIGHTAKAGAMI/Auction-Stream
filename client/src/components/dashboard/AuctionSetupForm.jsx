import { useState } from 'react';
import { isActiveStatus } from '../../utils/constants';

function NumberField({ id, label, value, onChange, hint, min = 1, ...rest }) {
  return (
    <label htmlFor={id} className="block">
      <span className="field-label">{label}</span>
      <input
        id={id}
        name={id}
        type="number"
        inputMode="numeric"
        min={min}
        step="1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="field-input font-mono"
        {...rest}
      />
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

/**
 * Form pengaturan item lelang + Pengaturan Lanjutan.
 * Perubahan form hanya dikirim saat host menekan START.
 */
export default function AuctionSetupForm({
  form,
  onChange,
  error = '',
  status = 'IDLE',
  disabled = false,
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const active = isActiveStatus(status);

  const update = (field) => (value) => {
    onChange({ ...form, [field]: value });
  };

  const updateFromEvent = (field) => (event) => {
    onChange({ ...form, [field]: event.target.value });
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="auction-setup-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Konfigurasi Lelang</p>
          <h2 id="auction-setup-title" className="mt-1 text-lg font-bold text-slate-50">
            Pengaturan Item
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Isi detail barang lalu tekan <span className="font-semibold text-gold-300">START</span>{' '}
            pada panel kontrol.
          </p>
        </div>
        {active ? (
          <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-[11px] font-semibold text-amber-200">
            Perubahan berlaku untuk lelang berikutnya
          </span>
        ) : null}
      </div>

      <div className="mt-5 space-y-5">
        <label htmlFor="itemName" className="block">
          <span className="field-label">Nama Barang</span>
          <input
            id="itemName"
            name="itemName"
            type="text"
            maxLength={120}
            value={form.itemName}
            onChange={updateFromEvent('itemName')}
            disabled={disabled}
            placeholder="Contoh: Mechanical Keyboard Custom 65%"
            className="field-input"
            autoComplete="off"
          />
          <span className="field-hint">Wajib diisi, maksimal 120 karakter.</span>
        </label>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <NumberField
            id="openBid"
            label="Open Bid (Rp)"
            value={form.openBid}
            onChange={update('openBid')}
            disabled={disabled}
            min={1}
            hint="Harga pembuka lelang."
          />
          <NumberField
            id="bidIncrement"
            label="Bid Increment (Rp)"
            value={form.bidIncrement}
            onChange={update('bidIncrement')}
            disabled={disabled}
            min={1}
            hint="Kelipatan minimum kenaikan bid."
          />
          <NumberField
            id="durationSeconds"
            label="Durasi Timer (detik)"
            value={form.durationSeconds}
            onChange={update('durationSeconds')}
            disabled={disabled}
            min={1}
            max={86400}
            hint="1–86.400 detik."
          />
          <NumberField
            id="binPrice"
            label="Harga BIN (opsional)"
            value={form.binPrice}
            onChange={update('binPrice')}
            disabled={disabled}
            min={1}
            placeholder="Kosongkan bila BIN nonaktif"
            hint="Harus lebih besar dari open bid."
          />
        </div>

        <div className="rounded-2xl border border-white/10 bg-ink-950/45">
          <button
            type="button"
            onClick={() => setShowAdvanced((value) => !value)}
            aria-expanded={showAdvanced}
            aria-controls="advanced-settings"
            className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3.5 text-left transition hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/60"
          >
            <span>
              <span className="block text-sm font-semibold text-slate-100">
                Pengaturan Lanjutan
              </span>
              <span className="mt-0.5 block text-xs text-slate-500">
                Angka polos, anti-typo cap, dan anti-sniping
              </span>
            </span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                showAdvanced ? 'rotate-180' : ''
              }`}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          {showAdvanced ? (
            <div id="advanced-settings" className="space-y-5 border-t border-white/10 px-4 py-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium text-slate-200">Terima Angka Polos</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Jika aktif, penonton cukup mengetik angka tanpa prefix <code>!bid</code>.
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={form.allowPlainNumber}
                    onChange={(event) => update('allowPlainNumber')(event.target.checked)}
                    disabled={disabled}
                  />
                  <span className="relative h-6 w-11 rounded-full bg-slate-700 transition peer-checked:bg-gold-500 peer-focus-visible:ring-2 peer-focus-visible:ring-gold-300 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-ink-900 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-5" />
                  <span className="min-w-[3.5rem] text-xs font-semibold text-slate-300">
                    {form.allowPlainNumber ? 'Aktif' : 'Nonaktif'}
                  </span>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <label htmlFor="plainNumberMultiplier" className="block">
                  <span className="field-label">Multiplier Angka Polos</span>
                  <select
                    id="plainNumberMultiplier"
                    name="plainNumberMultiplier"
                    value={form.plainNumberMultiplier}
                    onChange={updateFromEvent('plainNumberMultiplier')}
                    disabled={disabled || !form.allowPlainNumber}
                    className="field-select"
                  >
                    <option value="1000">×1000 (150 → Rp 150.000)</option>
                    <option value="1">×1 (nominal penuh)</option>
                  </select>
                  <span className="field-hint">Berlaku untuk angka polos &lt; 1000.</span>
                </label>

                <NumberField
                  id="antiTypoCapMultiplier"
                  label="Anti-Typo Cap (× increment)"
                  value={form.antiTypoCapMultiplier}
                  onChange={update('antiTypoCapMultiplier')}
                  disabled={disabled}
                  min={0}
                  hint="0 = nonaktif. Default 10×."
                />
                <NumberField
                  id="antiSnipeThresholdSec"
                  label="Ambang Anti-Sniping (detik)"
                  value={form.antiSnipeThresholdSec}
                  onChange={update('antiSnipeThresholdSec')}
                  disabled={disabled}
                  min={0}
                  hint="Bid di bawah ambang memperpanjang timer. 0 = nonaktif."
                />
                <NumberField
                  id="antiSnipeExtendSec"
                  label="Perpanjangan Anti-Sniping (detik)"
                  value={form.antiSnipeExtendSec}
                  onChange={update('antiSnipeExtendSec')}
                  disabled={disabled}
                  min={0}
                  hint="Tambahan waktu tiap perpanjangan."
                />
              </div>
            </div>
          ) : null}
        </div>

        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200"
          >
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
