import test from 'node:test';
import assert from 'node:assert/strict';

import {
  THINKING_LEVELS,
  FEATURE_TASK,
  encodeVarint,
  decodeVarint,
  patchModelHeaderProto,
  patchHttpHeadersParam,
  patchProcessSessionUrl,
  patchProcessSessionBody,
  patchJspbHeader,
} from './core.mjs';

const textEncoder = new TextEncoder();

function concatBytes(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function fieldVarint(fieldNum, value) {
  return concatBytes([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function fieldBytes(fieldNum, bytes) {
  return concatBytes([
    encodeVarint((fieldNum << 3) | 2),
    encodeVarint(bytes.length),
    bytes,
  ]);
}

function fieldString(fieldNum, str) {
  return fieldBytes(fieldNum, textEncoder.encode(str));
}

function parseProtoFields(bytes) {
  const fields = [];
  let offset = 0;
  while (offset < bytes.length) {
    const tag = decodeVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = tag.value >>> 3;
    const wireType = tag.value & 0x7;
    if (wireType === 0) {
      const val = decodeVarint(bytes, offset);
      offset = val.nextOffset;
      fields.push({ fieldNum, wireType, value: val.value });
    } else if (wireType === 2) {
      const len = decodeVarint(bytes, offset);
      offset = len.nextOffset;
      const value = bytes.slice(offset, offset + len.value);
      offset += len.value;
      fields.push({ fieldNum, wireType, value });
    } else {
      throw new Error(`Unsupported wire type ${wireType} in test helper`);
    }
  }
  return fields;
}

function buildRealisticModelProto({ includeField16 = true, level = 1 } = {}) {
  const packedBytes = new Uint8Array([0x0a, 0x0b, 0x0c, 0x0d]);
  const parts = [
    fieldVarint(1, 1),
    fieldString(5, 'hash123'),
    fieldString(7, 'zh-CN'),
    fieldBytes(9, packedBytes),
    fieldVarint(15, 10),
  ];
  if (includeField16) {
    parts.push(fieldVarint(16, level));
  }
  parts.push(fieldString(17, 'client-id'));
  parts.push(fieldString(28, 'Asia/Tokyo'));
  return concatBytes(parts);
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function buildProcessSessionMsg({ featureCode = FEATURE_TASK, level = THINKING_LEVELS.low } = {}) {
  const inner = [];
  inner[49] = featureCode;
  inner[80] = level;
  const msg = [[null, null, null, null, null, null, null, [null, null, null, null, [inner]]]];
  return msg;
}

test('constants match expected protocol values', () => {
  assert.deepEqual(THINKING_LEVELS, {
    off: 0,
    low: 1,
    high: 2,
    medium: 4,
  });
  assert.equal(FEATURE_TASK, 40);
});

test('encodeVarint and decodeVarint round-trip across boundary values', () => {
  const cases = [0, 1, 2, 4, 40, 127, 128, 255, 300, 16383, 16384, 2097151];
  for (const value of cases) {
    const encoded = encodeVarint(value);
    assert.ok(encoded instanceof Uint8Array);
    const decoded = decodeVarint(encoded, 0);
    assert.equal(decoded.value, value);
    assert.equal(decoded.nextOffset, encoded.length);
  }

  // Non-zero offset decoding
  const combined = concatBytes([new Uint8Array([0xff, 0x01]), encodeVarint(300)]);
  const first = decodeVarint(combined, 0);
  assert.equal(first.value, 255);
  const second = decodeVarint(combined, first.nextOffset);
  assert.equal(second.value, 300);
  assert.equal(second.nextOffset, combined.length);
});

test('patchModelHeaderProto upgrades field 16 from Low to High and Medium preserving other fields', () => {
  const original = buildRealisticModelProto({ includeField16: true, level: THINKING_LEVELS.low });
  const originalFields = parseProtoFields(original).filter((f) => f.fieldNum !== 16);

  // Low (1) -> High (2)
  const highRes = patchModelHeaderProto(original, THINKING_LEVELS.high);
  assert.equal(highRes.changed, true);
  assert.equal(highRes.previousLevel, THINKING_LEVELS.low);

  const highFields = parseProtoFields(highRes.bytes);
  const highF16 = highFields.find((f) => f.fieldNum === 16);
  assert.ok(highF16);
  assert.equal(highF16.value, THINKING_LEVELS.high);
  assert.deepEqual(
    highFields.filter((f) => f.fieldNum !== 16),
    originalFields,
  );

  // Low (1) -> Medium (4)
  const medRes = patchModelHeaderProto(original, THINKING_LEVELS.medium);
  assert.equal(medRes.changed, true);
  assert.equal(medRes.previousLevel, THINKING_LEVELS.low);

  const medFields = parseProtoFields(medRes.bytes);
  const medF16 = medFields.find((f) => f.fieldNum === 16);
  assert.ok(medF16);
  assert.equal(medF16.value, THINKING_LEVELS.medium);
  assert.deepEqual(
    medFields.filter((f) => f.fieldNum !== 16),
    originalFields,
  );
});

test('patchModelHeaderProto respects onlyIfCurrentIn filter', () => {
  const mediumProto = buildRealisticModelProto({ includeField16: true, level: THINKING_LEVELS.medium });
  const skipped = patchModelHeaderProto(mediumProto, THINKING_LEVELS.high, {
    onlyIfCurrentIn: [THINKING_LEVELS.low],
  });
  assert.equal(skipped.changed, false);
  assert.equal(skipped.previousLevel, THINKING_LEVELS.medium);
  assert.deepEqual(skipped.bytes, mediumProto);
});

test('patchModelHeaderProto inserts field 16 when omitted and no onlyIfCurrentIn', () => {
  const without16 = buildRealisticModelProto({ includeField16: false });
  const originalFields = parseProtoFields(without16);

  const res = patchModelHeaderProto(without16, THINKING_LEVELS.high);
  assert.equal(res.changed, true);
  assert.equal(res.previousLevel == null, true);

  const patchedFields = parseProtoFields(res.bytes);
  const f16 = patchedFields.find((f) => f.fieldNum === 16);
  assert.ok(f16);
  assert.equal(f16.value, THINKING_LEVELS.high);
  assert.deepEqual(
    patchedFields.filter((f) => f.fieldNum !== 16),
    originalFields,
  );
});

test('patchModelHeaderProto fails safe on truncated or corrupt protobuf bytes', () => {
  const truncatedCases = [
    new Uint8Array([0x80]), // unfinished varint tag
    new Uint8Array([(5 << 3) | 2, 0x10, 0x61, 0x62]), // length-delimited field shorter than declared
    new Uint8Array([(16 << 3) | 0, 0x80]), // unfinished varint value for field 16
  ];

  for (const corrupt of truncatedCases) {
    const res = patchModelHeaderProto(corrupt, THINKING_LEVELS.high);
    assert.equal(res.changed, false);
    assert.deepEqual(res.bytes, corrupt);
  }
});

test('patchHttpHeadersParam and patchProcessSessionUrl update x-goog-ext-525001261-bin cleanly', () => {
  const proto = buildRealisticModelProto({ includeField16: true, level: THINKING_LEVELS.low });
  const b64 = toBase64(proto);
  const rawHeaders = [
    'X-Goog-Api-Key:test-key-123',
    `x-goog-ext-525001261-bin:${b64}`,
    'X-Client-Info:web',
  ].join('\r\n');

  const headerRes = patchHttpHeadersParam(rawHeaders, THINKING_LEVELS.high);
  assert.equal(headerRes.changed, true);
  assert.equal(headerRes.previousLevel, THINKING_LEVELS.low);
  assert.match(headerRes.value, /X-Goog-Api-Key:test-key-123/);
  assert.match(headerRes.value, /X-Client-Info:web/);

  const encodedHeaders = encodeURIComponent(rawHeaders);
  const urlStr = `https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&RID=12345&%24httpHeaders=${encodedHeaders}&zx=abc`;

  const urlRes = patchProcessSessionUrl(urlStr, THINKING_LEVELS.high);
  assert.equal(urlRes.changed, true);
  assert.equal(urlRes.previousLevel, THINKING_LEVELS.low);

  const parsedUrl = new URL(urlRes.url);
  assert.equal(parsedUrl.origin, 'https://geminiweb-pa.clients6.google.com');
  assert.equal(parsedUrl.pathname, '/v1/processSession');
  assert.equal(parsedUrl.searchParams.get('VER'), '8');
  assert.equal(parsedUrl.searchParams.get('RID'), '12345');
  assert.equal(parsedUrl.searchParams.get('zx'), 'abc');

  const updatedHttpHeaders = parsedUrl.searchParams.get('$httpHeaders');
  assert.ok(updatedHttpHeaders);
  assert.ok(updatedHttpHeaders.includes('X-Goog-Api-Key:test-key-123'));
  assert.ok(updatedHttpHeaders.includes('X-Client-Info:web'));

  const match = updatedHttpHeaders.match(/x-goog-ext-525001261-bin:([^\r\n]+)/i);
  assert.ok(match);
  const patchedProtoFields = parseProtoFields(fromBase64(match[1].trim()));
  const f16 = patchedProtoFields.find((f) => f.fieldNum === 16);
  assert.ok(f16);
  assert.equal(f16.value, THINKING_LEVELS.high);
});

test('patchProcessSessionBody patches Task requests under scope=task and preserves req1___data__', () => {
  const req0 = JSON.stringify(buildProcessSessionMsg({ featureCode: FEATURE_TASK, level: THINKING_LEVELS.low }));
  const req1 = JSON.stringify({ keep: 'me', nested: [1, 2, 3] });
  const body = `count=2&ofs=0&req0___data__=${encodeURIComponent(req0)}&req1___data__=${encodeURIComponent(req1)}`;

  const res = patchProcessSessionBody(body, THINKING_LEVELS.high, { scope: 'task' });
  assert.equal(res.changed, true);
  assert.equal(res.isTask, true);
  assert.equal(res.previousLevel, THINKING_LEVELS.low);

  const params = new URLSearchParams(res.body);
  assert.equal(params.get('count'), '2');
  assert.equal(params.get('ofs'), '0');
  assert.equal(params.get('req1___data__'), req1);

  const updatedMsg = JSON.parse(params.get('req0___data__'));
  assert.equal(updatedMsg[0][7][4][0][49], FEATURE_TASK);
  assert.equal(updatedMsg[0][7][4][0][80], THINKING_LEVELS.high);
});

test('patchProcessSessionBody handles non-Task requests differently for scope=task vs scope=all', () => {
  const req0 = JSON.stringify(buildProcessSessionMsg({ featureCode: 0, level: THINKING_LEVELS.low }));
  const body = `count=1&ofs=0&req0___data__=${encodeURIComponent(req0)}`;

  const taskOnlyRes = patchProcessSessionBody(body, THINKING_LEVELS.high, { scope: 'task' });
  assert.equal(taskOnlyRes.isTask, false);
  assert.equal(taskOnlyRes.changed, false);
  assert.equal(taskOnlyRes.body, body);

  const allRes = patchProcessSessionBody(body, THINKING_LEVELS.high, { scope: 'all' });
  assert.equal(allRes.isTask, false);
  assert.equal(allRes.changed, true);
  assert.equal(allRes.previousLevel, THINKING_LEVELS.low);

  const params = new URLSearchParams(allRes.body);
  const updatedMsg = JSON.parse(params.get('req0___data__'));
  assert.equal(updatedMsg[0][7][4][0][49], 0);
  assert.equal(updatedMsg[0][7][4][0][80], THINKING_LEVELS.high);
});

test('patchProcessSessionBody fails safe on malformed body', () => {
  const malformedCases = [
    '',
    'not-a-valid-payload',
    'count=1&req0___data__=%7Bbroken-json',
    'count=1&req0___data__=%5B1%2C2%2C3%5D',
  ];

  for (const bad of malformedCases) {
    const res = patchProcessSessionBody(bad, THINKING_LEVELS.high, { scope: 'task' });
    assert.equal(res.changed, false);
    assert.equal(res.body, bad);
  }
});

test('patchJspbHeader updates index 15 and respects onlyIfCurrentIn', () => {
  const arr = Array.from({ length: 18 }, (_, i) => (i === 15 ? THINKING_LEVELS.low : i));
  const headerStr = JSON.stringify(arr);

  const upgraded = patchJspbHeader(headerStr, THINKING_LEVELS.high);
  assert.equal(upgraded.changed, true);
  assert.equal(upgraded.previousLevel, THINKING_LEVELS.low);
  const parsedUpgraded = JSON.parse(upgraded.value);
  assert.equal(parsedUpgraded.length, 18);
  assert.equal(parsedUpgraded[15], THINKING_LEVELS.high);
  assert.equal(parsedUpgraded[0], 0);
  assert.equal(parsedUpgraded[17], 17);

  // Skip when current value (2) is not in onlyIfCurrentIn ([1])
  const skipped = patchJspbHeader(upgraded.value, THINKING_LEVELS.medium, {
    onlyIfCurrentIn: [THINKING_LEVELS.low],
  });
  assert.equal(skipped.changed, false);
  assert.equal(skipped.previousLevel, THINKING_LEVELS.high);
  assert.equal(skipped.value, upgraded.value);

  // Patch when current value IS in onlyIfCurrentIn
  const applied = patchJspbHeader(upgraded.value, THINKING_LEVELS.medium, {
    onlyIfCurrentIn: [THINKING_LEVELS.high],
  });
  assert.equal(applied.changed, true);
  assert.equal(applied.previousLevel, THINKING_LEVELS.high);
  assert.equal(JSON.parse(applied.value)[15], THINKING_LEVELS.medium);
});
