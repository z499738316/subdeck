/*
 * S4-14 C1 共享测试工具：只复用 base 公共入口，不触碰生产数据或私有实现。
 * 状态快照只保留短哨兵、结构、计数和布尔；不得新增 payload/密钥/密文输出。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s414-'), { mode: 0o700 });
process.env.DATA_DIR = dataDir;

export const { db, findResourceById, insertResource, updateResource } =
  await import('../../src/db.js');
export const { encryptSecret, decryptSecret } = await import('../../src/infra/crypto.js');
export const versions = await import('../../src/versions.js');
export const { createLogger } = await import('../../src/infra/logger.js');

export const FIXED_NOW = '2026-11-21T00:00:00.000Z';
export const EXPECTED_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  's414-versions-characterization.json',
);
export const EXPECTED = fs.existsSync(EXPECTED_PATH)
  ? JSON.parse(fs.readFileSync(EXPECTED_PATH, 'utf8'))
  : null;
export const DRAFT = {};
export const USED = new Set();
let sequence = 0;
let capturedStdout = null;
export const capturedLogLines = [];

export function closeVersionsWorld() {
  if (capturedStdout) capturedStdout();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
}

export function captureVersionLogs(t) {
  capturedStdout?.();
  capturedLogLines.length = 0;
  const originalWrite = process.stdout.write;
  capturedStdout = () => {
    process.stdout.write = originalWrite;
    capturedStdout = null;
  };
  process.stdout.write = function (chunk, ...args) {
    capturedLogLines.push(String(chunk));
    return originalWrite.call(this, chunk, ...args);
  };
  t.after(() => capturedStdout?.());
}

export function safeLogSnapshot() {
  return capturedLogLines
    .flatMap((line) => line.trim().split('\n').filter(Boolean))
    .map((line) => {
      const record = JSON.parse(line);
      return {
        level: record.level,
        module: record.module,
        message: record.message,
        context: record.context,
        leaked: line.includes('s414-payload') || line.includes('s414-secret'),
      };
    });
}

export function shortHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

export function resetVersionsWorld() {
  for (const trigger of ['s414_fail_update', 's414_fail_insert', 's414_fail_cleanup']) {
    db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
  }
  db.exec('DELETE FROM resource_versions; DELETE FROM resources;');
  capturedLogLines.length = 0;
}

export function createResource(kind = 'raw', overrides = {}) {
  sequence += 1;
  const base = {
    slug: `s414-t-${sequence}`,
    name: `s414-name-${sequence}`,
    kind,
    ruleType: kind === 'rules' ? 'proxy' : '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 's414-A01\n',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    accessToken: '',
    enabled: true,
    aiKeyCipher: '',
  };
  if (kind === 'ai_model') base.ai = aiConfig('s414-A01');
  return insertResource({ ...base, ...overrides });
}

export function aiConfig(tag, overrides = {}) {
  return {
    protocol: 'openai',
    endpoints: [{ type: 'chat', path: `/s414/${tag}`, method: 'POST' }],
    modelType: 'chat',
    capabilities: ['stream'],
    typeConfig: { tag },
    limits: { maxTokens: 100 },
    baseUrl: `https://s414.example.test/${tag}`,
    model: tag,
    auth: 'auto',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    pricing: {
      mode: 'usage',
      expression: '',
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 4,
      request: 5,
      multiplier: 1,
      configured: true,
    },
    ...overrides,
  };
}

export function changeResource(resource, changes) {
  return updateResource(resource.id, { ...resource, ...changes });
}

export function resourceInput(from) {
  return typeof from === 'string' ? { content: from } : from;
}

export function recordPair(kind, from, to, options = {}) {
  const resource = createResource(kind, { ...resourceInput(from), ...options });
  const first = versions.recordResourceVersion(resource, {
    now: '2026-11-01T00:00:00.000Z',
    ...options,
  });
  const changed = changeResource(resource, resourceInput(to));
  const second = versions.recordResourceVersion(changed, {
    previousResource: resource,
    now: '2026-11-02T00:00:00.000Z',
    ...options,
  });
  return { resource, first, changed, second };
}

export function diffPair(kind, from, to) {
  const resource = createResource(kind, resourceInput(from));
  const first = versions.recordResourceVersion(resource, { now: '2026-11-01T00:00:00.000Z' });
  const changed = changeResource(resource, resourceInput(to));
  const second = versions.recordResourceVersion(changed, {
    previousResource: resource,
    now: '2026-11-02T00:00:00.000Z',
  });
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  return versions.diffResourceVersions(resource.id, first.version.id, second.version.id);
}

export function safeLine(line) {
  if (line.type === 'gap') return { type: 'gap', count: line.count };
  return {
    type: line.type,
    oldNo: line.oldNo,
    newNo: line.newNo,
    sensitive: line.sensitive,
    text: line.sensitive
      ? line.text.includes('••••')
        ? 's414-masked'
        : 's414-sensitive'
      : /^s414-[A-Z]+\d+$/.test(line.text)
        ? line.text
        : 's414-text',
  };
}

export function safeDiff(diff) {
  return {
    identical: diff.identical,
    truncated: diff.truncated,
    counts: diff.counts,
    fields: diff.fields.map((field) => ({ key: field.key, label: field.label })),
    lines: diff.lines.map(safeLine),
    redaction: diff.redaction,
  };
}

export function expectSnapshot(id, value) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  const actual = JSON.stringify(value);
  if (!EXPECTED) {
    DRAFT[id] = actual;
    return;
  }
  assert.equal(typeof EXPECTED[id], 'string', `${id} 缺少 base 安全快照`);
  assert.equal(actual, EXPECTED[id], `${id} 与 base 安全快照不一致`);
}

export function assertSnapshotsComplete(prefixes) {
  if (EXPECTED) {
    assert.deepEqual(
      [...USED].sort(),
      Object.keys(EXPECTED)
        .filter((id) => prefixes.some((prefix) => id.startsWith(prefix)))
        .sort(),
    );
  } else {
    const draft = path.join(os.tmpdir(), 's414-versions-characterization.draft.json');
    fs.writeFileSync(draft, `${JSON.stringify(DRAFT, null, 2)}\n`, { mode: 0o600 });
  }
}

export function assertHttpError(fn, status, code, message) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'HttpError');
    assert.equal(error.status, status);
    assert.equal(error.extra?.code, code);
    assert.equal(error.message, message);
    assert.equal(JSON.stringify(error).includes('s414-payload'), false);
    return true;
  });
}

export function versionRows(resourceId) {
  return db
    .prepare('SELECT * FROM resource_versions WHERE resource_id = ? ORDER BY version_no ASC')
    .all(Number(resourceId));
}

export function resourceState(resourceId) {
  const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(resourceId));
  return {
    id: Number(row.id),
    content: row.content.includes('s414-') ? shortHash(row.content) : row.content,
    behavior: row.behavior,
    format: row.format,
    revision: Number(row.revision),
    updatedAt: row.updated_at,
    name: row.name,
    slug: row.slug,
    enabled: Boolean(row.enabled),
    accessToken: Boolean(row.access_token),
    sourceUrl: row.source_url ? 's414-source-present' : '',
    sourceAutoUpdate: Boolean(row.source_auto_update),
    sourceInterval: Number(row.source_interval),
    aiKeyPresent: Boolean(row.ai_key),
    aiFields: Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => key.startsWith('ai_') && key !== 'ai_key')
        .map(([key, value]) => [
          key,
          typeof value === 'string' && value.includes('s414-') ? shortHash(value) : value,
        ]),
    ),
  };
}

export function historyState(resourceId) {
  return versionRows(resourceId).map((row) => ({
    id: Number(row.id),
    resourceId: Number(row.resource_id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor,
    source: row.source,
    contentHashPresent: Boolean(row.content_hash),
    restoredFromVersionNo: row.restored_from_version_no,
    payloadVersion: Number(row.payload_version),
    payloadPresent: Boolean(row.payload_encrypted),
    payloadCiphertextPresent: Boolean(row.payload_encrypted),
  }));
}

export function seedPayload(resource, payload, { versionNo = 1, corrupted = false } = {}) {
  const encrypted = corrupted ? 'v1.s414.s414.s414' : encryptSecret(JSON.stringify(payload));
  const hash = corrupted ? 's414-corrupted-hash' : versions.versionPayloadHash(payload);
  const result = db
    .prepare(
      `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
       summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
     VALUES (?, ?, ?, 's414', 'manual', ?, ?, '{}', NULL, 1, NULL, ?)`,
    )
    .run(resource.id, versionNo, '2026-11-01T00:00:00.000Z', 1, hash, encrypted);
  return Number(result.lastInsertRowid);
}

export function seedRetention(resourceId, total, { start = 1, createdAt = FIXED_NOW } = {}) {
  const insert = db.prepare(
    `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
       summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
     VALUES (?, ?, ?, 's414', 'manual', 1, ?, '{}', NULL, 1, NULL, 'v1.s414.s414.s414')`,
  );
  for (let index = start; index < start + total; index += 1) {
    insert.run(resourceId, index, createdAt, `s414-r-${resourceId}-${index}`);
  }
}

export function failOn(table, operation, trigger) {
  db.exec(`CREATE TRIGGER ${trigger} BEFORE ${operation} ON ${table}
    BEGIN SELECT RAISE(ABORT, 's414-payload-trigger-message'); END;`);
}

export function failOnReadAfterInsert() {
  const originalPrepare = db.prepare;
  let readAttempted = false;
  db.prepare = function (sql, ...args) {
    if (sql === 'SELECT revision, updated_at FROM resources WHERE id = ?') {
      readAttempted = true;
      throw new Error('s414-select-after-insert');
    }
    return originalPrepare.call(this, sql, ...args);
  };
  return () => {
    db.prepare = originalPrepare;
    assert.equal(readAttempted, true, '未执行到 INSERT 后的 revision/updated_at 读取');
  };
}

export function dropTrigger(trigger) {
  db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
}

export function resourceAiRow(resourceId) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(resourceId));
}
