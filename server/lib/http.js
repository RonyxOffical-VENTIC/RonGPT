import { tr } from './i18n.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new HttpError(400, msg, details);
export const notFound = (msg) => new HttpError(404, msg || tr('Not found'));
export const forbidden = (msg) => new HttpError(403, msg || tr('You do not have permission to do this.'));
export const unauthorized = (msg) => new HttpError(401, msg || tr('Please sign in to continue.'));
export const conflict = (msg) => new HttpError(409, msg);

// Express 5 forwards rejected promises to the error handler, but this keeps
// handlers explicit and lets us use it in routers uniformly.
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || null;
}

export function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export const now = () => Date.now();
