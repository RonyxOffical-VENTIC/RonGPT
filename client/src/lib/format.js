import { t } from '../i18n/index.js';

let locale;
// Set from the user's language preference (or the workspace default).
export function setLocale(lang) {
  locale = lang || undefined;
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i && v < 10 ? 1 : 0)} ${u[i]}`;
}

export function relativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const s = Math.round(diff / 1000);
  if (s < 45) return t('just now');
  const m = Math.round(s / 60);
  if (m < 60) return t('{n} min ago', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('{n} h ago', { n: h });
  const d = Math.round(h / 24);
  if (d < 7) return t('{n} d ago', { n: d });
  return new Date(ts).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined });
}

export function dateTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

export function groupByDate(items, key = 'updated_at') {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const today = startOfDay.getTime();
  const groups = [
    [t('Today'), (ts) => ts >= today],
    [t('Yesterday'), (ts) => ts >= today - 864e5],
    [t('Previous 7 days'), (ts) => ts >= today - 7 * 864e5],
    [t('Previous 30 days'), (ts) => ts >= today - 30 * 864e5],
    [t('Older'), () => true],
  ];
  const out = new Map();
  for (const item of items) {
    const label = groups.find(([, test]) => test(item[key]))[0];
    if (!out.has(label)) out.set(label, []);
    out.get(label).push(item);
  }
  return [...out.entries()];
}

export function pluralize(n, word, plural = `${word}s`) {
  return `${n.toLocaleString(locale)} ${n === 1 ? word : plural}`;
}

export function duration(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}
