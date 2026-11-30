export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new HttpError(400, msg, details);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const forbidden = (msg = 'You do not have permission to do this.') => new HttpError(403, msg);
export const unauthorized = (msg = 'Please sign in to continue.') => new HttpError(401, msg);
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
