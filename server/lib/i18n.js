// Server-side translations. The request language comes from the
// X-RonGPT-Lang header (sent by the web client) or Accept-Language and is
// carried through async code with AsyncLocalStorage, so tr() works anywhere
// during a request. English strings are the keys; German lives in i18n-de.js.
import { AsyncLocalStorage } from 'node:async_hooks';
import { DE } from './i18n-de.js';

export const LANGUAGES = ['de', 'en'];
export const DEFAULT_LANGUAGE = 'de';

const store = new AsyncLocalStorage();

export function pickLanguage(req) {
  const header = String(req.headers['x-rongpt-lang'] || '').toLowerCase();
  if (LANGUAGES.includes(header)) return header;
  const accept = String(req.headers['accept-language'] || '').toLowerCase();
  for (const part of accept.split(',')) {
    const code = part.trim().slice(0, 2);
    if (LANGUAGES.includes(code)) return code;
  }
  return DEFAULT_LANGUAGE;
}

export function languageMiddleware(req, res, next) {
  const lang = pickLanguage(req);
  req.lang = lang;
  store.run({ lang }, next);
}

export function withLanguage(lang, fn) {
  return store.run({ lang }, fn);
}

export function currentLanguage() {
  return store.getStore()?.lang || DEFAULT_LANGUAGE;
}

export function tr(key, vars) {
  let s = currentLanguage() === 'de' ? (DE[key] ?? key) : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return s;
}
