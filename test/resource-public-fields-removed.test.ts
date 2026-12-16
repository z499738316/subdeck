// AC-02 资源侧对外输出清理：资源 API/指南/AI 工具不再返回公开路径/访问密钥；
// 提交 accessToken 被忽略且库内为空；资源停用仍让聚合跳过。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

const REMOVED_FIELDS = new Set(['publicPath', 'accessToken', 'hasAccessToken', 'maskedUrl']);
const SECRET_ONE = 'r3-resource-secret-one';
const SECRET_TWO = 'r3-resource-secret-two';

type BaseInstance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type InstanceRequestOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type SyntheticInstance = Omit<BaseInstance, 'request'> & {
  request: (
    pathname: string,
    options?: InstanceRequestOptions,
  ) => ReturnType<BaseInstance['request']>;
};

let instance: SyntheticInstance;

function findForbidden(value: unknown, path = '$', hits: string[] = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findForbidden(item, `${path}[${index}]`, hits));
    return hits;
  }
  if (!value || typeof value !== 'object') return hits;
  for (const [key, item] of Object.entries(value)) {
    if (REMOVED_FIELDS.has(key)) hits.push(`${path}.${key}`);
    findForbidden(item, `${path}.${key}`, hits);
  }
  return hits;
}

function assertNoForbidden(value: unknown, label: string) {
  assert.deepEqual(findForbidden(value), [], `${label} 不得包含资源公开字段`);
}

function assertNoSecretText(text: string, label: string) {
  for (const secret of [SECRET_ONE, SECRET_TWO]) {
    assert.ok(!text.includes(secret), `${label} 不得回显 token`);
  }
}

function openReadOnly(path: string) {
  const database = new Database(path, { readOnly: true });
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

async function createResource(body: Record<string, unknown>) {
  const result = await instance.request('/api/v1/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.data.resource;
}

/** 3.0 资源表不再有 access_token 列：公开 token 不是“被忽略”，而是契约不存在。 */
function resourceHasAccessTokenColumn() {
  const database = openReadOnly(instance.dbPath);
  try {
    return database
      .prepare('PRAGMA table_info(resources)')
      .all()
      .some((column) => column.name === 'access_token');
  } finally {
    database.close();
  }
}

async function createRulesResource(
  name: string,
  marker: string,
  extra: Record<string, unknown> = {},
) {
  return createResource({
    name,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: `DOMAIN-SUFFIX,${marker}.example,PROXY\n`,
    ...extra,
  });
}

test.before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-resource-public-'));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  instance = await startSyntheticInstance({ preload: false, dataDir });
  await instance.login();
});

test.after(async () => {
  try {
    if (instance) await instance.dispose();
  } finally {
    if (instance?.dataDir) fs.rmSync(instance.dataDir, { recursive: true, force: true });
  }
});

test('资源列表/详情/新建/更新/复制：递归无公开字段，token 字段被契约拒绝且无该列', async () => {
  const rejected = await instance.request('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '公开字段清理资源',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,public-fields.example,PROXY\n',
      accessToken: SECRET_ONE,
    },
  });
  assert.equal(rejected.status, 422, rejected.text);
  assert.match(JSON.stringify(rejected.body.error.fieldErrors), /body\.accessToken/);

  const created = await createResource({
    name: '公开字段清理资源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,public-fields.example,PROXY\n',
  });
  assertNoForbidden(created, '新建资源');
  assertNoSecretText(JSON.stringify(created), '新建资源');
  assert.equal(resourceHasAccessTokenColumn(), false, '资源表无 access_token 列');
});

test('资源列表/详情/更新/复制/校验：递归无公开字段，token 字段被契约拒绝且无该列', async () => {
  const created = await createResource({
    name: '公开字段清理资源 2',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,public-fields-2.example,PROXY\n',
  });
  const list = await instance.request('/api/v1/resources');
  assert.equal(list.status, 200);
  assertNoForbidden(list.body, '资源列表');
  assertNoSecretText(list.text, '资源列表');

  const detail = await instance.request(`/api/v1/resources/${created.id}`);
  assert.equal(detail.status, 200);
  assertNoForbidden(detail.body, '资源详情');
  assertNoSecretText(detail.text, '资源详情');

  const tokenUpdate = await instance.request(`/api/v1/resources/${created.id}`, {
    method: 'PUT',
    headers: { 'if-match': detail.headers.etag },
    body: { name: created.name, accessToken: SECRET_TWO },
  });
  assert.equal(tokenUpdate.status, 422, tokenUpdate.text);

  const updated = await instance.request(`/api/v1/resources/${created.id}`, {
    method: 'PUT',
    headers: { 'if-match': detail.headers.etag },
    body: { name: created.name, content: 'DOMAIN-SUFFIX,public-fields-2.example,PROXY\n' },
  });
  assert.equal(updated.status, 200, updated.text);
  assertNoForbidden(updated.body, '资源更新');
  assertNoSecretText(updated.text, '资源更新');
  assert.equal(resourceHasAccessTokenColumn(), false, '更新也不存在 token 列');

  const duplicate = await instance.request(`/api/v1/resources/${created.id}/duplicate`, {
    method: 'POST',
  });
  assert.equal(duplicate.status, 201, duplicate.text);
  assertNoForbidden(duplicate.body, '资源复制');
  assertNoSecretText(duplicate.text, '资源复制');
  assert.equal(resourceHasAccessTokenColumn(), false, '复制资源仍无 token 列');

  const validation = await instance.request('/api/v1/resources/validation');
  assert.equal(validation.status, 200);
  assertNoForbidden(validation.body, '资源校验');
  assertNoSecretText(validation.text, '资源校验');
});

