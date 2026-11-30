// Application state: bootstrap data, session, preferences, theme and shared lists.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, setUnauthorizedHandler } from './api.js';
import { setLocale } from './format.js';
import { setLanguage } from '../i18n/index.js';
import { setToastsQuiet } from '../components/ui.jsx';

const AppContext = createContext(null);

function applyTheme(theme, prefs = {}) {
  const root = document.documentElement;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const resolved = theme === 'system' || !theme ? (mq.matches ? 'dark' : 'light') : theme;
  root.dataset.theme = resolved;
  root.dataset.fontSize = prefs.font_size || 'medium';
  root.dataset.density = prefs.density || 'comfortable';
  root.dataset.chatFont = prefs.chat_font || 'sans';
  root.classList.toggle('reduce-motion', Boolean(prefs.reduce_motion));
  return resolved;
}

export function AppProvider({ children }) {
  const [boot, setBoot] = useState(null);
  const [bootError, setBootError] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);
  const [models, setModels] = useState([]);

  const load = useCallback(async () => {
    try {
      setBootError(null);
      const data = await api.get('/api/bootstrap');
      setBoot(data);
      return data;
    } catch (err) {
      setBootError(err);
      return null;
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setUnauthorizedHandler(() => setBoot((b) => (b ? { ...b, user: null } : b)));
  }, []);

  const user = boot?.user || null;
  const settings = boot?.settings || {};
  const themePref = settings.theme || boot?.app?.defaultTheme || 'system';

  useEffect(() => {
    // Interface language: personal choice, else the workspace default (only once signed in,
    // so the installer and sign-in pages keep the language chosen in this browser).
    const lang = settings.language || (boot?.user ? boot?.app?.defaultLanguage : null);
    if (lang) setLanguage(lang);
    setLocale(lang === 'en' ? 'en-GB' : 'de-DE');
    setToastsQuiet(settings.notifications_toasts === false);
  }, [settings.language, settings.notifications_toasts, boot?.app?.defaultLanguage, boot?.user]);

  useEffect(() => {
    applyTheme(themePref, settings);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme(themePref, settings);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themePref, settings]);

  const refreshConversations = useCallback(async () => {
    if (!user?.permissions?.includes('chat.use')) {
      setConversationsLoaded(true);
      return;
    }
    try {
      setConversations(await api.get('/api/conversations'));
    } finally {
      setConversationsLoaded(true);
    }
  }, [user?.id, user?.permissions]);

  const refreshModels = useCallback(async () => {
    if (!user) return [];
    const list = await api.get('/api/models');
    setModels(list);
    setBoot((b) => (b ? { ...b, ai: { configured: list.length > 0 } } : b));
    return list;
  }, [user?.id]);

  useEffect(() => {
    if (user) {
      refreshConversations();
      refreshModels().catch(() => {});
    }
  }, [user?.id, refreshConversations, refreshModels]);

  const updateSettings = useCallback(async (patch) => {
    setBoot((b) => ({ ...b, settings: { ...b.settings, ...patch } }));
    const next = await api.patch('/api/account/settings', patch);
    setBoot((b) => ({ ...b, settings: next }));
    return next;
  }, []);

  const upsertConversation = useCallback((conv) => {
    setConversations((list) => {
      const rest = list.filter((c) => c.id !== conv.id);
      if (conv.archived) return rest;
      return [conv, ...rest].sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));
    });
  }, []);

  const removeConversation = useCallback((id) => setConversations((list) => list.filter((c) => c.id !== id)), []);

  const can = useCallback((perm) => Boolean(user?.permissions?.includes(perm)), [user]);

  const value = useMemo(() => ({
    boot, bootError, reload: load, user, settings, updateSettings, can,
    conversations, conversationsLoaded, refreshConversations, upsertConversation, removeConversation,
    models, refreshModels, aiConfigured: Boolean(boot?.ai?.configured),
    product: boot?.product, appInfo: boot?.app,
  }), [boot, bootError, load, user, settings, updateSettings, can, conversations, conversationsLoaded,
    refreshConversations, upsertConversation, removeConversation, models, refreshModels]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  return useContext(AppContext);
}

// Recent search terms are a per-browser convenience.
export function recentSearches() {
  try {
    return JSON.parse(localStorage.getItem('rongpt.recentSearches') || '[]');
  } catch {
    return [];
  }
}
export function pushRecentSearch(q) {
  try {
    const list = [q, ...recentSearches().filter((x) => x !== q)].slice(0, 8);
    localStorage.setItem('rongpt.recentSearches', JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}
export function clearRecentSearches() {
  try {
    localStorage.removeItem('rongpt.recentSearches');
  } catch {
    /* ignore */
  }
}
