import { HttpError } from './http.js';

export const MAX_SOURCE_BYTES = 512 * 1024;
export const MAX_NAME_LENGTH = 100;
export const MAX_TAGLINE_LENGTH = 140;
export const ALLOWED_EXTENSIONS = ['.lua', '.txt'];

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const bad = (message) => new HttpError(400, 'invalid_input', message);

export function isValidId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

export function validateSlug(value) {
  if (!isValidId(value)) throw bad('Slug must be 3-64 characters: letters, digits, "-" or "_".');
  return value;
}

export function validateName(value) {
  if (typeof value !== 'string') throw bad('Name is required.');
  const name = value.normalize('NFC').trim();
  if (!name || name.length > MAX_NAME_LENGTH) throw bad(`Name must be 1-${MAX_NAME_LENGTH} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw bad('Name contains control characters.');
  return name;
}

export function validateFilename(value) {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string' || value.length > 255) throw bad('Invalid file name.');
  if (/[\\/\u0000]/.test(value) || value.includes('..')) throw bad('Invalid file name.');
  const dot = value.lastIndexOf('.');
  const ext = dot < 0 ? '' : value.slice(dot).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) throw bad('Only .lua and .txt files are accepted.');
}

export function validateSource(value) {
  if (typeof value !== 'string') throw bad('Source must be text.');
  const source = value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
  if (source.includes('\u0000')) throw bad('Source contains binary data.');
  if (!source.trim()) throw bad('Source is empty.');
  if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
    throw new HttpError(413, 'too_large', `Source must be at most ${MAX_SOURCE_BYTES / 1024} KB.`);
  }
  if (/^\s*<(!doctype|html)\b/i.test(source)) throw bad('This looks like HTML, not Lua.');
  return source;
}

export function validateEnabled(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw bad('"enabled" must be true or false.');
  return value;
}

export function validateVersion(value) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1) throw bad('"expectedVersion" must be a positive integer.');
  return value;
}

export function validateSettingsPatch(patch) {
  const out = {};
  if (patch.tagline !== undefined) {
    if (typeof patch.tagline !== 'string') throw bad('Tagline must be text.');
    const tagline = patch.tagline.normalize('NFC').trim();
    if (!tagline || tagline.length > MAX_TAGLINE_LENGTH || /[\u0000-\u001f\u007f]/.test(tagline)) {
      throw bad(`Tagline must be 1-${MAX_TAGLINE_LENGTH} characters.`);
    }
    out.tagline = tagline;
  }
  if (patch.maintenance !== undefined) {
    if (typeof patch.maintenance !== 'boolean') throw bad('"maintenance" must be true or false.');
    out.maintenance = patch.maintenance;
  }
  if (patch.prankImageUrl !== undefined) {
    if (typeof patch.prankImageUrl !== 'string' || patch.prankImageUrl.length > 2048) {
      throw bad('Prank image URL must be an HTTPS URL up to 2048 characters.');
    }
    const imageUrl = patch.prankImageUrl.trim();
    if (imageUrl) {
      let parsed;
      try { parsed = new URL(imageUrl); } catch { throw bad('Prank image URL must be a valid HTTPS URL.'); }
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
        throw bad('Prank image URL must use HTTPS and cannot contain credentials.');
      }
      out.prankImageUrl = parsed.toString();
    } else {
      out.prankImageUrl = '';
    }
  }
  if (Object.keys(out).length === 0) throw bad('Nothing to update.');
  return out;
}
