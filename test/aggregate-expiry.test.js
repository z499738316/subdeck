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
const { db: processDb } = await import('../src/db.js');
const { isAggregateExpired, normalizeExpiryInput } =
  await import('../src/shared/aggregate-expiry.js');
const { startSyntheticInstance } = await import('./helpers/p2cd-instance.js');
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-expiry-test-'));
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
      row.expiresAt || null,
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
      row.expiresAt || null,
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

test('到期判定与输入归一：非法值 fail-closed，永久为空', () => {
  const now = Date.parse('2026-11-30T00:00:00.000Z');
  assert.equal(isAggregateExpired(null, now), false);
  assert.equal(isAggregateExpired(undefined, now), false);
  assert.equal(isAggregateExpired('', now), false);
  assert.equal(isAggregateExpired('2026-12-01T00:00:00.000Z', now), false);
  assert.equal(isAggregateExpired('2026-11-29T00:00:00.000Z', now), true);
  for (const bad of ['garbage', '2026-13-40T99:99:99Z', 'x'.repeat(200), 123, {}, []]) {
    assert.equal(isAggregateExpired(bad, now), true, String(bad));
  }
  assert.deepEqual(normalizeExpiryInput(null), { value: null, error: '' });
  assert.deepEqual(normalizeExpiryInput(''), { value: null, error: '' });
  assert.deepEqual(normalizeExpiryInput('2026-12-30T15:59:59.000Z'), {
    value: '2026-12-30T15:59:59.000Z',
    error: '',
  });
  assert.equal(normalizeExpiryInput('garbage').error, '有效期格式不正确');
  assert.equal(normalizeExpiryInput(123).error, '有效期格式不正确');
  assert.equal(normalizeExpiryInput(['x']).error, '有效期格式不正确');
});

test('公开入口到期后 404 + no-store；带旧 ETag 返回 404 而非 304', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  const db = new Database(instance.dbPath);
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
  const ruleResource = await instance.request('/api/resources', {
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
    ruleIds: [ruleResource.body.resource.id],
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
  try {
    await instance.login();
    const created = await instance.request('/api/mcp/aggregations', {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP', slug: 'r1-t-exp-mcp' },
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.aggregation.id;
    const tokenResponse = await instance.request(`/api/mcp/aggregations/${id}/tokens`, {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-Token' },
    });
    assert.equal(tokenResponse.status, 201, tokenResponse.text);
    const token = tokenResponse.body.token;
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

async function createExpiredProfileAggregate(instance) {
  const token = 'R1-T-EXP-Write-Token-0001';
  const past = new Date(Date.now() - 60_000).toISOString();
  const created = await instance.request('/api/aggregates', {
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
  assert.equal(created.body.aggregate.enabled, false, '创建时已过期必须停用');
  assert.equal(created.body.aggregate.expiresAt, past);
  assert.ok(
    created.body.warnings.some((item) => item.includes('有效期已过，请先续期')),
    JSON.stringify(created.body.warnings),
  );
  return { token, past, created, id: created.body.aggregate.id };
}

async function renewProfileAggregate(instance, { id, token, created }) {
  const future = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  const renewed = await instance.request(`/api/aggregates/${id}`, {
    method: 'PUT',
    body: {
      name: 'R1-T-EXP-写入',
      enabled: true,
      expiresAt: future,
      config: {},
      accessToken: token,
      revision: created.body.aggregate.revision,
    },
  });
  assert.equal(renewed.status, 200, renewed.text);
  assert.equal(renewed.body.aggregate.enabled, false, '续期不得自动恢复启用');
  assert.equal(renewed.body.aggregate.expiresAt, future);
  return { future, renewed };
}

test('写路径：创建过去时间强制停用；续期不自动启用；到期后启用被拒', async () => {
  const dataDir = tempDataDir();
  const instance = await startSyntheticInstance({ dataDir, cleanup: true });
  try {
    await instance.login();
    const expired = await createExpiredProfileAggregate(instance);
    const enable = await instance.request(`/api/aggregates/${expired.id}/enabled`, {
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(enable.status, 400, enable.text);
    assert.equal(enable.body.error.code, 'aggregate_expired');
    assert.equal(enable.body.error.message, '有效期已过，请先续期');
    const { future } = await renewProfileAggregate(instance, expired);
    const enabled = await instance.request(`/api/aggregates/${expired.id}/enabled`, {
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.aggregate.enabled, true);
    const kept = await instance.request(`/api/aggregates/${expired.id}`, {
      method: 'PUT',
      body: {
        name: 'R1-T-EXP-写入 2',
        enabled: true,
        config: {},
        accessToken: expired.token,
        revision: enabled.body.aggregate.revision,
      },
    });
    assert.equal(kept.status, 200, kept.text);
    assert.equal(kept.body.aggregate.expiresAt, future);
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
    const created = await instance.request('/api/mcp/aggregations', {
      method: 'POST',
      body: { name: 'R1-T-EXP-MCP-W', slug: 'r1-t-exp-mcp-w', enabled: true, expiresAt: past },
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.aggregation.enabled, false);
    assert.equal(created.body.aggregation.expiresAt, past);
    const id = created.body.aggregation.id;

    const enable = await instance.request(`/api/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { enabled: true },
    });
    assert.equal(enable.status, 400, enable.text);
    assert.equal(enable.body.error.code, 'aggregation_expired');

    const future = new Date(Date.now() + 90 * 24 * 3600_000).toISOString();
    const renewed = await instance.request(`/api/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { name: 'R1-T-EXP-MCP-W', enabled: true, expiresAt: future },
    });
    assert.equal(renewed.status, 200, renewed.text);
    assert.equal(renewed.body.aggregation.enabled, false);
    assert.equal(renewed.body.aggregation.expiresAt, future);

    const enabled = await instance.request(`/api/mcp/aggregations/${id}`, {
      method: 'PUT',
      body: { enabled: true },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.aggregation.enabled, true);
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
