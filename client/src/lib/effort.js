// Reasoning effort preference ("Denktiefe"), remembered per model in this browser.
import { useCallback, useEffect, useState } from 'react';

const KEY = 'rongpt.effort';
const EVENT = 'rongpt:effort';

export const EFFORT_LABELS = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};

function readAll() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export function effortOptions(model) {
  return Array.isArray(model?.config?.reasoning_efforts) ? model.config.reasoning_efforts : [];
}

// The effort to send for a model: the saved choice if still valid, else the model default.
export function getEffort(model) {
  const options = effortOptions(model);
  if (!options.length) return null;
  const saved = readAll()[model.id];
  if (options.includes(saved)) return saved;
  return options.includes(model.config.default_effort) ? model.config.default_effort : options[0];
}

export function setEffort(model, effort) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [model.id]: effort }));
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function useEffort(model) {
  const [, bump] = useState(0);
  useEffect(() => {
    const h = () => bump((n) => n + 1);
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, []);
  const set = useCallback((e) => model && setEffort(model, e), [model]);
  return [model ? getEffort(model) : null, set, effortOptions(model)];
}
