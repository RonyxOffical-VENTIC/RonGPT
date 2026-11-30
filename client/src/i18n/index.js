// Interface translations. English source strings are the keys; German is in
// de.js. The app re-renders from the root when the language changes.
import { useSyncExternalStore } from 'react';
import { DE } from './de.js';

export const LANGUAGES = [
  { code: 'de', label: 'Deutsch' },
  { code: 'en', label: 'English' },
];
const CODES = LANGUAGES.map((l) => l.code);
export const DEFAULT_LANGUAGE = 'de';

function initial() {
  try {
    const saved = localStorage.getItem('rongpt.lang');
    if (CODES.includes(saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_LANGUAGE;
}

let lang = initial();
const listeners = new Set();
document.documentElement.lang = lang;

export function getLanguage() {
  return lang;
}

export function setLanguage(code, { persist = true } = {}) {
  const next = CODES.includes(code) ? code : DEFAULT_LANGUAGE;
  if (persist) {
    try {
      localStorage.setItem('rongpt.lang', next);
    } catch {
      /* storage unavailable */
    }
  }
  if (next === lang) return;
  lang = next;
  document.documentElement.lang = next;
  listeners.forEach((fn) => fn());
}

export function useLanguage() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, () => lang);
}

export function t(key, vars) {
  let s = lang === 'de' ? (DE[key] ?? key) : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
  return s;
}

// Marks a string for translation without translating it (for module-level
// constants that are translated with t() when rendered).
export const tk = (s) => s;
