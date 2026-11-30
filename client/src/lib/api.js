// HTTP client: JSON helpers, CSRF header, typed errors and NDJSON streaming.

import { getLanguage, t } from '../i18n/index.js';

export class ApiError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function csrfToken() {
  const m = document.cookie.match(/(?:^|;\s*)rongpt_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

let setupKey = '';
export function setSetupKey(key) {
  setupKey = key;
}

let onUnauthorized = null;
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

async function ensureCsrf() {
  if (!csrfToken()) await fetch('/api/bootstrap', { credentials: 'same-origin' });
}

async function request(method, url, body, { signal, raw = false, headers = {} } = {}) {
  if (method !== 'GET') await ensureCsrf();
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    signal,
    headers: {
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'X-CSRF-Token': csrfToken() } : {}),
      ...(setupKey ? { 'X-Setup-Key': setupKey } : {}),
      'X-RonGPT-Lang': getLanguage(),
      ...headers,
    },
    body: body == null ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    let payload = {};
    try {
      payload = await res.json();
    } catch {
      payload = { error: t('Request failed ({status})', { status: res.status }) };
    }
    if (res.status === 401 && onUnauthorized && !url.startsWith('/api/auth/') && !url.startsWith('/api/install')) onUnauthorized();
    throw new ApiError(res.status, payload.error || t('Request failed ({status})', { status: res.status }), payload.code, payload.details);
  }
  if (raw) return res;
  const type = res.headers.get('content-type') || '';
  return type.includes('application/json') ? res.json() : res.text();
}

export const api = {
  get: (url, opts) => request('GET', url, null, opts),
  post: (url, body, opts) => request('POST', url, body ?? {}, opts),
  patch: (url, body, opts) => request('PATCH', url, body ?? {}, opts),
  put: (url, body, opts) => request('PUT', url, body ?? {}, opts),
  del: (url, body, opts) => request('DELETE', url, body, opts),
  raw: (method, url, body, opts) => request(method, url, body, { ...opts, raw: true }),
};

// POSTs and yields each NDJSON event as it arrives.
export async function* streamNdjson(url, body, { signal } = {}) {
  const res = await request('POST', url, body, { signal, raw: true });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) yield JSON.parse(line);
      }
    }
    if (buffer.trim()) yield JSON.parse(buffer);
  } finally {
    reader.releaseLock();
  }
}

export function uploadFiles(files, { projectId, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    ensureCsrf().then(() => {
      const form = new FormData();
      for (const f of files) form.append('files', f, f.name);
      if (projectId) form.append('project_id', projectId);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/files');
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-CSRF-Token', csrfToken());
      xhr.setRequestHeader('X-RonGPT-Lang', getLanguage());
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        let payload = {};
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {
          /* ignore */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
        else reject(new ApiError(xhr.status, payload.error || t('Upload failed.'), payload.code));
      };
      xhr.onerror = () => reject(new ApiError(0, t('Network error during upload.')));
      xhr.send(form);
    });
  });
}

export function downloadBlob(content, filename, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFilename(name, fallback = 'download') {
  return (String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().slice(0, 80) || fallback);
}
