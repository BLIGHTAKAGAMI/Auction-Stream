import id from './id';
import en from './en';

export const SUPPORTED_LANGUAGES = Object.freeze(['id', 'en']);
export { id, en };

const DICTIONARIES = Object.freeze({ id, en });

export function translate(lang, key, params = {}) {
  const dict = DICTIONARIES[lang] ?? id;
  const template = dict[key] ?? id[key] ?? key;
  if (typeof template !== 'string') return String(key);
  if (!params || typeof params !== 'object') return template;

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token) => {
    if (
      Object.prototype.hasOwnProperty.call(params, token) &&
      params[token] !== undefined &&
      params[token] !== null
    ) {
      return String(params[token]);
    }
    return match;
  });
}
