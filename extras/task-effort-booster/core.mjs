export const THINKING_LEVELS = Object.freeze({
  off: 0,
  low: 1,
  high: 2,
  medium: 4,
});

export const FEATURE_TASK = 40;

const FIELD_16_TAG = [0x80, 0x01];
const JSPB_HEADER_BIN = 'x-goog-ext-525001261-bin';
const PROCESS_SESSION_MARKER = 'processSession';
const REQ_DATA_KEY_RE = /^req\d+___data__$/;

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError('Expected Uint8Array, ArrayBuffer, or byte array');
}

function base64ToBytes(b64) {
  const normalized = b64.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);

  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  return new Uint8Array(Buffer.from(padded, 'base64'));
}

function bytesToBase64(bytes) {
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  return Buffer.from(bytes).toString('base64');
}

/**
 * Encode a non-negative integer as a protobuf base-128 varint.
 * @param {number} value
 * @returns {Uint8Array}
 */
export function encodeVarint(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`Expected non-negative integer for varint, got ${value}`);
  }
  const out = [];
  let n = value;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n & 0x7f);
  return Uint8Array.from(out);
}

/**
 * Decode a protobuf base-128 varint starting at `offset`.
 * Returns `null` if truncated or exceeds 10 bytes.
 * @param {Uint8Array} bytes
 * @param {number} [offset=0]
 * @returns {{ value: number, nextOffset: number } | null}
 */
export function decodeVarint(bytes, offset = 0) {
  const buf = toUint8Array(bytes);
  let value = 0;
  let multiplier = 1;
  let pos = offset;

  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) return null;
    const byte = buf[pos++];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
    multiplier *= 128;
  }

  return null;
}

/**
 * Patch protobuf field 16 (JSPB index 15, varint wire type 0) in a model header proto.
 * Fails closed to original bytes unmodified on unknown wire types or truncation.
 * @param {Uint8Array} bytes
 * @param {number} targetLevel
 * @param {{ onlyIfCurrentIn?: number[] }} [opts]
 * @returns {{ bytes: Uint8Array, changed: boolean, previousLevel: number | null }}
 */
export function patchModelHeaderProto(bytes, targetLevel, opts = {}) {
  const buf = toUint8Array(bytes);
  const { onlyIfCurrentIn } = opts || {};
  const hasFilter = Array.isArray(onlyIfCurrentIn);

  let pos = 0;
  while (pos < buf.length) {
    const tag = decodeVarint(buf, pos);
    if (!tag) {
      return { bytes: buf, changed: false, previousLevel: null };
    }

    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value & 0x07;
    pos = tag.nextOffset;

    if (wireType === 0) {
      const valueStart = pos;
      const val = decodeVarint(buf, pos);
      if (!val) {
        return { bytes: buf, changed: false, previousLevel: null };
      }
      const valueEnd = val.nextOffset;
      pos = valueEnd;

      if (fieldNumber === 16) {
        const previousLevel = val.value;
        if (hasFilter && !onlyIfCurrentIn.includes(previousLevel)) {
          return { bytes: buf, changed: false, previousLevel };
        }
        if (previousLevel === targetLevel) {
          return { bytes: buf, changed: false, previousLevel };
        }
        const replacement = encodeVarint(targetLevel);
        const out = new Uint8Array(valueStart + replacement.length + (buf.length - valueEnd));
        out.set(buf.subarray(0, valueStart), 0);
        out.set(replacement, valueStart);
        out.set(buf.subarray(valueEnd), valueStart + replacement.length);
        return { bytes: out, changed: true, previousLevel };
      }
    } else if (wireType === 1) {
      if (fieldNumber === 16 || pos + 8 > buf.length) {
        return { bytes: buf, changed: false, previousLevel: null };
      }
      pos += 8;
    } else if (wireType === 2) {
      if (fieldNumber === 16) {
        return { bytes: buf, changed: false, previousLevel: null };
      }
      const len = decodeVarint(buf, pos);
      if (!len || len.nextOffset + len.value > buf.length) {
        return { bytes: buf, changed: false, previousLevel: null };
      }
      pos = len.nextOffset + len.value;
    } else if (wireType === 5) {
      if (fieldNumber === 16 || pos + 4 > buf.length) {
        return { bytes: buf, changed: false, previousLevel: null };
      }
      pos += 4;
    } else {
      return { bytes: buf, changed: false, previousLevel: null };
    }
  }

  if (hasFilter) {
    return { bytes: buf, changed: false, previousLevel: null };
  }

  const encoded = encodeVarint(targetLevel);
  const out = new Uint8Array(buf.length + FIELD_16_TAG.length + encoded.length);
  out.set(buf, 0);
  out.set(FIELD_16_TAG, buf.length);
  out.set(encoded, buf.length + FIELD_16_TAG.length);
  return { bytes: out, changed: true, previousLevel: null };
}

/**
 * Patch the `x-goog-ext-525001261-bin:<base64>` line inside a WebChannel `$httpHeaders` string.
 * @param {string} httpHeadersStr
 * @param {number} targetLevel
 * @param {{ onlyIfCurrentIn?: number[] }} [opts]
 * @returns {{ value: string, changed: boolean, previousLevel: number | null }}
 */
