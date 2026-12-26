// ==UserScript==
// @name         GemBridge Task Effort Booster
// @namespace    https://github.com/limuyo/GemBridge
// @version      0.1.0
// @description  Upgrade Gemini Web Task mode thinking effort via WebChannel and batchexecute headers
// @match        https://gemini.google.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'gembridge_task_effort_booster_v1';

  const THINKING_LEVELS = Object.freeze({
    off: 0,
    low: 1,
    high: 2,
    medium: 4,
  });

  const LEVEL_LABELS = Object.freeze({
    off: 'Off',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
  });

  const FEATURE_TASK = 40;
  const FIELD_16_TAG = [0x80, 0x01];
  const JSPB_HEADER_BIN = 'x-goog-ext-525001261-bin';
  const JSPB_HEADER_JSON = 'x-goog-ext-525001261-jspb';
  const PROCESS_SESSION_MARKER = 'processSession';
  const BATCHEXECUTE_MARKER = 'batchexecute';
  const REQ_DATA_KEY_RE = /^req\d+___data__$/;

  // ---- Pure wire-patching helpers (inlined from core.mjs) ----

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
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function encodeVarint(value) {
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

  function decodeVarint(bytes, offset = 0) {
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

  function patchModelHeaderProto(bytes, targetLevel, opts = {}) {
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

  function patchHttpHeadersParam(httpHeadersStr, targetLevel, opts = {}) {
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

  function patchProcessSessionUrl(urlStr, targetLevel, opts = {}) {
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

  function patchProcessSessionBody(bodyStr, targetLevel, opts = {}) {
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

  function patchJspbHeader(headerStr, targetLevel, opts = {}) {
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

  // ---- Config & state ----

  function loadConfig() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const level = Object.prototype.hasOwnProperty.call(THINKING_LEVELS, parsed.level)
          ? parsed.level
          : 'high';
        const scope = parsed.scope === 'all' ? 'all' : 'task';
        return { level, scope };
      }
    } catch {
      // Ignore storage errors
    }
    return { level: 'high', scope: 'task' };
  }

  function saveConfig(cfg) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ level: cfg.level, scope: cfg.scope }));
    } catch {
      // Ignore storage errors
    }
  }

  const state = Object.assign(loadConfig(), {
    patchedCount: 0,
    expanded: false,
  });

  function isTargetUrl(urlStr) {
    return typeof urlStr === 'string' &&
      (urlStr.includes(PROCESS_SESSION_MARKER) || urlStr.includes(BATCHEXECUTE_MARKER));
  }

  function getHeaderOpts() {
    return state.scope === 'task' ? { onlyIfCurrentIn: [THINKING_LEVELS.low] } : {};
  }

  function patchHeaderValue(name, value, targetLevel) {
    const lower = String(name || '').toLowerCase();
    if (lower === JSPB_HEADER_JSON) {
      return patchJspbHeader(value, targetLevel, getHeaderOpts());
    }
    if (lower === JSPB_HEADER_BIN) {
      try {
        const decoded = base64ToBytes(value);
        const patched = patchModelHeaderProto(decoded, targetLevel, getHeaderOpts());
        if (patched.changed) {
          return { value: bytesToBase64(patched.bytes), changed: true, previousLevel: patched.previousLevel };
        }
        return { value, changed: false, previousLevel: patched.previousLevel };
      } catch {
        return { value, changed: false, previousLevel: null };
      }
    }
    return { value, changed: false, previousLevel: null };
  }

  let updateUI = function () {};

  function recordPatch() {
    state.patchedCount += 1;
    updateUI();
  }

  // ---- Hook window.fetch ----

  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function (input, init) {
      try {
        if (state.level === 'off') {
          return origFetch(input, init);
        }

        const targetLevel = THINKING_LEVELS[state.level];
        let urlStr = typeof input === 'string'
          ? input
          : (typeof URL !== 'undefined' && input instanceof URL
            ? input.href
            : (input && typeof input.url === 'string' ? input.url : ''));

        if (!isTargetUrl(urlStr)) {
          return origFetch(input, init);
        }

        let nextInput = input;
        let nextInit = init;
        let patchedAny = false;

        // 1. Patch processSession $httpHeaders URL param
        if (urlStr.includes(PROCESS_SESSION_MARKER)) {
          const urlRes = patchProcessSessionUrl(urlStr, targetLevel, getHeaderOpts());
          if (urlRes.changed) {
            urlStr = urlRes.url;
            if (typeof input === 'string') {
              nextInput = urlRes.url;
            } else if (typeof URL !== 'undefined' && input instanceof URL) {
              nextInput = new URL(urlRes.url);
            } else if (typeof Request !== 'undefined' && input instanceof Request) {
              nextInput = new Request(urlRes.url, input);
            }
            patchedAny = true;
          }
        }

        // 2. Patch request headers
        if (nextInit && nextInit.headers) {
          const headers = new Headers(nextInit.headers);
          let headersChanged = false;
          for (const key of [JSPB_HEADER_JSON, JSPB_HEADER_BIN]) {
            if (headers.has(key)) {
              const res = patchHeaderValue(key, headers.get(key), targetLevel);
              if (res.changed) {
                headers.set(key, res.value);
                headersChanged = true;
              }
            }
          }
          if (headersChanged) {
            nextInit = Object.assign({}, nextInit, { headers });
            patchedAny = true;
          }
        } else if (typeof Request !== 'undefined' && nextInput instanceof Request && nextInput.headers) {
          let headersChanged = false;
          const headers = new Headers(nextInput.headers);
          for (const key of [JSPB_HEADER_JSON, JSPB_HEADER_BIN]) {
            if (headers.has(key)) {
              const res = patchHeaderValue(key, headers.get(key), targetLevel);
              if (res.changed) {
                headers.set(key, res.value);
                headersChanged = true;
              }
            }
          }
          if (headersChanged) {
            nextInput = new Request(nextInput, { headers });
            patchedAny = true;
          }
        }

        // 3. Patch processSession form-urlencoded body
        if (urlStr.includes(PROCESS_SESSION_MARKER) && nextInit && nextInit.body != null) {
          if (typeof nextInit.body === 'string') {
            const bodyRes = patchProcessSessionBody(nextInit.body, targetLevel, { scope: state.scope });
            if (bodyRes.changed) {
              nextInit = Object.assign({}, nextInit, { body: bodyRes.body });
              patchedAny = true;
            }
          } else if (typeof URLSearchParams !== 'undefined' && nextInit.body instanceof URLSearchParams) {
            const bodyRes = patchProcessSessionBody(nextInit.body.toString(), targetLevel, { scope: state.scope });
            if (bodyRes.changed) {
              nextInit = Object.assign({}, nextInit, { body: new URLSearchParams(bodyRes.body) });
              patchedAny = true;
            }
          }
        }

        if (patchedAny) {
          recordPatch();
        }
        return origFetch(nextInput, nextInit);
      } catch {
        // Fail open: never break Gemini Web
        return origFetch(input, init);
      }
    };
  }

  // ---- Hook XMLHttpRequest.prototype ----

  const XHRProto = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest.prototype : null;
  if (XHRProto) {
    const origOpen = XHRProto.open;
    const origSetRequestHeader = XHRProto.setRequestHeader;
    const origSend = XHRProto.send;
    const metaMap = new WeakMap();

    XHRProto.open = function (method, url, ...rest) {
      let finalUrl = url;
      try {
        const urlStr = typeof url === 'string' ? url : String(url || '');
        const meta = { url: urlStr, patched: false };
        if (state.level !== 'off' && urlStr.includes(PROCESS_SESSION_MARKER)) {
          const targetLevel = THINKING_LEVELS[state.level];
          const urlRes = patchProcessSessionUrl(urlStr, targetLevel, getHeaderOpts());
          if (urlRes.changed) {
            finalUrl = urlRes.url;
            meta.url = urlRes.url;
            meta.patched = true;
          }
        }
        metaMap.set(this, meta);
      } catch {
        // Fail open
      }
      return origOpen.call(this, method, finalUrl, ...rest);
    };

    XHRProto.setRequestHeader = function (name, value) {
      let finalValue = value;
      try {
        const meta = metaMap.get(this);
        if (state.level !== 'off' && meta && isTargetUrl(meta.url)) {
          const targetLevel = THINKING_LEVELS[state.level];
          const res = patchHeaderValue(name, value, targetLevel);
          if (res.changed) {
            finalValue = res.value;
            meta.patched = true;
          }
        }
      } catch {
        // Fail open
      }
      return origSetRequestHeader.call(this, name, finalValue);
    };

    XHRProto.send = function (body) {
      let finalBody = body;
      try {
        const meta = metaMap.get(this);
        if (state.level !== 'off' && meta && meta.url.includes(PROCESS_SESSION_MARKER) && body != null) {
          const targetLevel = THINKING_LEVELS[state.level];
          if (typeof body === 'string') {
            const bodyRes = patchProcessSessionBody(body, targetLevel, { scope: state.scope });
            if (bodyRes.changed) {
              finalBody = bodyRes.body;
              meta.patched = true;
            }
          } else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
            const bodyRes = patchProcessSessionBody(body.toString(), targetLevel, { scope: state.scope });
            if (bodyRes.changed) {
              finalBody = new URLSearchParams(bodyRes.body);
              meta.patched = true;
            }
          }
        }
        if (meta && meta.patched) {
          recordPatch();
        }
      } catch {
        // Fail open
      }
      return origSend.call(this, finalBody);
    };
  }

  // ---- Minimal floating pill UI ----

  function mountUI() {
    if (document.getElementById('gembridge-effort-root')) return;

    const root = document.createElement('div');
    root.id = 'gembridge-effort-root';

    const style = document.createElement('style');
    style.textContent = `
      #gembridge-effort-root {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.3;
        color: #1f2937;
      }
      #gembridge-effort-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 9999px;
        border: 1px solid rgba(0, 0, 0, 0.14);
        background: rgba(255, 255, 255, 0.94);
        color: #111827;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
        cursor: pointer;
        user-select: none;
        backdrop-filter: blur(8px);
      }
      #gembridge-effort-pill:hover {
        background: #ffffff;
      }
      #gembridge-effort-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #16a34a;
      }
      #gembridge-effort-dot.off {
        background: #9ca3af;
      }
      #gembridge-effort-panel {
        margin-bottom: 8px;
        padding: 10px;
        border-radius: 12px;
        border: 1px solid rgba(0, 0, 0, 0.14);
        background: rgba(255, 255, 255, 0.96);
        color: #111827;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.16);
        backdrop-filter: blur(10px);
        min-width: 210px;
      }
      #gembridge-effort-panel.hidden {
        display: none;
      }
      .gb-row {
        display: flex;
        gap: 4px;
        margin-top: 6px;
      }
      .gb-btn {
        flex: 1;
        padding: 5px 6px;
        border-radius: 6px;
        border: 1px solid rgba(0, 0, 0, 0.14);
        background: transparent;
        color: inherit;
        font-size: 11px;
        cursor: pointer;
      }
      .gb-btn.active {
        background: #1a73e8;
        border-color: #1a73e8;
        color: #ffffff;
        font-weight: 600;
      }
      .gb-meta {
        margin-top: 8px;
        font-size: 11px;
        color: #6b7280;
        display: flex;
        justify-content: space-between;
      }
      @media (prefers-color-scheme: dark) {
        #gembridge-effort-root {
          color: #f3f4f6;
        }
        #gembridge-effort-pill,
        #gembridge-effort-panel {
          background: rgba(30, 31, 32, 0.94);
          border-color: rgba(255, 255, 255, 0.16);
          color: #f3f4f6;
        }
        #gembridge-effort-pill:hover {
          background: rgba(40, 42, 44, 0.98);
        }
        .gb-btn {
          border-color: rgba(255, 255, 255, 0.18);
        }
        .gb-meta {
          color: #9ca3af;
        }
      }
    `;

    const panel = document.createElement('div');
    panel.id = 'gembridge-effort-panel';
    panel.className = 'hidden';

    const title = document.createElement('div');
    title.style.fontWeight = '600';
    title.textContent = 'GemBridge Effort Booster';
    panel.appendChild(title);

    const levelRow = document.createElement('div');
    levelRow.className = 'gb-row';
    const levelButtons = {};
    for (const key of ['off', 'low', 'medium', 'high']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gb-btn';
      btn.textContent = LEVEL_LABELS[key];
      btn.addEventListener('click', () => {
        state.level = key;
        saveConfig(state);
        updateUI();
      });
      levelButtons[key] = btn;
      levelRow.appendChild(btn);
    }
    panel.appendChild(levelRow);

    const scopeRow = document.createElement('div');
    scopeRow.className = 'gb-row';
    const scopeButtons = {};
    for (const [key, label] of [['task', 'Task Only'], ['all', 'All Modes']]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gb-btn';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        state.scope = key;
        saveConfig(state);
        updateUI();
      });
      scopeButtons[key] = btn;
      scopeRow.appendChild(btn);
    }
    panel.appendChild(scopeRow);

    const meta = document.createElement('div');
    meta.className = 'gb-meta';
    const countEl = document.createElement('span');
    const enumEl = document.createElement('span');
    meta.appendChild(countEl);
    meta.appendChild(enumEl);
    panel.appendChild(meta);

    const pill = document.createElement('div');
    pill.id = 'gembridge-effort-pill';
    pill.setAttribute('role', 'button');
    pill.tabIndex = 0;

    const dot = document.createElement('span');
    dot.id = 'gembridge-effort-dot';
    const pillText = document.createElement('span');
    pill.appendChild(dot);
    pill.appendChild(pillText);

    const togglePanel = () => {
      state.expanded = !state.expanded;
      updateUI();
    };
    pill.addEventListener('click', togglePanel);
    pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        togglePanel();
      }
    });

    root.appendChild(style);
    root.appendChild(panel);
    root.appendChild(pill);
    (document.body || document.documentElement).appendChild(root);

    updateUI = function () {
      const scopeLabel = state.scope === 'all' ? 'All' : 'Task';
      const label = LEVEL_LABELS[state.level] || state.level;
      pillText.textContent = state.level === 'off'
        ? `GemBridge Effort: Off`
        : `GemBridge Effort: ${label} (${scopeLabel})`;
      dot.className = state.level === 'off' ? 'off' : '';
      panel.className = state.expanded ? '' : 'hidden';
      for (const [k, btn] of Object.entries(levelButtons)) {
        btn.className = k === state.level ? 'gb-btn active' : 'gb-btn';
      }
      for (const [k, btn] of Object.entries(scopeButtons)) {
        btn.className = k === state.scope ? 'gb-btn active' : 'gb-btn';
      }
      countEl.textContent = `Patched: ${state.patchedCount}`;
      enumEl.textContent = `Wire: ${THINKING_LEVELS[state.level]}`;
    };

    updateUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountUI, { once: true });
  } else {
    mountUI();
  }
})();