test('资源版本列表/diff/恢复：不包含公开路径/访问密钥', async () => {
  const created = await createRulesResource('版本公开字段资源', 'version-public');
  const current = await instance.request(`/api/v1/resources/${created.id}`);
  const updated = await instance.request(`/api/v1/resources/${created.id}`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: {
      name: created.name,
      content: 'DOMAIN-SUFFIX,version-public-2.example,PROXY\n',
    },
  });
  assert.equal(updated.status, 200, updated.text);

  const versions = await instance.request(`/api/v1/resources/${created.id}/versions?pageSize=50`);
  assert.equal(versions.status, 200, versions.text);
  assertNoForbidden(versions.body, '版本列表');
  assertNoSecretText(versions.text, '版本列表');
  assert.ok(versions.body.data.length >= 2);

  const [latest, first] = versions.body.data;
  const diff = await instance.request(
    `/api/v1/resources/${created.id}/versions/diff?from=${first.id}&to=${latest.id}`,
  );
  assert.equal(diff.status, 200, diff.text);
  assertNoForbidden(diff.body, '版本 diff');
  assertNoSecretText(diff.text, '版本 diff');

  const restoreDetail = await instance.request(`/api/v1/resources/${created.id}`);
  const restored = await instance.request(
    `/api/v1/resources/${created.id}/versions/${first.id}/actions/restore`,
    { method: 'POST', headers: { 'if-match': restoreDetail.headers.etag } },
  );
  assert.equal(restored.status, 200, restored.text);
  assertNoForbidden(restored.body, '版本恢复');
  assertNoSecretText(restored.text, '版本恢复');
  assert.equal(resourceHasAccessTokenColumn(), false);
});

test('AI list_resources：不返回资源公开路径/token', async () => {
  const resource = await createRulesResource('AI 工具资源', 'ai-tool-resource');
  const tokenResponse = await instance.request('/api/v1/mcp/tokens', {
    method: 'POST',
    body: { name: 'r3-public-fields', profile: 'full' },
  });
  assert.equal(tokenResponse.status, 201, tokenResponse.text);
  const token = tokenResponse.body.data.plaintext;

  const response = await fetch(`${instance.baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'list_resources', arguments: {} },
    }),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  const json = JSON.parse(text);
  assert.equal(json.result.isError, false, text);
  const payload = JSON.parse(json.result.content[0].text);
  assert.equal(payload.ok, true);
  const listed = payload.resources.find((item: { id: number }) => item.id === resource.id);
  assert.ok(listed, 'list_resources 应包含创建的资源');
  assert.equal(Object.hasOwn(listed, 'publicPath'), false);
  assert.equal(Object.hasOwn(listed, 'accessToken'), false);
  assertNoForbidden(payload, 'AI list_resources');
  assertNoSecretText(text, 'AI list_resources');
  assert.equal(Object.hasOwn(listed, 'slug'), true, 'slug 仅作内部标识仍可返回');
});

test('资源停用仍让规则聚合跳过该成员', async () => {
  const keep = await createRulesResource('聚合保留规则', 'aggregate-keep');
  const drop = await createRulesResource('聚合跳过规则', 'aggregate-drop');
  const aggregate = await instance.request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '资源停用聚合',
      slug: 'r3-resource-disabled-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [keep.id, drop.id],
    },
  });
  assert.equal(aggregate.status, 201, aggregate.text);
  const dropCurrent = await instance.request(`/api/v1/resources/${drop.id}`);
  const disabled = await instance.request(`/api/v1/resources/${drop.id}`, {
    method: 'PUT',
    headers: { 'if-match': dropCurrent.headers.etag },
    body: { name: drop.name, enabled: false },
  });
  assert.equal(disabled.status, 200, disabled.text);
  const published = await instance.request('/rules/proxy/r3-resource-disabled-agg', {
    auth: false,
  });
  assert.equal(published.status, 200, published.text);
  assert.ok(published.text.includes('aggregate-keep.example'));
  assert.ok(!published.text.includes('aggregate-drop.example'));
  assert.equal(published.headers['x-subdeck-skipped'], '1');
  // 旧 .list 后缀在 4.1 已统一 404，不能作为兼容别名继续发布。
  const legacy = await instance.request('/rules/proxy/r3-resource-disabled-agg.list', {
    auth: false,
  });
  assert.equal(legacy.status, 404, legacy.text);
  assert.equal(legacy.headers['cache-control'], 'no-store');
});
