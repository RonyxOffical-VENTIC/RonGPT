// Small, dependency-free validation helpers. Each schema field is a function
// returning [value, error]. `validate` collects errors and throws a 400.
import { badRequest } from './http.js';

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export function validate(input, schema) {
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(schema)) {
    const [value, error] = rule(input?.[key], key);
    if (error) errors[key] = error;
    else if (value !== undefined) out[key] = value;
  }
  if (Object.keys(errors).length) throw badRequest(Object.values(errors)[0], { fields: errors });
  return out;
}

export const v = {
  string: ({ required = false, min = 0, max = 255, trim = true, pattern, label } = {}) => (val, key) => {
    const name = label || key;
    if (val == null || val === '') {
      return required ? [undefined, `${name} is required.`] : [undefined];
    }
    if (typeof val !== 'string') return [undefined, `${name} must be text.`];
    const s = trim ? val.trim() : val;
    if (required && !s) return [undefined, `${name} is required.`];
    if (s.length < min) return [undefined, `${name} must be at least ${min} characters.`];
    if (s.length > max) return [undefined, `${name} must be at most ${max} characters.`];
    if (pattern && s && !pattern.test(s)) return [undefined, `${name} has an invalid format.`];
    return [s];
  },
  text: (opts = {}) => v.string({ max: 2_000_000, trim: false, ...opts }),
  email: ({ required = true } = {}) => (val, key) => {
    if (!val) return required ? [undefined, 'Email is required.'] : [undefined];
    if (typeof val !== 'string' || !EMAIL_RE.test(val.trim())) return [undefined, 'Enter a valid email address.'];
    return [val.trim().toLowerCase()];
  },
  int: ({ required = false, min = -Infinity, max = Infinity, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, `${label || key} is required.`] : [undefined];
    const n = Number(val);
    if (!Number.isInteger(n)) return [undefined, `${label || key} must be a whole number.`];
    if (n < min || n > max) return [undefined, `${label || key} must be between ${min} and ${max}.`];
    return [n];
  },
  bool: () => (val) => (val === undefined ? [undefined] : [Boolean(val)]),
  oneOf: (values, { required = false, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, `${label || key} is required.`] : [undefined];
    return values.includes(val) ? [val] : [undefined, `${label || key} must be one of: ${values.join(', ')}.`];
  },
  url: ({ required = false, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, `${label || key} is required.`] : [undefined];
    try {
      const u = new URL(String(val).trim());
      if (!['http:', 'https:'].includes(u.protocol)) return [undefined, `${label || key} must use http or https.`];
      return [String(val).trim().replace(/\/+$/, '')];
    } catch {
      return [undefined, `${label || key} must be a valid URL.`];
    }
  },
  nullableId: () => (val) => {
    if (val === null || val === '') return [null];
    if (val === undefined) return [undefined];
    if (typeof val !== 'string' || val.length > 64) return [undefined, 'Invalid identifier.'];
    return [val];
  },
  array: ({ of = (x) => [x], max = 1000 } = {}) => (val, key) => {
    if (val === undefined) return [undefined];
    if (!Array.isArray(val)) return [undefined, `${key} must be a list.`];
    if (val.length > max) return [undefined, `${key} has too many items.`];
    const out = [];
    for (const item of val) {
      const [x, err] = of(item, key);
      if (err) return [undefined, err];
      out.push(x);
    }
    return [out];
  },
  any: () => (val) => [val],
};

export function passwordIssues(password, minLength = 10) {
  const issues = [];
  if (typeof password !== 'string' || password.length < minLength) issues.push(`at least ${minLength} characters`);
  if (password && password.length > 256) issues.push('at most 256 characters');
  if (!/[a-z]/.test(password || '')) issues.push('a lowercase letter');
  if (!/[A-Z]/.test(password || '')) issues.push('an uppercase letter');
  if (!/[0-9]/.test(password || '')) issues.push('a number');
  return issues;
}

export function assertPassword(password, minLength = 10) {
  const issues = passwordIssues(password, minLength);
  if (issues.length) throw badRequest(`Password must contain ${issues.join(', ')}.`, { fields: { password: 'weak' } });
}
