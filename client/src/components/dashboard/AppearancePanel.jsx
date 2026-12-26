import { useEffect, useRef, useState } from 'react';
import { isValidClientMediaUrl } from '../../config/server';
import { useSettings } from '../../context/SettingsContext';
import {
  DEFAULT_CURRENCY,
  DEFAULT_OVERLAY,
  DEFAULT_SETTINGS,
  OVERLAY_POSITIONS,
} from '../../utils/constants';
import { ALLOWED_IMAGE_TYPES, uploadMediaFile } from '../../utils/upload';
import CurrencyAmount from '../CurrencyAmount';

const EMOJI_PRESETS = Object.freeze(['💎', '🪙', '⭐', '🔥', '💵', '🎟️', '🏆', '❤️']);
const MAX_CURRENCY_TEXT_LENGTH = 12;
const MAX_CURRENCY_EMOJI_LENGTH = 16;

function normalizeDraftValueForType(nextType, currentValue) {
  const trimmed = typeof currentValue === 'string' ? currentValue.trim() : '';
  const looksLikeUrl = /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/uploads/');

  if (nextType === 'text') {
    if (!trimmed || looksLikeUrl || trimmed.length > MAX_CURRENCY_TEXT_LENGTH) {
      return DEFAULT_CURRENCY.value;
    }
    return trimmed;
  }

  if (nextType === 'emoji') {
    if (!trimmed || looksLikeUrl || trimmed === DEFAULT_CURRENCY.value) {
      return '💎';
    }
    return trimmed;
  }

  if (nextType === 'image') {
    return isValidClientMediaUrl(trimmed) ? trimmed : '';
  }

  return trimmed;
}

/**
 * Panel pengaturan global: bahasa ID/EN, mata uang (teks/emoji/logo), dan posisi/mode OBS overlay.
 */
