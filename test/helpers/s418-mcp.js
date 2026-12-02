/* S4-18 C1：只经 base 公共门面观察行为；投影不含合成秘密，快照没有重生成开关。 */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const previous = {
  dataDir: process.env.DATA_DIR,
  scheduler: process.env.SUB_DECK_HOLIDAY_SCHEDULER,
  fetch: globalThis.fetch,
  lookup: dns.lookup,
  lookupPromises: dnsPromises.lookup,
  spawn: childProcess.spawn,
};
export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s418-mcp-'), {
  mode: 0o700,
});
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
export const ioAttempts = { fetch: 0, dns: 0, spawn: 0 };
const unexpectedIo = (kind) => () => {
  ioAttempts[kind] += 1;
  throw new Error(`S418_UNEXPECTED_${kind.toUpperCase()}`);
};
globalThis.fetch = unexpectedIo('fetch');
dns.lookup = unexpectedIo('dns');
dnsPromises.lookup = unexpectedIo('dns');
childProcess.spawn = unexpectedIo('spawn');
syncBuiltinESMExports();

export const mcp = await import('../../src/mcp.js');
export const { db } = await import('../../src/db.js');
export const { HttpError } = await import('../../src/errors.js');
const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  's418-mcp-characterization.json',
);
const expected = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const used = new Set();
const secrets = new Map();
let draft = {};

export function secret(label) {
  const value = `s418-secret-${label}-${secrets.size}-9f42c7e1`;
  secrets.set(value, `[S418_SECRET_${label}]`);
  return value;
}

export function registerSecret(value, label) {
  if (typeof value === 'string' && value) secrets.set(value, `[S418_SECRET_${label}]`);
}

function redactPair(item) {
  return {
    key: item.key,
    value: typeof item.value === 'string' ? '[S418_SECRET_VALUE]' : item.value,
  };
}

export function normalizeProjection(result) {
  return {
    errors: result.errors,
    errorDetails: result.errorDetails,
    value: {
      ...result.value,
      config: {
        ...result.value.config,
        env: result.value.config.env.map(redactPair),
        headers: result.value.config.headers.map(redactPair),
      },
    },
  };
}

function redactText(value) {
  let output = value.split(dataDir).join('[S418_DATA_DIR]');
  for (const [marker, replacement] of secrets) {
    output = output.split(marker).join(replacement);
  }
  const safe = output
    .replace(/subdeck-s418-outside-[A-Za-z0-9_-]+/g, '[S418_OUTSIDE_DIR]')
    .replace(/(https?:\/\/(?:127\.0\.0\.1|\[::1\])):\d+/g, '$1:[S418_PORT]')
    .replace(/s418-secret-[A-Za-z0-9_-]+-\d+-9f42c7e1/g, '[S418_UNDECLARED_SECRET]')
    .replace(/\bsk-[A-Za-z0-9]{48}\b/g, '[S418_UNDECLARED_TOKEN]')
    .replace(/sdk_[A-Za-z0-9_]+/g, '[S418_UNDECLARED_TOKEN]')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '[S418_TIMESTAMP]');
  return safe.length > 256 ? `[S418_TEXT_${safe.length}]` : safe;
}

export function allowLoopbackHttp() {
  globalThis.fetch = (input, init) => {
    const hostname = new URL(typeof input === 'string' ? input : input?.url).hostname;
    if (!['127.0.0.1', '::1', '[::1]'].includes(hostname)) return unexpectedIo('fetch')();
    return previous.fetch(input, init);
  };
  dns.lookup = (hostname, options, callback) => {
    if (hostname !== '127.0.0.1' && hostname !== '::1') return unexpectedIo('dns')();
    return previous.lookup(hostname, options, callback);
  };
  dnsPromises.lookup = (hostname, options) => {
    if (hostname !== '127.0.0.1' && hostname !== '::1') return unexpectedIo('dns')();
    return previous.lookupPromises(hostname, options);
  };
  syncBuiltinESMExports();
}

export function redactSecrets(value) {
  if (value === undefined) return '[S418_UNDEFINED]';
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(redactSecrets);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redactText(key), redactSecrets(item)]),
  );
}

export function capture(id, value) {
  assert.equal(used.has(id), false, `${id}: duplicate`);
  used.add(id);
  const projection = redactSecrets(value);
  const encoded = JSON.stringify(projection);
  if (!expected) {
    draft[id] = encoded;
    return projection;
  }
  assert.equal(typeof expected[id], 'string', `${id}: missing safe expectation`);
  const safeExpected = JSON.parse(expected[id]);
  assert.deepEqual(projection, safeExpected, `${id}: safe projection`);
  assert.equal(encoded, expected[id], `${id}: serialized key order`);
  return projection;
}

export function captureError(id, error) {
  return capture(id, {
    name: error?.name,
    status: error?.status,
    message: error?.message,
    extra: {
      code: error?.extra?.code,
      field: error?.extra?.field,
      errors: error?.extra?.errors,
      errorDetails: error?.extra?.errorDetails,
    },
  });
}

export function captureThrow(id, callback) {
  try {
    callback();
  } catch (error) {
    captureError(id, error);
    return;
  }
  assert.fail(`${id}: expected throw`);
}

export function relation(id, value) {
  assert.equal(Boolean(value), true, id);
}

export function assertCapturesComplete(prefix) {
  assert.ok(expected, 'S418_MISSING_SAFE_FIXTURE');
  const ids = Object.keys(expected).filter((id) => id.startsWith(prefix));
  assert.deepEqual([...used].filter((id) => id.startsWith(prefix)).sort(), ids.sort());
}

export function closeWorld() {
  globalThis.fetch = previous.fetch;
  dns.lookup = previous.lookup;
  dnsPromises.lookup = previous.lookupPromises;
  childProcess.spawn = previous.spawn;
  syncBuiltinESMExports();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (!expected && Object.keys(draft).length) {
    fs.writeFileSync(
      path.join(os.tmpdir(), 's418-mcp-characterization.draft.json'),
      JSON.stringify(draft, null, 2),
    );
  }
  draft = {};
  for (const [key, value] of [
    ['DATA_DIR', previous.dataDir],
    ['SUB_DECK_HOLIDAY_SCHEDULER', previous.scheduler],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
