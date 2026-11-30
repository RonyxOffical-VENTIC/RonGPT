// File storage, categorization and text extraction.
import fs from 'node:fs';
import path from 'node:path';
import { storageDir } from '../config.js';
import { tr } from '../lib/i18n.js';

export const CATEGORIES = {
  pdf: 'document', docx: 'document', doc: 'document', odt: 'document', rtf: 'document',
  txt: 'text', md: 'text', markdown: 'text', log: 'text',
  csv: 'spreadsheet', tsv: 'spreadsheet', xlsx: 'spreadsheet', xls: 'spreadsheet', ods: 'spreadsheet',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', avif: 'image',
  json: 'code', js: 'code', jsx: 'code', ts: 'code', tsx: 'code', py: 'code', java: 'code', c: 'code', cpp: 'code',
  h: 'code', cs: 'code', go: 'code', rs: 'code', rb: 'code', php: 'code', html: 'code', css: 'code', xml: 'code',
  yml: 'code', yaml: 'code', sql: 'code', sh: 'code', ps1: 'code', toml: 'code', ini: 'code', lua: 'code', kt: 'code', swift: 'code',
  pptx: 'presentation', ppt: 'presentation', odp: 'presentation',
  zip: 'archive', gz: 'archive', tar: 'archive', '7z': 'archive', rar: 'archive',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio', flac: 'audio',
  mp4: 'video', webm: 'video', mov: 'video', mkv: 'video',
};

// Executables and scripts that could be dangerous if served are refused.
const BLOCKED = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'dll', 'so', 'dylib', 'app', 'jar', 'vbs', 'hta', 'lnk', 'apk']);

// Extensions whose text we can extract with built-in parsers.
const TEXT_PARSABLE = new Set(['txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'cpp', 'h',
  'cs', 'go', 'rs', 'rb', 'php', 'html', 'css', 'xml', 'yml', 'yaml', 'sql', 'sh', 'ps1', 'toml', 'ini', 'lua', 'kt', 'swift']);

// Images served inline (SVG excluded: it can carry script).
export const INLINE_IMAGE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
};

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

export function categoryOf(ext) {
  return CATEGORIES[ext] || 'other';
}

export function isBlocked(ext) {
  return BLOCKED.has(ext);
}

export function sanitizeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim();
  return (base || 'file').slice(0, 200);
}

export function uploadsDir() {
  const dir = path.join(storageDir(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function storedPath(storedName) {
  // stored names are generated server-side (uuid + ext); still guard against traversal.
  const safe = path.basename(storedName);
  return path.join(uploadsDir(), safe);
}

const MAX_TEXT = 400_000;

// Returns { status, message, text }. Never reports success for a format we
// cannot actually read.
export function extractText(filePath, ext) {
  if (TEXT_PARSABLE.has(ext)) {
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) return { status: 'failed', message: tr('File appears to be binary, not text.'), text: null };
    const text = buf.toString('utf8');
    return {
      status: 'parsed',
      message: text.length > MAX_TEXT ? tr('Text truncated to {max} characters.', { max: MAX_TEXT.toLocaleString() }) : null,
      text: text.slice(0, MAX_TEXT),
    };
  }
  if (INLINE_IMAGE_TYPES[ext]) {
    return { status: 'not_applicable', message: tr('Images are passed directly to models with vision capability.'), text: null };
  }
  const parserHint = {
    pdf: tr('PDF text extraction requires a PDF parser module, which is not installed.'),
    docx: tr('DOCX text extraction requires a Word parser module, which is not installed.'),
    xlsx: tr('XLSX extraction requires a spreadsheet parser module, which is not installed. Export as CSV to analyze.'),
  }[ext];
  return { status: 'unsupported', message: parserHint || tr('No text parser is available for this file type.'), text: null };
}

export function directorySize(dir) {
  let total = 0;
  let count = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          total += fs.statSync(p).size;
          count++;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(dir);
  return { bytes: total, files: count };
}