export function patchHttpHeadersParam(httpHeadersStr, targetLevel, opts = {}) {
  if (typeof httpHeadersStr !== 'string' || httpHeadersStr.length === 0) {
    return { value: httpHeadersStr, changed: false, previousLevel: null };
  }

  const lineRe = new RegExp(`^([ \\t]*${JSPB_HEADER_BIN}:[ \\t]*)([^\\r\\n]*)`, 'im');
  const match = lineRe.exec(httpHeadersStr);
  if (!match) {
    return { value: httpHeadersStr, changed: false, previousLevel: null };
  }

  let decoded;
  try {
    decoded = base64ToBytes(match[2]);
  } catch {
    return { value: httpHeadersStr, changed: false, previousLevel: null };
  }

  const patched = patchModelHeaderProto(decoded, targetLevel, opts);
  if (!patched.changed) {
    return { value: httpHeadersStr, changed: false, previousLevel: patched.previousLevel };
  }

  const nextB64 = bytesToBase64(patched.bytes);
  const start = match.index + match[1].length;
  const end = start + match[2].length;
  const value = httpHeadersStr.slice(0, start) + nextB64 + httpHeadersStr.slice(end);
  return { value, changed: true, previousLevel: patched.previousLevel };
}

/**
 * Patch the `$httpHeaders` query parameter on a `processSession` WebChannel URL.
 * @param {string} urlStr
 * @param {number} targetLevel
 * @param {{ onlyIfCurrentIn?: number[] }} [opts]
 * @returns {{ url: string, changed: boolean, previousLevel: number | null }}
 */
export function patchProcessSessionUrl(urlStr, targetLevel, opts = {}) {
  if (typeof urlStr !== 'string' || !urlStr.includes(PROCESS_SESSION_MARKER)) {
    return { url: urlStr, changed: false, previousLevel: null };
  }

  const isAbsolute = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(urlStr);
  let url;
  try {
    url = isAbsolute ? new URL(urlStr) : new URL(urlStr, 'https://geminiweb-pa.clients6.google.com');
  } catch {
    return { url: urlStr, changed: false, previousLevel: null };
  }

  const rawHeaders = url.searchParams.get('$httpHeaders');
  if (!rawHeaders) {
    return { url: urlStr, changed: false, previousLevel: null };
  }

  const patched = patchHttpHeadersParam(rawHeaders, targetLevel, opts);
  if (!patched.changed) {
    return { url: urlStr, changed: false, previousLevel: patched.previousLevel };
  }

  url.searchParams.set('$httpHeaders', patched.value);
  const nextUrl = isAbsolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
  return { url: nextUrl, changed: true, previousLevel: patched.previousLevel };
}

/**
 * Patch `reqN___data__` JSON payloads in an `application/x-www-form-urlencoded` processSession body.
 * @param {string} bodyStr
 * @param {number} targetLevel
 * @param {{ scope?: 'task' | 'all' }} [opts]
 * @returns {{ body: string, changed: boolean, isTask: boolean, previousLevel: number | null }}
 */
export function patchProcessSessionBody(bodyStr, targetLevel, opts = {}) {
  if (typeof bodyStr !== 'string' || bodyStr.length === 0) {
    return { body: bodyStr, changed: false, isTask: false, previousLevel: null };
  }

  const scope = opts && opts.scope ? opts.scope : 'task';
  let params;
  try {
    params = new URLSearchParams(bodyStr);
  } catch {
    return { body: bodyStr, changed: false, isTask: false, previousLevel: null };
  }

  let changed = false;
  let isTask = false;
  let previousLevel = null;

  for (const [key, value] of Array.from(params.entries())) {
    if (!REQ_DATA_KEY_RE.test(key)) continue;

    let msg;
    try {
      msg = JSON.parse(value);
    } catch {
      continue;
    }

    const inner = msg?.[0]?.[7]?.[4]?.[0];
    if (!Array.isArray(inner)) continue;

    const entryIsTask = inner[49] === FEATURE_TASK;
    if (entryIsTask) isTask = true;

    if (scope === 'all' || entryIsTask) {
      if (previousLevel === null && inner[80] !== undefined) {
        previousLevel = inner[80];
      }
      if (inner[80] !== targetLevel) {
        inner[80] = targetLevel;
        params.set(key, JSON.stringify(msg));
        changed = true;
      }
    }
  }

  return {
    body: changed ? params.toString() : bodyStr,
    changed,
    isTask,
    previousLevel,
  };
}

/**
 * Patch index 15 inside a `x-goog-ext-525001261-jspb` JSON array header.
 * @param {string} headerStr
 * @param {number} targetLevel
 * @param {{ onlyIfCurrentIn?: number[] }} [opts]
 * @returns {{ value: string, changed: boolean, previousLevel: number | null }}
 */
export function patchJspbHeader(headerStr, targetLevel, opts = {}) {
  if (typeof headerStr !== 'string' || headerStr.length === 0) {
    return { value: headerStr, changed: false, previousLevel: null };
  }

  let arr;
  try {
    arr = JSON.parse(headerStr);
  } catch {
    return { value: headerStr, changed: false, previousLevel: null };
  }

  if (!Array.isArray(arr) || arr.length <= 15) {
    return { value: headerStr, changed: false, previousLevel: null };
  }

  const previousLevel = arr[15];
  const { onlyIfCurrentIn } = opts || {};
  if (Array.isArray(onlyIfCurrentIn) && !onlyIfCurrentIn.includes(previousLevel)) {
    return { value: headerStr, changed: false, previousLevel };
  }

  if (previousLevel === targetLevel) {
    return { value: headerStr, changed: false, previousLevel };
  }

  arr[15] = targetLevel;
  return { value: JSON.stringify(arr), changed: true, previousLevel };
}
