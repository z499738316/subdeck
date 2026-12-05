/*
 * 2.6.6 功能批：聚合有效期（AC-01～AC-07 / R1–R9）。
 *
 * 覆盖：
 * - isAggregateExpired / normalizeExpiryInput 边界（永久、未来、过去、非法值 fail-closed）；
 * - 公开入口到期后 404 + Cache-Control: no-store（profile/sub/rules/tvbox/booksource/
 *   file/AI）与 MCP 403 endpoint_disabled（06 裁决 1）；
 * - 旧 ETag 条件请求到期后返回 404 而不是 304；
 * - 写路径：创建过去时间强制停用、续期不自动启用、到期后启用被拒、MCP 同样；
 * - 启动兜底把已到期聚合改写为关并写可识别审计。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';

// 父进程只用于扫函数的直接测试；先指向临时 DATA_DIR，避免打开仓库 data/。
const processDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-expiry-process-'));
process.env.DATA_DIR = processDataDir;
const { db: processDb, updateAggregateRow } = await import('../src/db.js');
const { expiryAuditValue, isAggregateExpired, normalizeExpiryInput } =
  await import('../src/shared/aggregate-expiry.js');
const { startSyntheticInstance } = await import('./helpers/p2cd-instance.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { sweepAggregateExpiry } = await import('../src/modules/aggregates/expiry.js');

test.after(() => {
  try {
    processDb.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(processDataDir, { recursive: true, force: true });
});

function tempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-expiry-test-'));
  // 3.0 空库不自动生成 key；加密写（MCP Token 等）需要临时 secret.key。
  generateSecretKey(path.join(dir, 'secret.key'));
  return dir;
}

function insertAggregate(db, row) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, '{}', '{}', ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      row.slug,
      row.name || row.slug,
      row.kind || 'profile',
      JSON.stringify(row.ruleIds || []),
      JSON.stringify(row.config || {}),
      row.accessToken || null,
      row.enabled === false ? 0 : 1,
      row.hidden ? 1 : 0,
      row.expiresAt ?? null,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

function insertMcpAggregation(db, row) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregations
        (name, slug, description, enabled, expires_at, created_at, updated_at)
       VALUES (?, ?, '', ?, ?, ?, ?)`,
    )
    .run(
      row.name || row.slug,
      row.slug,
      row.enabled === false ? 0 : 1,
      row.expiresAt ?? null,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

async function publicFetch(instance, pathname) {
  return fetch(`${instance.baseUrl}${pathname}`, { redirect: 'manual' });
}

const EXPIRED_PUBLIC_ENTRIES = [
  '/profile/r1-t-exp-profile.yaml?token=R1-T-EXP-Token-0001',
  '/profile/r1-t-exp-profile/rule/unknown.list?token=R1-T-EXP-Token-0001',
  '/sub/r1-t-exp-sub',
  '/rules/proxy/r1-t-exp-rules.list',
  '/rules/proxy/r1-t-exp-rules.sing-box.json',
  '/rules/proxy/r1-t-exp-rules.adguard.txt',
  '/tvbox/r1-t-exp-tvbox.json',
  '/tvbox/r1-t-exp-tvbox.json?format=single',
  '/tvbox/r1-t-exp-tvbox/source/unknown.json',
  '/booksource/r1-t-exp-booksource.json',
  '/opml/r1-t-exp-file.xml',
  '/raw/r1-t-exp-file.txt',
  '/cc/r1-t-exp-ai',
  '/cc/r1-t-exp-ai/v1/messages',
  '/cc/r1-t-exp-ai/v1/chat/completions',
  '/cc/r1-t-exp-ai/v1/embeddings',
  '/cc/r1-t-exp-ai/v1/models',
];

function seedExpiredPublicAggregates(db, past) {
  const token = 'R1-T-EXP-Token-0001';
  const base = { kind: 'profile', enabled: true, expiresAt: past };
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-profile',
    kind: 'profile',
    accessToken: token,
    config: {},
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-sub',
    kind: 'substore',
    config: { subscriptions: ['s1'] },
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-tvbox',
    kind: 'tvbox',
    config: { sources: [], customResourceIds: [] },
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-booksource',
    kind: 'book_source',
    config: { mode: 'all', resourceIds: [] },
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-file',
    kind: 'file',
    config: { format: 'opml', resourceIds: [] },
  });
  insertAggregate(db, {
    ...base,
    slug: 'r1-t-exp-ai',
    kind: 'ai',
    accessToken: token,
    config: {},
  });
  return token;
}

test('到期判定与输入归一：只有 null/undefined 永久，其余非法值 fail-closed', () => {
  const now = Date.parse('2026-11-30T00:00:00.000Z');
  assert.equal(isAggregateExpired(null, now), false);
  assert.equal(isAggregateExpired(undefined, now), false);
  // R1 确认问题：空串/纯空白是「非 NULL 但无法解析」，读取侧必须按已到期。
  assert.equal(isAggregateExpired('', now), true);
  assert.equal(isAggregateExpired('   ', now), true);
  assert.equal(isAggregateExpired('2026-12-01T00:00:00.000Z', now), false);
  assert.equal(isAggregateExpired('2026-11-29T00:00:00.000Z', now), true);
  for (const bad of ['garbage', '2026-13-40T99:99:99Z', 'x'.repeat(200), 123, {}, []]) {
    assert.equal(isAggregateExpired(bad, now), true, String(bad));
  }
  // 保存入参归一：清空字段 = 永久（写入侧），与读取侧 fail-closed 刻意不同。
  assert.deepEqual(normalizeExpiryInput(null), { value: null, error: '' });
  assert.deepEqual(normalizeExpiryInput(''), { value: null, error: '' });
  assert.deepEqual(normalizeExpiryInput('   '), { value: null, error: '' });
  assert.deepEqual(normalizeExpiryInput('2026-12-30T15:59:59.000Z'), {
    value: '2026-12-30T15:59:59.000Z',
    error: '',
  });
  assert.equal(normalizeExpiryInput('garbage').error, '有效期格式不正确');
  assert.equal(normalizeExpiryInput(123).error, '有效期格式不正确');
  assert.equal(normalizeExpiryInput(['x']).error, '有效期格式不正确');
  // 审计不回显原始异常值。
  assert.equal(expiryAuditValue(null), null);
  assert.equal(expiryAuditValue(''), 'invalid');
  assert.equal(expiryAuditValue('   '), 'invalid');
  assert.equal(expiryAuditValue('garbage'), 'invalid');
  assert.equal(expiryAuditValue('2026-12-30T15:59:59Z'), '2026-12-30T15:59:59.000Z');
});

test('公开入口到期后 404 + no-store；带旧 ETag 返回 404 而非 304', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  const past = new Date(Date.now() - 60_000).toISOString();
  try {
    await instance.login();
    seedExpiredPublicAggregates(db, past);
    for (const entry of EXPIRED_PUBLIC_ENTRIES) {
      const response = await publicFetch(instance, entry);
      assert.equal(response.status, 404, entry);
      assert.equal(response.headers.get('cache-control'), 'no-store', entry);
      assert.equal(response.headers.get('etag'), null, entry);
    }
    await assertOldEtagExpires404(instance, db, past);
  } finally {
    db.close();
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function assertOldEtagExpires404(instance, db, past) {
  const ruleResource = await instance.request('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'R1-T-EXP-规则资源',
      slug: 'r1-t-exp-rule-resource',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,r1-t-exp.example,PROXY\n',
      enabled: true,
    },
  });
  assert.equal(ruleResource.status, 201, ruleResource.text);
  const etagId = insertAggregate(db, {
    slug: 'r1-t-exp-etag',
    kind: 'rules',
    ruleIds: [ruleResource.body.data.resource.id],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    enabled: true,
    expiresAt: null,
  });
  const ok = await publicFetch(instance, '/rules/proxy/r1-t-exp-etag.list');
  assert.equal(ok.status, 200, await ok.text());
  const etag = ok.headers.get('etag');
  assert.ok(etag, '非到期规则聚合应返回 ETag');
  db.prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?').run(past, etagId);
  const conditional = await fetch(`${instance.baseUrl}/rules/proxy/r1-t-exp-etag.list`, {
    headers: { 'if-none-match': etag },
  });
  assert.equal(conditional.status, 404, '旧 ETag 不得得到 304');
  assert.equal(conditional.headers.get('cache-control'), 'no-store');
}

test('MCP 聚合到期与手动停用一致：403 endpoint_disabled + no-store', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    await instance.login();
    const created = await instance.request('/api/v1/mcp/aggregations', {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP', slug: 'r1-t-exp-mcp' },
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.aggregation.id;
    const tokenResponse = await instance.request(`/api/v1/mcp/aggregations/${id}/tokens`, {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-Token' },
    });
    assert.equal(tokenResponse.status, 201, tokenResponse.text);
    const token = tokenResponse.body.data.plaintext;
    db.prepare('UPDATE mcp_aggregations SET expires_at = ? WHERE id = ?').run(
      new Date(Date.now() - 60_000).toISOString(),
      id,
    );
    for (const method of ['POST', 'GET']) {
      const response = await fetch(`${instance.baseUrl}/mcp/g/r1-t-exp-mcp`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        ...(method === 'POST'
          ? {
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {},
              }),
            }
          : {}),
      });
      assert.equal(response.status, 403, `${method} 状态码`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const text = await response.text();
      assert.match(text, /endpoint_disabled/, `${method} 错误码`);
    }
  } finally {
    db.close();
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function seedRulesAggregate(instance, db, { slug, resourceSlug }) {
  const ruleResource = await instance.request('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `R1-T-EXP-${resourceSlug}`,
      slug: resourceSlug,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: `DOMAIN,${slug}.example,PROXY\n`,
      enabled: true,
    },
  });
  assert.equal(ruleResource.status, 201, ruleResource.text);
  return insertAggregate(db, {
    slug,
    kind: 'rules',
    ruleIds: [ruleResource.body.data.resource.id],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    enabled: true,
  });
}

test('直写库空串：普通聚合读取侧 fail-closed，启停不清洗异常值', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    await instance.login();
    const id = await seedRulesAggregate(instance, db, {
      slug: 'r1-t-exp-empty',
      resourceSlug: 'r1-t-exp-empty-resource',
    });
    const publicPath = '/rules/proxy/r1-t-exp-empty.list';
    const baseline = await publicFetch(instance, publicPath);
    assert.equal(baseline.status, 200, await baseline.text());

    // 空串：公开入口第一次请求即 404 + no-store（不依赖兜底改写）。
    db.prepare("UPDATE aggregates SET expires_at = '' WHERE id = ?").run(id);
    const empty = await publicFetch(instance, publicPath);
    assert.equal(empty.status, 404, '空串必须按已到期');
    assert.equal(empty.headers.get('cache-control'), 'no-store');

    // 管理端不得把空串折叠成 null（永久）；前端 isExpired('') 同样按已到期。
    const managed = await instance.request(`/api/v1/aggregates/${id}`);
    assert.equal(managed.status, 200, managed.text);
    assert.equal(managed.body.data.expiresAt, '');
    assert.equal(managed.body.data.enabled, true, '后台兜底尚未改写开关');

    // 到期后启用被拒绝，且不改写有效期。
    const enable = await instance.request(`/api/v1/aggregates/${id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': managed.headers.etag },
      body: { enabled: true },
    });
    assert.equal(enable.status, 409, enable.text);
    assert.equal(enable.body.error.code, 'aggregate_expired');

    // 启停不得把空串洗成 NULL（回读仍是原值）。
    const disable = await instance.request(`/api/v1/aggregates/${id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': managed.headers.etag },
      body: { enabled: false },
    });
    assert.equal(disable.status, 200, disable.text);
    assert.equal(disable.body.data.aggregate.expiresAt, '');
    assert.equal(
      db.prepare('SELECT expires_at FROM aggregates WHERE id = ?').get(id).expires_at,
      '',
      '停用不得把异常值固化为永久',
    );
  } finally {
    db.close();
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('直写库纯空白：公开入口 404 + no-store，序列化保留原值不折叠', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    await instance.login();
    const id = await seedRulesAggregate(instance, db, {
      slug: 'r1-t-exp-blank',
      resourceSlug: 'r1-t-exp-blank-resource',
    });
    db.prepare("UPDATE aggregates SET expires_at = '   ' WHERE id = ?").run(id);
    const blank = await publicFetch(instance, '/rules/proxy/r1-t-exp-blank.list');
    assert.equal(blank.status, 404, '纯空白必须按已到期');
    assert.equal(blank.headers.get('cache-control'), 'no-store');
    const managed = await instance.request(`/api/v1/aggregates/${id}`);
    assert.equal(managed.body.data.expiresAt, '   ');
  } finally {
    db.close();
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('直写库空串：MCP 公开端点 403 endpoint_disabled，管理序列化不显示永久', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    await instance.login();
    const created = await instance.request('/api/v1/mcp/aggregations', {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-EMPTY', slug: 'r1-t-exp-mcp-empty' },
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.aggregation.id;
    const tokenResponse = await instance.request(`/api/v1/mcp/aggregations/${id}/tokens`, {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-Empty-Token' },
    });
    assert.equal(tokenResponse.status, 201, tokenResponse.text);
    const token = tokenResponse.body.data.plaintext;

    db.prepare("UPDATE mcp_aggregations SET expires_at = '' WHERE id = ?").run(id);

    const response = await fetch(`${instance.baseUrl}/mcp/g/r1-t-exp-mcp-empty`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    const text = await response.text();
    assert.equal(response.status, 403, text);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(text, /endpoint_disabled/);

    // 管理序列化不得把空串折叠成 null（永久）；MCP 公开网关本就用原始行判定。
    const managed = await instance.request(`/api/v1/mcp/aggregations/${id}`);
    assert.equal(managed.status, 200, managed.text);
    assert.equal(managed.body.data.aggregation.expiresAt, '');

    // 仅启用（未提交新有效期）同样被拒绝。
    const enable = await instance.request(`/api/v1/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { enabled: true },
    });
    assert.equal(enable.status, 400, enable.text);
    assert.equal(enable.body.error.code, 'aggregation_expired');
  } finally {
    db.close();
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function createExpiredProfileAggregate(instance) {
  const token = 'R1-T-EXP-Write-Token-0001';
  const past = new Date(Date.now() - 60_000).toISOString();
  const created = await instance.request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'R1-T-EXP-写入',
      slug: 'r1-t-exp-write',
      kind: 'profile',
      config: {},
      accessToken: token,
      enabled: true,
      expiresAt: past,
    },
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.data.aggregate.enabled, false, '创建时已过期必须停用');
  assert.equal(created.body.data.aggregate.expiresAt, past);
  assert.ok(
    created.body.data.warnings.some((item) => item.includes('有效期已过')),
    JSON.stringify(created.body.data.warnings),
  );
  return { token, past, created, id: created.body.data.aggregate.id };
}

async function renewProfileAggregate(instance, { id, token }) {
  const future = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  const current = await instance.request(`/api/v1/aggregates/${id}`);
  const renewed = await instance.request(`/api/v1/aggregates/${id}`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: {
      name: 'R1-T-EXP-写入',
      enabled: true,
      expiresAt: future,
      config: {},
      accessToken: token,
    },
  });
  assert.equal(renewed.status, 200, renewed.text);
  assert.equal(renewed.body.data.aggregate.enabled, false, '续期不得自动恢复启用');
  assert.equal(renewed.body.data.aggregate.expiresAt, future);
  return { future, renewed };
}

test('写路径：创建过去时间强制停用；续期不自动启用；到期后启用被拒', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  try {
    await instance.login();
    const expired = await createExpiredProfileAggregate(instance);
    const expiredDetail = await instance.request(`/api/v1/aggregates/${expired.id}`);
    const enable = await instance.request(`/api/v1/aggregates/${expired.id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': expiredDetail.headers.etag },
      body: { enabled: true },
    });
    assert.equal(enable.status, 409, enable.text);
    assert.equal(enable.body.error.code, 'aggregate_expired');
    assert.equal(enable.body.error.message, '有效期已过，请先续期');
    const { future } = await renewProfileAggregate(instance, expired);
    const renewedDetail = await instance.request(`/api/v1/aggregates/${expired.id}`);
    const enabled = await instance.request(`/api/v1/aggregates/${expired.id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': renewedDetail.headers.etag },
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.data.aggregate.enabled, true);
    const keptDetail = await instance.request(`/api/v1/aggregates/${expired.id}`);
    const kept = await instance.request(`/api/v1/aggregates/${expired.id}`, {
      method: 'PUT',
      headers: { 'if-match': keptDetail.headers.etag },
      body: {
        name: 'R1-T-EXP-写入 2',
        enabled: true,
        config: {},
        accessToken: expired.token,
      },
    });
    assert.equal(kept.status, 200, kept.text);
    assert.equal(kept.body.data.aggregate.expiresAt, future);
  } finally {
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('MCP 写路径：创建过去时间停用；仅启用被拒；续期后手动启用', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  try {
    await instance.login();
    const past = new Date(Date.now() - 60_000).toISOString();
    const created = await instance.request('/api/v1/mcp/aggregations', {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-W', slug: 'r1-t-exp-mcp-w', enabled: true, expiresAt: past },
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.data.aggregation.enabled, false);
    assert.equal(created.body.data.aggregation.expiresAt, past);
    const id = created.body.data.aggregation.id;

    const enable = await instance.request(`/api/v1/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { enabled: true },
    });
    assert.equal(enable.status, 400, enable.text);
    assert.equal(enable.body.error.code, 'aggregation_expired');

    const future = new Date(Date.now() + 90 * 24 * 3600_000).toISOString();
    const renewed = await instance.request(`/api/v1/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { name: 'R1-T-EXP-MCP-W', enabled: true, expiresAt: future },
    });
    assert.equal(renewed.status, 200, renewed.text);
    assert.equal(renewed.body.data.aggregation.enabled, false);
    assert.equal(renewed.body.data.aggregation.expiresAt, future);

    const enabled = await instance.request(`/api/v1/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.data.aggregation.enabled, true);
  } finally {
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('启动兜底：重启后已到期聚合为关，审计可识别为 expiry', async () => {
  const dataDir = tempDataDir();
  const past = new Date(Date.now() - 60_000).toISOString();
  let first = null;
  let second = null;
  try {
    first = await startSyntheticInstance({ dataDir, cleanup: false });
    const db = new Database(first.dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    const aggregateId = insertAggregate(db, {
      slug: 'r1-t-exp-boot',
      kind: 'profile',
      accessToken: 'R1-T-EXP-Boot-Token',
      enabled: true,
      expiresAt: past,
    });
    const mcpId = insertMcpAggregation(db, {
      slug: 'r1-t-exp-boot-mcp',
      enabled: true,
      expiresAt: past,
    });
    db.close();
    await first.dispose();
    first = null;

    second = await startSyntheticInstance({ dataDir, cleanup: false });
    const verify = new Database(second.dbPath, { readOnly: true });
    verify.exec('PRAGMA busy_timeout = 5000');
    try {
      const aggregate = verify
        .prepare('SELECT enabled FROM aggregates WHERE id = ?')
        .get(aggregateId);
      const mcp = verify.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(mcpId);
      assert.equal(Number(aggregate.enabled), 0);
      assert.equal(Number(mcp.enabled), 0);
      const audit = verify
        .prepare(
          "SELECT detail FROM audit_logs WHERE action = 'aggregate.expire' AND target_id = ?",
        )
        .get(aggregateId);
      assert.ok(audit, '应有 aggregate.expire 审计');
      const detail = JSON.parse(audit.detail);
      assert.equal(detail.source, 'expiry');
      const mcpAudit = verify
        .prepare(
          "SELECT detail FROM audit_logs WHERE action = 'mcp.aggregation_expire' AND target_id = ?",
        )
        .get(mcpId);
      assert.ok(mcpAudit, '应有 mcp.aggregation_expire 审计');
      assert.equal(JSON.parse(mcpAudit.detail).source, 'expiry');
    } finally {
      verify.close();
    }
  } finally {
    if (first) await first.dispose();
    if (second) await second.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('兜底扫描幂等：重复执行不重复写审计', () => {
  const id = insertAggregate(processDb, {
    slug: 'r1-t-exp-sweep',
    kind: 'profile',
    accessToken: 'R1-T-EXP-Sweep-Token',
    enabled: true,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  const first = sweepAggregateExpiry(Date.now());
  assert.equal(first >= 1, true);
  const second = sweepAggregateExpiry(Date.now());
  assert.equal(second, 0);
  const count = processDb
    .prepare(
      "SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'aggregate.expire' AND target_id = ?",
    )
    .get(id).count;
  assert.equal(Number(count), 1);
});

test('兜底扫描：MCP 聚合改写成功才调用关闭在途流 hook，普通聚合不调用', () => {
  const past = new Date(Date.now() - 1000).toISOString();
  const mcpId = insertMcpAggregation(processDb, {
    slug: 'r1-t-exp-hook-mcp',
    enabled: true,
    expiresAt: past,
  });
  insertAggregate(processDb, {
    slug: 'r1-t-exp-hook-agg',
    kind: 'profile',
    accessToken: 'R1-T-EXP-Hook-Token',
    enabled: true,
    expiresAt: past,
  });
  const calls = [];
  const changed = sweepAggregateExpiry(Date.now(), {
    onMcpAggregationExpired: (id) => calls.push(id),
  });
  assert.equal(changed >= 2, true);
  assert.deepEqual(calls, [mcpId], '只在 MCP 聚合条件 UPDATE 成功（changes=1）后调用');
  // 幂等：已停用后再次扫描不应重复关闭/调用。
  const again = [];
  sweepAggregateExpiry(Date.now(), { onMcpAggregationExpired: (id) => again.push(id) });
  assert.deepEqual(again, []);
});

test('兜底审计不回显异常到期原文（detail.expiresAt=invalid）', () => {
  // 非法 ISO 与空串都必须被兜底停用；审计到期值统一记 invalid、不回显原文。
  const ids = ['not-a-date-value', ''].map((expiresAt, index) =>
    insertAggregate(processDb, {
      slug: `r1-t-exp-audit-invalid-${index}`,
      kind: 'profile',
      accessToken: 'R1-T-EXP-Audit-Token',
      enabled: true,
      expiresAt,
    }),
  );
  sweepAggregateExpiry(Date.now());
  for (const id of ids) {
    const audit = processDb
      .prepare(
        "SELECT detail FROM audit_logs WHERE action = 'aggregate.expire' AND target_id = ? ORDER BY id DESC",
      )
      .get(id);
    assert.ok(audit, `聚合 ${id} 应有 aggregate.expire 审计`);
    assert.equal(JSON.parse(audit.detail).expiresAt, 'invalid');
    assert.equal(
      Number(processDb.prepare('SELECT enabled FROM aggregates WHERE id = ?').get(id).enabled),
      0,
      '空串/非法值都必须被兜底停用',
    );
  }
});

test('到期字段：updateAggregateRow 缺 expiresAt 时保留库内值，null 才清空', () => {
  const future = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  const id = insertAggregate(processDb, {
    slug: 'r1-t-exp-db-keep',
    kind: 'profile',
    accessToken: 'R1-T-EXP-Db-Token',
    enabled: true,
    expiresAt: future,
  });
  const row = processDb.prepare('SELECT * FROM aggregates WHERE id = ?').get(id);
  const value = {
    slug: row.slug,
    name: 'R1-T-EXP-数据库保留',
    kind: row.kind,
    collection: row.collection,
    ruleIds: JSON.parse(row.rule_ids),
    rulePolicies: JSON.parse(row.rule_policies),
    options: JSON.parse(row.options),
    config: JSON.parse(row.config),
    accessToken: row.access_token,
    enabled: false,
    hidden: false,
  };
  const readExpiry = () =>
    processDb.prepare('SELECT expires_at FROM aggregates WHERE id = ?').get(id).expires_at;

  updateAggregateRow(id, value, new Date().toISOString());
  assert.equal(readExpiry(), future, '缺字段不得把到期清成 NULL（永久）');

  updateAggregateRow(id, { ...value, expiresAt: future }, new Date().toISOString());
  assert.equal(readExpiry(), future);

  updateAggregateRow(id, { ...value, expiresAt: null }, new Date().toISOString());
  assert.equal(readExpiry(), null, '显式 null 仍表示清空为永久');
});

const KEEP_PROFILE_CONFIG = Object.freeze({
  subscriptions: [],
  rules: [],
  groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
  final: 'DIRECT',
});

async function openKeepExpiryInstance() {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  await instance.login();
  return { dataDir, instance };
}

async function createKeepExpiryAggregate(instance) {
  const future = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  const token = 'R1-T-EXP-Keep-Token';
  const created = await instance.request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'R1-T-EXP-保留',
      slug: 'r1-t-exp-keep',
      kind: 'profile',
      config: {},
      accessToken: token,
      enabled: true,
      expiresAt: future,
    },
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.data.aggregate.expiresAt, future);
  return {
    id: created.body.data.aggregate.id,
    revision: created.body.data.aggregate.revision,
    future,
    token,
  };
}

async function updateKeepExpiryAggregate(instance, { id, token }) {
  const current = await instance.request(`/api/v1/aggregates/${id}`);
  const updated = await instance.request(`/api/v1/aggregates/${id}`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: {
      name: 'R1-T-EXP-保留 2',
      accessToken: token,
      config: KEEP_PROFILE_CONFIG,
    },
  });
  assert.equal(updated.status, 200, updated.text);
  return updated;
}

test('到期字段：启停与更新不清空有效期', async () => {
  const { dataDir, instance } = await openKeepExpiryInstance();
  try {
    const seeded = await createKeepExpiryAggregate(instance);
    const seededDetail = await instance.request(`/api/v1/aggregates/${seeded.id}`);
    const disabled = await instance.request(`/api/v1/aggregates/${seeded.id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': seededDetail.headers.etag },
      body: { enabled: false },
    });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(disabled.body.data.aggregate.expiresAt, seeded.future, '停用不得清空到期');
    const enabled = await instance.request(`/api/v1/aggregates/${seeded.id}/enabled`, {
      method: 'PUT',
      headers: { 'if-match': disabled.headers.etag },
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.data.aggregate.expiresAt, seeded.future, '启用不得清空到期');
    const updated = await updateKeepExpiryAggregate(instance, seeded);
    assert.equal(updated.body.data.aggregate.expiresAt, seeded.future, '更新不得清空到期');
  } finally {
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('到期字段：版本恢复不清空有效期', async () => {
  const { dataDir, instance } = await openKeepExpiryInstance();
  try {
    const seeded = await createKeepExpiryAggregate(instance);
    const updated = await updateKeepExpiryAggregate(instance, seeded);
    assert.equal(updated.body.data.aggregate.expiresAt, seeded.future);
    const versions = await instance.request(`/api/v1/aggregates/${seeded.id}/profile/versions`);
    assert.equal(versions.status, 200, versions.text);
    assert.equal(versions.body.pagination.total >= 2, true, versions.text);
    const oldest = versions.body.data[1];
    const restored = await instance.request(
      `/api/v1/aggregates/${seeded.id}/profile/versions/${oldest.id}/actions/restore`,
      { method: 'POST', headers: { 'if-match': updated.headers.etag }, body: {} },
    );
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.data.aggregate.expiresAt, seeded.future, '版本恢复不得清空到期');
  } finally {
    await instance.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
