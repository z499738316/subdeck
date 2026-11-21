/*
 * S4-16 C1 共享测试工具：只经 base 的公共审计入口观察行为。
 * 期望是不含原始秘密、完整敏感 URL 或正文的安全 JSON 字符串；生产模块保持零改动。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s416-audit-'), {
  mode: 0o700,
});
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

export const audit = await import('../../src/audit-detail.js');
export const { db, insertResource } = await import('../../src/db.js');

export const EXPECTED_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  's416-audit-detail-characterization.json',
);
export const EXPECTED = JSON.parse(fs.readFileSync(EXPECTED_PATH, 'utf8'));
const used = new Set();
let sequence = 0;

export function closeAuditWorld() {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.SUB_DECK_HOLIDAY_SCHEDULER;
}

export function uniqueId(prefix) {
  sequence += 1;
  return `s416-${prefix}-${sequence}`;
}

export function secret(id) {
  return `s416-${id}-private-value`;
}

export function sensitiveUrl(id, hostname = 's416-source.example.test') {
  return `https://s416-${id}-user:s416-${id}-password@${hostname}/s416/${secret(id)}?s416-${id}-query=1#s416-${id}-fragment`;
}

export function collectSecrets(value, found = new Set(), keyName = '') {
  if (Array.isArray(value)) {
    for (const item of value) collectSecrets(item, found, keyName);
    return found;
  }
  if (!value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value)) {
    const isSecretKey =
      /(?:Raw|^accessToken$|^ua$|^subUserinfo$|^content$|^header$|^apiKey$|token|password|secret|userinfo|private)/i.test(
        key,
      );
    if (typeof item === 'string' && /^s416-.*private/i.test(item) && isSecretKey) {
      found.add(item);
    }
    if (isSecretKey && typeof item === 'string' && item) {
      found.add(item);
    }
    collectSecrets(item, found, key);
  }
  return found;
}

export function isSyntheticSecret(text) {
  return /s416-.*(?:private|secret|token|password|user|query|fragment)/i.test(text);
}

function visitText(text, pathName, redact) {
  if (/s416-.*(?:private|secret|token|password|user|query|fragment)/i.test(text)) {
    return redact(pathName, text);
  }
  if (/^https?:\/\//i.test(text)) {
    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      return '[s416-invalid-url]';
    }
    assert.equal(parsed.username, '', `${pathName} URL 不得含 userinfo`);
    assert.equal(parsed.password, '', `${pathName} URL 不得含 userinfo`);
    assert.equal(parsed.search, '', `${pathName} URL 不得含 query`);
    assert.equal(parsed.hash, '', `${pathName} URL 不得含 fragment`);
  }
  return text;
}

function project(value, pathName, redact) {
  if (typeof value === 'string') {
    if (
      /\.changes\[\d+\]\.(?:from|to)$/.test(pathName) &&
      /\.ai\.(?:typeConfig|limits)\./.test(pathName)
    ) {
      return `[s416-base-config:${value.length}]`;
    }
    return visitText(value, pathName, redact);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value))
    return value.map((item, index) => project(item, `${pathName}[${index}]`, redact));
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = project(item, `${pathName}.${key}`, redact);
  }
  return output;
}

export function assertSafeDetail(detail) {
  assert.equal(Array.isArray(detail.changes), true);
  for (const entry of detail.changes) {
    if (entry.secret !== true && entry.type !== 'secret') continue;
    assert.deepEqual(Object.keys(entry), ['field', 'label', 'type', 'secret', 'change']);
    assert.equal(['set', 'updated', 'cleared', 'copied'].includes(entry.change), true);
  }
}

export function captureDetail(id, detail, inputs = [], options = {}) {
  assert.equal(used.has(id), false, `${id} 重复使用`);
  used.add(id);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(detail)), `${id} 必须为合法 JSON`);
  assertSafeDetail(detail);
  const markers = collectSecrets(inputs);
  const serialized = JSON.stringify(detail);
  for (const marker of markers) {
    if (!marker || options.allowedMarkers?.includes(marker)) continue;
    assert.equal(serialized.includes(marker), false, `${id} 出现敏感残留`);
  }
  const projection = project(
    detail,
    id,
    options.redact ||
      ((_path, text) => {
        throw new assert.AssertionError({ message: `${id} 未声明安全文本投影：${text.length}` });
      }),
  );
  const actual = JSON.stringify(projection);
  recordExpected(id, actual);
  return detail;
}

export function captureValue(id, value, options = {}) {
  assert.equal(used.has(id), false, `${id} 重复使用`);
  used.add(id);
  const projection = options.safeUrls
    ? project(value, id, (_path, text) => `[s416-url-text:${text.length}]`)
    : value;
  const actual = JSON.stringify(projection);
  recordExpected(id, actual);
}

function recordExpected(id, actual) {
  assert.equal(typeof EXPECTED[id], 'string', `${id} 缺少 base 安全快照`);
  assert.equal(actual, EXPECTED[id], `${id} 与 base 安全快照不一致`);
}

export function assertSnapshotsComplete(prefixes) {
  const expectedIds = Object.keys(EXPECTED).filter(
    (id) => id !== '_comment' && prefixes.some((prefix) => id.startsWith(prefix)),
  );
  assert.deepEqual([...used].sort(), expectedIds.sort());
}

export function resource(overrides = {}) {
  return {
    id: 101,
    name: 's416-resource-old',
    slug: 's416-resource-old',
    kind: 'raw',
    ruleType: '',
    behavior: '',
    format: '',
    enabled: true,
    description: 's416-description',
    interval: 86400,
    sourceUrl: '',
    sourceAutoUpdate: true,
    sourceInterval: 21600,
    accessToken: '',
    content: 's416-public-body',
    ai: null,
    ...overrides,
  };
}

export function aiConfig(overrides = {}) {
  return {
    protocol: 'openai',
    baseUrl: 'https://s416-ai.example.test/v1',
    model: 's416-model',
    modelType: 'chat',
    capabilities: ['text', 'tool_call'],
    typeConfig: { dimensions: 16, voices: ['s416-voice'] },
    limits: { contextWindow: 4096, maxOutputTokens: 512 },
    auth: 'auto',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    endpoints: ['openai'],
    pricing: {
      mode: 'usage',
      expression: '',
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 4,
      request: 5,
      multiplier: 1,
      unit: 'tokens',
      unitSize: 1000,
      unitPrice: 0.01,
      configured: true,
    },
    hasKey: false,
    ...overrides,
  };
}

export function aiResource(overrides = {}) {
  return resource({
    kind: 'ai_model',
    content: '',
    ai: aiConfig(),
    ...overrides,
  });
}

export function version(overrides = {}) {
  return {
    versionNo: 2,
    contentBytes: 24,
    contentHash: 'abcdef0123456789abcdef0123456789',
    summary: {
      changedFields: ['content'],
      bytesDelta: 4,
      added: 1,
      removed: 0,
      modified: 0,
    },
    ...overrides,
  };
}

export function aggregate(overrides = {}) {
  return {
    id: 201,
    name: 's416-aggregate',
    slug: 's416-aggregate',
    kind: 'rules',
    enabled: true,
    collection: '',
    accessToken: '',
    config: {},
    options: {},
    ruleIds: [],
    ...overrides,
  };
}

export function seedResource(overrides = {}) {
  const id = uniqueId('member');
  return insertResource({
    slug: id,
    name: id,
    kind: 'raw',
    behavior: '',
    format: '',
    interval: 86400,
    description: '',
    content: 's416-member',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

export function subscription(overrides = {}) {
  return {
    name: 's416-subscription',
    displayName: 's416-display',
    remark: 's416-remark',
    source: 'remote',
    url: 'https://s416-sub.example.test/list',
    ua: '',
    subUserinfo: '',
    noCache: false,
    noFlow: false,
    mergeSources: '',
    tag: ['s416-tag'],
    process: [],
    content: '',
    ...overrides,
  };
}

export function notification(overrides = {}) {
  return {
    name: 's416-notification',
    type: 'webhook',
    enabled: true,
    events: ['source_sync_failed'],
    allowPrivate: false,
    configAvailable: true,
    targetMask: 'https://s416-hooks.example.test/****',
    targetRaw: sensitiveUrl('notify-target', 's416-hooks.example.test'),
    headerName: 'X-s416',
    tokenRaw: '',
    headerValueRaw: '',
    signingSecretRaw: '',
    ntfyTokenRaw: '',
    barkKeyRaw: '',
    gotifyTokenRaw: '',
    ...overrides,
  };
}