export default function AppearancePanel({
  settings,
  emitAction,
  connected = true,
  hostKey,
}) {
  const ctx = useSettings();
  const t = ctx.t;
  const activeSettings = settings ?? ctx.settings ?? DEFAULT_SETTINGS;
  const activeLanguage = activeSettings.language === 'en' ? 'en' : 'id';
  const uiLang = ctx.language === 'en' ? 'en' : 'id';
  const activeCurrency = activeSettings.currency ?? DEFAULT_CURRENCY;
  const activeOverlay = activeSettings.overlay ?? DEFAULT_OVERLAY;
  const effectiveHostKey = hostKey ?? ctx.hostKey ?? '';

  const [currencyType, setCurrencyType] = useState(
    activeCurrency.type ?? DEFAULT_CURRENCY.type,
  );
  const [currencyValue, setCurrencyValue] = useState(
    activeCurrency.value ?? DEFAULT_CURRENCY.value,
  );
  const [currencyPosition, setCurrencyPosition] = useState(
    activeCurrency.position ?? DEFAULT_CURRENCY.position,
  );
  const [thousandSeparator, setThousandSeparator] = useState(
    activeCurrency.thousandSeparator ?? DEFAULT_CURRENCY.thousandSeparator,
  );

  const [savingSection, setSavingSection] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);

  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCurrencyType(activeCurrency.type ?? DEFAULT_CURRENCY.type);
    setCurrencyValue(activeCurrency.value ?? DEFAULT_CURRENCY.value);
    setCurrencyPosition(activeCurrency.position ?? DEFAULT_CURRENCY.position);
    setThousandSeparator(
      activeCurrency.thousandSeparator ?? DEFAULT_CURRENCY.thousandSeparator,
    );
  }, [
    activeCurrency.type,
    activeCurrency.value,
    activeCurrency.position,
    activeCurrency.thousandSeparator,
  ]);

  const sendSettingsPatch = async (section, patch) => {
    if (savingRef.current) return false;
    if (!connected) {
      setError(t('header.reconnectingAlert'));
      setInfo(null);
      return false;
    }
    if (typeof emitAction !== 'function') return false;

    savingRef.current = true;
    setSavingSection(section);
    setError(null);
    setInfo(null);

    try {
      const response = await emitAction('settings:update', patch);
      if (!mountedRef.current) return false;
      if (!response?.ok) {
        const message = response?.error?.message || t('stage.actionFailed', { action: 'settings:update' });
        const code = response?.error?.code;
        setError(code ? `${message} (${code})` : message);
        return false;
      }
      setInfo(t('common.saved'));
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setError(err?.message || t('stage.actionFailed', { action: 'settings:update' }));
      }
      return false;
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSavingSection(null);
      }
    }
  };

  const handleSelectCurrencyType = (nextType) => {
    if (nextType === currencyType) return;
    setCurrencyType(nextType);
    setCurrencyValue((prev) => normalizeDraftValueForType(nextType, prev));
    setError(null);
    setInfo(null);
  };

  const handleUploadLogo = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setUploading(true);
    setError(null);
    setInfo(null);

    try {
      const uploaded = await uploadMediaFile(file, {
        kind: 'currency',
        hostKey: effectiveHostKey,
      });
      if (!mountedRef.current) return;
      setCurrencyType('image');
      setCurrencyValue(uploaded.url);
    } catch (err) {
      if (mountedRef.current) {
        setError(err?.message || 'Upload gagal.');
      }
    } finally {
      if (mountedRef.current) {
        setUploading(false);
      }
    }
  };

  const handleApplyCurrency = async (event) => {
    event.preventDefault();
    const trimmed = currencyValue.trim();

    if (!trimmed) {
      setError(
        uiLang === 'en'
          ? `${t('appearance.currencyValue')} is required.`
          : `${t('appearance.currencyValue')} wajib diisi.`,
      );
      setInfo(null);
      return;
    }

    if (currencyType === 'text' && trimmed.length > MAX_CURRENCY_TEXT_LENGTH) {
      setError(
        uiLang === 'en'
          ? `Text symbol must be at most ${MAX_CURRENCY_TEXT_LENGTH} characters.`
          : `Simbol teks maksimal ${MAX_CURRENCY_TEXT_LENGTH} karakter.`,
      );
      setInfo(null);
      return;
    }

    if (currencyType === 'emoji' && trimmed.length > MAX_CURRENCY_EMOJI_LENGTH) {
      setError(
        uiLang === 'en'
          ? `Emoji symbol must be at most ${MAX_CURRENCY_EMOJI_LENGTH} characters.`
          : `Simbol emoji maksimal ${MAX_CURRENCY_EMOJI_LENGTH} karakter.`,
      );
      setInfo(null);
      return;
    }

    if (currencyType === 'image' && !isValidClientMediaUrl(trimmed)) {
      setError(t('common.orPasteUrl'));
      setInfo(null);
      return;
    }

    await sendSettingsPatch('currency', {
      currency: {
        type: currencyType,
        value: trimmed,
        position: currencyPosition,
        thousandSeparator,
      },
    });
  };

  const draftCurrency = {
    type: currencyType,
    value: currencyValue.trim() || DEFAULT_CURRENCY.value,
    position: currencyPosition,
    thousandSeparator,
  };

  const overlayPositionLabel = (pos) => {
    switch (pos) {
      case 'top':
        return t('appearance.posTop');
      case 'bottom-left':
        return t('appearance.posBottomLeft');
      case 'bottom-right':
        return t('appearance.posBottomRight');
      case 'bottom':
      default:
        return t('appearance.posBottom');
    }
  };

  const busy = savingSection !== null;

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="appearance-panel-title">
      <div>
        <p className="eyebrow">{t('appearance.eyebrow')}</p>
        <h2 id="appearance-panel-title" className="mt-1 text-lg font-bold text-slate-50">
          {t('appearance.title')}
        </h2>
        <p className="mt-1 text-sm text-slate-400">{t('appearance.subtitle')}</p>
      </div>

      <div className="mt-6 space-y-6">
        {/* Language & OBS Overlay (instant apply) */}
        <div className="grid gap-4 rounded-2xl border border-white/10 bg-ink-950/45 p-4 sm:grid-cols-3">
          <div>
            <span className="field-label">{t('appearance.language')}</span>
            <div className="inline-flex rounded-xl border border-white/10 bg-ink-950 p-1">
              {['id', 'en'].map((lang) => {
                const active = activeLanguage === lang;
                const label = lang === 'id' ? t('header.langId') : t('header.langEn');
                return (
                  <button
                    key={lang}
                    type="button"
                    aria-pressed={active}
                    disabled={!connected || busy}
                    onClick={() => {
                      if (lang !== activeLanguage) {
                        void sendSettingsPatch('language', { language: lang });
                      }
                    }}
                    className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                      active
                        ? 'bg-gold-400 text-ink-950 shadow-gold'
                        : 'text-slate-300 hover:bg-white/5 hover:text-slate-100'
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <label htmlFor="overlay-position-select" className="block">
            <span className="field-label">{t('appearance.overlayPosition')}</span>
            <select
              id="overlay-position-select"
              value={activeOverlay.position}
              disabled={!connected || busy}
              onChange={(event) => {
                void sendSettingsPatch('overlay', {
                  overlay: { position: event.target.value },
                });
              }}
              className="field-select"
            >
              {OVERLAY_POSITIONS.map((pos) => (
                <option key={pos} value={pos}>
                  {overlayPositionLabel(pos)}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col justify-between">
            <span className="field-label">{t('appearance.overlayCompact')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(activeOverlay.compact)}
              aria-label={t('appearance.overlayCompact')}
              disabled={!connected || busy}
              onClick={() => {
                void sendSettingsPatch('overlay', {
                  overlay: { compact: !activeOverlay.compact },
                });
              }}
              className="inline-flex h-[42px] items-center justify-between gap-3 rounded-xl border border-white/10 bg-ink-950/70 px-3.5 text-sm font-medium text-slate-200 transition hover:border-white/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>
                {activeOverlay.compact ? t('common.active') : t('common.inactive')}
              </span>
              <span
                aria-hidden="true"
                className={`relative h-5 w-9 rounded-full transition ${
                  activeOverlay.compact ? 'bg-gold-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition ${
                    activeOverlay.compact ? 'translate-x-4' : ''
                  }`}
                />
              </span>
            </button>
          </div>
        </div>

        {/* Currency configuration */}
        <form onSubmit={handleApplyCurrency} className="space-y-4">
          <div>
            <span className="field-label">{t('appearance.currencyType')}</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('appearance.currencyType')}>
              {[
                { type: 'text', label: t('appearance.currencyTypeText') },
                { type: 'emoji', label: t('appearance.currencyTypeEmoji') },
                { type: 'image', label: t('appearance.currencyTypeImage') },
              ].map((option) => {
                const active = currencyType === option.type;
                return (
                  <button
                    key={option.type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectCurrencyType(option.type)}
                    className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      active
                        ? 'border-gold-400/60 bg-gold-400/15 text-gold-200'
                        : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/20 hover:bg-white/[0.06]'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {currencyType === 'emoji' ? (
            <div className="flex flex-wrap gap-2" aria-label="Emoji presets">
              {EMOJI_PRESETS.map((emoji) => {
                const active = currencyValue === emoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setCurrencyValue(emoji);
                      setError(null);
                    }}
                    className={`flex h-9 w-9 items-center justify-center rounded-xl border text-base transition ${
                      active
                        ? 'border-gold-400 bg-gold-400/20'
                        : 'border-white/10 bg-ink-950/70 hover:border-white/25'
                    }`}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="space-y-2">
            <label htmlFor="currency-value-input" className="block">
              <span className="field-label">{t('appearance.currencyValue')}</span>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="currency-value-input"
                  name="currencyValue"
                  type="text"
                  value={currencyValue}
                  onChange={(event) => {
                    setCurrencyValue(event.target.value);
                    if (error) setError(null);
                  }}
                  maxLength={
                    currencyType === 'image'
                      ? 1000
                      : currencyType === 'emoji'
                        ? MAX_CURRENCY_EMOJI_LENGTH
                        : MAX_CURRENCY_TEXT_LENGTH
                  }
                  placeholder={
                    currencyType === 'image'
                      ? t('common.orPasteUrl')
                      : currencyType === 'emoji'
                        ? '💎'
                        : 'Rp'
                  }
                  className="field-input font-mono"
                  autoComplete="off"
                />
                {currencyType === 'image' ? (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={ALLOWED_IMAGE_TYPES.join(',')}
                      aria-label={t('common.uploadImage')}
                      className="sr-only"
                      disabled={uploading}
                      onChange={handleUploadLogo}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading}
                      className="btn-secondary shrink-0"
                    >
                      {uploading ? t('common.uploading') : t('common.uploadImage')}
                    </button>
                  </>
                ) : null}
              </div>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <span className="field-label">{t('appearance.currencyPosition')}</span>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: 'prefix', label: t('appearance.positionPrefix') },
                  { value: 'suffix', label: t('appearance.positionSuffix') },
                ].map((opt) => {
                  const active = currencyPosition === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCurrencyPosition(opt.value)}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        active
                          ? 'border-gold-400/60 bg-gold-400/15 text-gold-200'
                          : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/20'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="field-label">{t('appearance.thousandSeparator')}</span>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: '.', label: t('appearance.separatorDot') },
                  { value: ',', label: t('appearance.separatorComma') },
                ].map((opt) => {
                  const active = thousandSeparator === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setThousandSeparator(opt.value)}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        active
                          ? 'border-gold-400/60 bg-gold-400/15 text-gold-200'
                          : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/20'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-ink-950/60 px-4 py-3.5">
            <div>
              <span className="field-label mb-1">{t('appearance.preview')}</span>
              <div data-testid="currency-preview">
                <CurrencyAmount
                  amount={150000}
                  currency={draftCurrency}
                  className="font-mono text-xl font-bold text-gold-300"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={!connected || busy || uploading}
              className="btn-primary"
            >
              {savingSection === 'currency'
                ? t('common.saving')
                : t('appearance.saveSettings')}
            </button>
          </div>
        </form>

        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
          >
            {error}
          </p>
        ) : null}

        {info ? (
          <p
            role="status"
            className="rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-3.5 py-2.5 text-sm text-emerald-200"
          >
            {info}
          </p>
        ) : null}
      </div>
    </section>
  );
}
