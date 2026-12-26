import { useEffect, useRef, useState } from 'react';
import { isValidClientMediaUrl, resolveMediaUrl } from '../../config/server';
import { useSettings } from '../../context/SettingsContext';
import { isActiveStatus, ITEM_DISPLAY_MODES } from '../../utils/constants';
import { ALLOWED_IMAGE_TYPES, uploadMediaFile } from '../../utils/upload';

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
 * Form pengaturan item lelang + media gambar + Pengaturan Lanjutan.
 * Perubahan form hanya dikirim saat host menekan START.
 */
export default function AuctionSetupForm({
  form,
  onChange,
  error = '',
  status = 'IDLE',
  disabled = false,
  hostKey,
}) {
  const { t, language, currency, hostKey: ctxHostKey } = useSettings();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [previewFailed, setPreviewFailed] = useState(false);

  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);
  const formRef = useRef(form);
  formRef.current = form;
  const active = isActiveStatus(status);
  const effectiveHostKey = hostKey ?? ctxHostKey ?? '';

  const itemDisplayMode = form.itemDisplayMode || 'text';
  const itemImageUrl = form.itemImageUrl || '';
  const showImageFields =
    itemDisplayMode === 'image_text' || itemDisplayMode === 'image_only';
  const resolvedPreviewUrl = resolveMediaUrl(itemImageUrl);
  const currencySuffix =
    currency?.type === 'text' && typeof currency?.value === 'string' && currency.value.trim()
      ? ` (${currency.value.trim()})`
      : '';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPreviewFailed(false);
  }, [itemImageUrl]);

  const update = (field) => (value) => {
    onChange({ ...formRef.current, [field]: value });
  };

  const updateFromEvent = (field) => (event) => {
    onChange({ ...formRef.current, [field]: event.target.value });
  };

  const handleUploadItemImage = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setUploading(true);
    setUploadError('');

    try {
      const result = await uploadMediaFile(file, {
        kind: 'item',
        hostKey: effectiveHostKey,
      });
      if (!mountedRef.current) return;
      onChange({ ...formRef.current, itemImageUrl: result.url });
      setPreviewFailed(false);
    } catch (err) {
      if (mountedRef.current) {
        setUploadError(err?.message || 'Upload gagal.');
      }
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleClearImage = () => {
    onChange({ ...formRef.current, itemImageUrl: '' });
    setUploadError('');
    setPreviewFailed(false);
  };

  const displayModeLabel = (mode) => {
    switch (mode) {
      case 'image_text':
        return t('setup.modeImageText');
      case 'image_only':
        return t('setup.modeImageOnly');
      case 'text':
      default:
        return t('setup.modeText');
    }
  };

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="auction-setup-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">{t('setup.eyebrow')}</p>
          <h2 id="auction-setup-title" className="mt-1 text-lg font-bold text-slate-50">
            {t('setup.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-400">{t('setup.subtitle')}</p>
        </div>
        {active ? (
          <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-[11px] font-semibold text-amber-200">
            {t('setup.activeNotice')}
          </span>
        ) : null}
      </div>

      <div className="mt-5 space-y-5">
        <label htmlFor="itemName" className="block">
          <span className="field-label">{t('setup.itemName')}</span>
          <input
            id="itemName"
            name="itemName"
            type="text"
            maxLength={120}
            value={form.itemName}
            onChange={updateFromEvent('itemName')}
            disabled={disabled}
            placeholder={t('setup.itemNamePlaceholder')}
            className="field-input"
            autoComplete="off"
          />
          <span className="field-hint">{t('setup.itemNameHint')}</span>
        </label>

        {/* Item display mode & media */}
        <div className="space-y-3 rounded-2xl border border-white/10 bg-ink-950/45 p-4">
          <div>
            <span id="item-display-mode-label" className="field-label">
              {t('setup.itemDisplayMode')}
            </span>
            <div
              role="group"
              aria-labelledby="item-display-mode-label"
              className="flex flex-wrap gap-2"
            >
              {ITEM_DISPLAY_MODES.map((mode) => {
                const selected = itemDisplayMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => update('itemDisplayMode')(mode)}
                    className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      selected
                        ? 'border-gold-400/60 bg-gold-400/15 text-gold-200'
                        : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/20 hover:bg-white/[0.06]'
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {displayModeLabel(mode)}
                  </button>
                );
              })}
            </div>
          </div>

          {showImageFields ? (
            <div className="space-y-3 border-t border-white/10 pt-3">
              <label htmlFor="itemImageUrl" className="block">
                <span className="field-label">{t('setup.itemImageUrl')}</span>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id="itemImageUrl"
                    name="itemImageUrl"
                    type="text"
                    maxLength={1000}
                    value={itemImageUrl}
                    onChange={(event) => {
                      update('itemImageUrl')(event.target.value);
                      if (uploadError) setUploadError('');
                    }}
                    disabled={disabled || uploading}
                    placeholder={t('setup.itemImagePlaceholder')}
                    className="field-input font-mono"
                    autoComplete="off"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ALLOWED_IMAGE_TYPES.join(',')}
                    aria-label={t('common.uploadImage')}
                    className="sr-only"
                    disabled={disabled || uploading}
                    onChange={handleUploadItemImage}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={disabled || uploading}
                    className="btn-secondary shrink-0"
                  >
                    {uploading ? t('common.uploading') : t('common.uploadImage')}
                  </button>
                  {itemImageUrl.trim() !== '' ? (
                    <button
                      type="button"
                      onClick={handleClearImage}
                      disabled={disabled || uploading}
                      className="btn-ghost shrink-0"
                    >
                      {t('common.clear')}
                    </button>
                  ) : null}
                </div>
                <span className="field-hint">{t('setup.itemImageHint')}</span>
              </label>

              {uploadError ? (
                <p
                  role="alert"
                  className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  {uploadError}
                </p>
              ) : null}

              {itemImageUrl.trim() !== '' ? (
                <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-ink-950/70 p-2.5">
                  {resolvedPreviewUrl && !previewFailed ? (
                    <img
                      src={resolvedPreviewUrl}
                      alt={form.itemName?.trim() || t('setup.itemImageUrl')}
                      onError={() => setPreviewFailed(true)}
                      className="h-16 w-16 shrink-0 rounded-lg border border-white/10 bg-ink-900 object-contain"
                    />
                  ) : (
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-dashed border-white/15 bg-ink-900 text-xs text-slate-500">
                      —
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    {!isValidClientMediaUrl(itemImageUrl) ? (
                      <p className="text-xs text-amber-300">{t('common.orPasteUrl')}</p>
                    ) : previewFailed ? (
                      <p className="text-xs text-amber-300">
                        {language === 'en'
                          ? 'Image failed to load for preview; check the URL or upload again.'
                          : 'Gambar gagal dimuat untuk pratinjau, periksa URL atau unggah ulang.'}
                      </p>
                    ) : (
                      <p className="truncate font-mono text-xs text-slate-300">
                        {itemImageUrl.trim()}
                      </p>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <NumberField
            id="openBid"
            label={`${t('setup.openBid')}${currencySuffix}`}
            value={form.openBid}
            onChange={update('openBid')}
            disabled={disabled}
            min={1}
            hint={t('setup.openBidHint')}
          />
          <NumberField
            id="bidIncrement"
            label={`${t('setup.bidIncrement')}${currencySuffix}`}
            value={form.bidIncrement}
            onChange={update('bidIncrement')}
            disabled={disabled}
            min={1}
            hint={t('setup.bidIncrementHint')}
          />
          <NumberField
            id="durationSeconds"
            label={t('setup.durationSeconds')}
            value={form.durationSeconds}
            onChange={update('durationSeconds')}
            disabled={disabled}
            min={1}
            max={86400}
            hint={t('setup.durationSecondsHint')}
          />
          <NumberField
            id="binPrice"
            label={t('setup.binPrice')}
            value={form.binPrice}
            onChange={update('binPrice')}
            disabled={disabled}
            min={1}
            placeholder={t('setup.binPricePlaceholder')}
            hint={t('setup.binPriceHint')}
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
                {t('setup.advancedTitle')}
              </span>
              <span className="mt-0.5 block text-xs text-slate-500">
                {t('setup.advancedSubtitle')}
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
                  <p className="text-sm font-medium text-slate-200">
                    {t('setup.allowPlainNumber')}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {t('setup.allowPlainNumberHint')}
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
                    {form.allowPlainNumber ? t('common.active') : t('common.inactive')}
                  </span>
                </label>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <label htmlFor="plainNumberMultiplier" className="block">
                  <span className="field-label">{t('setup.plainMultiplier')}</span>
                  <select
                    id="plainNumberMultiplier"
                    name="plainNumberMultiplier"
                    value={form.plainNumberMultiplier}
                    onChange={updateFromEvent('plainNumberMultiplier')}
                    disabled={disabled || !form.allowPlainNumber}
                    className="field-select"
                  >
                    <option value="1000">{t('setup.plainMultiplier1000')}</option>
                    <option value="1">{t('setup.plainMultiplier1')}</option>
                  </select>
                  <span className="field-hint">{t('setup.plainMultiplierHint')}</span>
                </label>

                <NumberField
                  id="antiTypoCapMultiplier"
                  label={t('setup.antiTypoCap')}
                  value={form.antiTypoCapMultiplier}
                  onChange={update('antiTypoCapMultiplier')}
                  disabled={disabled}
                  min={0}
                  hint={t('setup.antiTypoCapHint')}
                />
                <NumberField
                  id="antiSnipeThresholdSec"
                  label={t('setup.antiSnipeThreshold')}
                  value={form.antiSnipeThresholdSec}
                  onChange={update('antiSnipeThresholdSec')}
                  disabled={disabled}
                  min={0}
                  hint={t('setup.antiSnipeThresholdHint')}
                />
                <NumberField
                  id="antiSnipeExtendSec"
                  label={t('setup.antiSnipeExtend')}
                  value={form.antiSnipeExtendSec}
                  onChange={update('antiSnipeExtendSec')}
                  disabled={disabled}
                  min={0}
                  hint={t('setup.antiSnipeExtendHint')}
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
