// Small, dependency-free validation helpers. Each schema field is a function
// returning [value, error]. `validate` collects errors and throws a 400.
import { badRequest } from './http.js';
import { tr } from './i18n.js';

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
    const name = tr(label || key);
    if (val == null || val === '') {
      return required ? [undefined, tr('{name} is required.', { name })] : [undefined];
    }
    if (typeof val !== 'string') return [undefined, tr('{name} must be text.', { name })];
    const s = trim ? val.trim() : val;
    if (required && !s) return [undefined, tr('{name} is required.', { name })];
    if (s.length < min) return [undefined, tr('{name} must be at least {min} characters.', { name, min })];
    if (s.length > max) return [undefined, tr('{name} must be at most {max} characters.', { name, max })];
    if (pattern && s && !pattern.test(s)) return [undefined, tr('{name} has an invalid format.', { name })];
    return [s];
  },
  text: (opts = {}) => v.string({ max: 2_000_000, trim: false, ...opts }),
  email: ({ required = true } = {}) => (val, key) => {
    if (!val) return required ? [undefined, tr('Email is required.')] : [undefined];
    if (typeof val !== 'string' || !EMAIL_RE.test(val.trim())) return [undefined, tr('Enter a valid email address.')];
    return [val.trim().toLowerCase()];
  },
  int: ({ required = false, min = -Infinity, max = Infinity, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, tr('{name} is required.', { name: tr(label || key) })] : [undefined];
    const n = Number(val);
    if (!Number.isInteger(n)) return [undefined, tr('{name} must be a whole number.', { name: tr(label || key) })];
    if (n < min || n > max) return [undefined, tr('{name} must be between {min} and {max}.', { name: tr(label || key), min, max })];
    return [n];
  },
  bool: () => (val) => (val === undefined ? [undefined] : [Boolean(val)]),
  oneOf: (values, { required = false, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, tr('{name} is required.', { name: tr(label || key) })] : [undefined];
    return values.includes(val) ? [val] : [undefined, tr('{name} must be one of: {values}.', { name: tr(label || key), values: values.join(', ') })];
  },
  url: ({ required = false, label } = {}) => (val, key) => {
    if (val == null || val === '') return required ? [undefined, tr('{name} is required.', { name: tr(label || key) })] : [undefined];
    try {
      const u = new URL(String(val).trim());
      if (!['http:', 'https:'].includes(u.protocol)) return [undefined, tr('{name} must use http or https.', { name: tr(label || key) })];
      return [String(val).trim().replace(/\/+$/, '')];
    } catch {
      return [undefined, tr('{name} must be a valid URL.', { name: tr(label || key) })];
    }
  },
  nullableId: () => (val) => {
    if (val === null || val === '') return [null];
    if (val === undefined) return [undefined];
    if (typeof val !== 'string' || val.length > 64) return [undefined, tr('Invalid identifier.')];
    return [val];
  },
  array: ({ of = (x) => [x], max = 1000 } = {}) => (val, key) => {
    if (val === undefined) return [undefined];
    if (!Array.isArray(val)) return [undefined, tr('{name} must be a list.', { name: key })];
    if (val.length > max) return [undefined, tr('{name} has too many items.', { name: key })];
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
  if (typeof password !== 'string' || password.length < minLength) issues.push(tr('at least {min} characters', { min: minLength }));
  if (password && password.length > 256) issues.push(tr('at most 256 characters'));
  if (!/[a-z]/.test(password || '')) issues.push(tr('a lowercase letter'));
  if (!/[A-Z]/.test(password || '')) issues.push(tr('an uppercase letter'));
  if (!/[0-9]/.test(password || '')) issues.push(tr('a number'));
  return issues;
}

export function assertPassword(password, minLength = 10) {
  const issues = passwordIssues(password, minLength);
  if (issues.length) throw badRequest(tr('Password must contain {issues}.', { issues: issues.join(', ') }), { fields: { password: 'weak' } });
}
