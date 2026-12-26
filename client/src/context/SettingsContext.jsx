import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_CURRENCY, DEFAULT_OVERLAY, DEFAULT_SETTINGS } from '../utils/constants';
import { getStoredHostKey, setStoredHostKey } from '../config/server';
import { translate } from '../i18n';

function normalizeSettings(raw) {
  if (!raw || typeof raw !== 'object') return DEFAULT_SETTINGS;
  return {
    language: raw.language === 'en' ? 'en' : 'id',
    currency:
      raw.currency && typeof raw.currency === 'object'
        ? { ...DEFAULT_CURRENCY, ...raw.currency }
        : DEFAULT_CURRENCY,
    overlay:
      raw.overlay && typeof raw.overlay === 'object'
        ? { ...DEFAULT_OVERLAY, ...raw.overlay }
        : DEFAULT_OVERLAY,
    ...(typeof raw.updatedAt === 'number' ? { updatedAt: raw.updatedAt } : {}),
  };
}

const DEFAULT_CONTEXT_VALUE = Object.freeze({
  settings: DEFAULT_SETTINGS,
  setSettings: () => {},
  language: DEFAULT_SETTINGS.language,
  currency: DEFAULT_SETTINGS.currency,
  overlay: DEFAULT_SETTINGS.overlay,
  hostKey: '',
  setHostKey: () => {},
  t: (key, params) => translate(DEFAULT_SETTINGS.language, key, params),
});

const SettingsContext = createContext(DEFAULT_CONTEXT_VALUE);

export function SettingsProvider({
  children,
  initialSettings = DEFAULT_SETTINGS,
  initialHostKey,
}) {
  const [settings, setSettingsState] = useState(() => normalizeSettings(initialSettings));
  const [hostKey, setHostKeyState] = useState(() =>
    initialHostKey !== undefined ? String(initialHostKey || '').trim() : getStoredHostKey(),
  );

  useEffect(() => {
    setSettingsState(normalizeSettings(initialSettings));
  }, [initialSettings]);

  const setSettings = useCallback((next) => {
    setSettingsState((prev) =>
      normalizeSettings(typeof next === 'function' ? next(prev) : next),
    );
  }, []);

  const setHostKey = useCallback((nextKey) => {
    const normalized = typeof nextKey === 'string' ? nextKey.trim() : '';
    setHostKeyState(normalized);
    setStoredHostKey(normalized);
  }, []);

  const language = settings.language;
  const currency = settings.currency;
  const overlay = settings.overlay;

  const t = useCallback(
    (key, params) => translate(language, key, params),
    [language],
  );

  const value = useMemo(
    () => ({
      settings,
      setSettings,
      language,
      currency,
      overlay,
      hostKey,
      setHostKey,
      t,
    }),
    [settings, setSettings, language, currency, overlay, hostKey, setHostKey, t],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  return useContext(SettingsContext);
}

export default SettingsContext;
