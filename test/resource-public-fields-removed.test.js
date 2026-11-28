// AC-02 资源侧对外输出清理：资源 API/指南/AI 工具不再返回公开路径/访问密钥；
// 提交 accessToken 被忽略且库内为空；资源停用仍让聚合跳过。
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

const REMOVED_FIELDS = new Set(['publicPath', 'accessToken', 'hasAccessToken', 'maskedUrl']);
const SECRET_ONE = 'r3-resource-secret-one';
const SECRET_TWO = 'r3-resource-secret-two';

let instance = null;

function findForbidden(value, path = '$', hits = []) {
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

function assertNoForbidden(value, label) {
  assert.deepEqual(findForbidden(value), [], `${label} 不得包含资源公开字段`);
}

function assertNoSecretText(text, label) {
  for (const secret of [SECRET_ONE, SECRET_TWO]) {
    assert.ok(!text.includes(secret), `${label} 不得回显 token`);
  }
}

function openReadOnly(path) {
  const database = new Database(path, { readOnly: true });
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

async function createResource(body) {
  const result = await instance.request('/api/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.resource;
}

async function readToken(resourceId) {
  const database = openReadOnly(instance.dbPath);
  try {
    return database.prepare('SELECT access_token FROM resources WHERE id = ?').get(resourceId)
      .access_token;
  } finally {
    database.close();
  }
}

async function createRulesResource(name, marker, extra = {}) {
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
  instance = await startSyntheticInstance({ preload: false });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
});

test('资源列表/详情/新建/更新/复制：递归无公开字段，提交 token 被忽略且库内为空', async () => {
  const created = await createResource({
    name: '公开字段清理资源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,public-fields.example,PROXY\n',
    accessToken: SECRET_ONE,
  });
  assertNoForbidden(created, '新建资源');
  assertNoSecretText(JSON.stringify(created), '新建资源');
  assert.equal(await readToken(created.id), null, '资源 token 库内为空');

  const list = await instance.request('/api/resources');
  assert.equal(list.status, 200);
  assertNoForbidden(list.body, '资源列表');
  assertNoSecretText(list.text, '资源列表');

  const detail = await instance.request(`/api/resources/${created.id}`);
  assert.equal(detail.status, 200);
  assertNoForbidden(detail.body, '资源详情');
  assertNoSecretText(detail.text, '资源详情');

  const updated = await instance.request(`/api/resources/${created.id}`, {
    method: 'PUT',
    body: { revision: created.revision, accessToken: SECRET_TWO },
  });
  assert.equal(updated.status, 200, updated.text);
  assertNoForbidden(updated.body, '资源更新');
  assertNoSecretText(updated.text, '资源更新');
  assert.equal(await readToken(created.id), null, '更新提交 token 不写库');

  const duplicate = await instance.request(`/api/resources/${created.id}/duplicate`, {
    method: 'POST',
  });
  assert.equal(duplicate.status, 201, duplicate.text);
  assertNoForbidden(duplicate.body, '资源复制');
  assertNoSecretText(duplicate.text, '资源复制');
  assert.equal(await readToken(duplicate.body.resource.id), null, '复制资源 token 为空');

  const validation = await instance.request('/api/resources/validation');
  assert.equal(validation.status, 200);
  assertNoForbidden(validation.body, '资源校验');
  assertNoSecretText(validation.text, '资源校验');
});

test('资源版本列表/diff/恢复：不包含公开路径/访问密钥', async () => {
  const created = await createRulesResource('版本公开字段资源', 'version-public', {
    accessToken: SECRET_ONE,
  });
  const updated = await instance.request(`/api/resources/${created.id}`, {
    method: 'PUT',
    body: {
      revision: created.revision,
      content: 'DOMAIN-SUFFIX,version-public-2.example,PROXY\n',
      accessToken: SECRET_TWO,
    },
  });
  assert.equal(updated.status, 200, updated.text);

  const versions = await instance.request(`/api/resources/${created.id}/versions?pageSize=50`);
  assert.equal(versions.status, 200, versions.text);
  assertNoForbidden(versions.body, '版本列表');
  assertNoSecretText(versions.text, '版本列表');
  assert.ok(versions.body.items.length >= 2);

  const [latest, first] = versions.body.items;
  const diff = await instance.request(
    `/api/resources/${created.id}/versions/diff?from=${first.id}&to=${latest.id}`,
  );
  assert.equal(diff.status, 200, diff.text);
  assertNoForbidden(diff.body, '版本 diff');
  assertNoSecretText(diff.text, '版本 diff');

  const restored = await instance.request(
    `/api/resources/${created.id}/versions/${first.id}/restore`,
    { method: 'POST', body: { revision: updated.body.resource.revision } },
  );
  assert.equal(restored.status, 200, restored.text);
  assertNoForbidden(restored.body, '版本恢复');
  assertNoSecretText(restored.text, '版本恢复');
  assert.equal(await readToken(created.id), null);
});

test('客户端指南：资源 available=false、无路径/token，复制资源 400', async () => {
  const rules = await createRulesResource('指南资源', 'guide-resource', {
    accessToken: SECRET_ONE,
  });
  const raw = await createResource({
    name: '指南 raw 资源',
    kind: 'raw',
    content: 'guide raw\n',
    accessToken: SECRET_TWO,
  });
  for (const [resource, label] of [
    [rules, 'rules'],
    [raw, 'raw'],
  ]) {
    const guide = await instance.request(`/api/clients/guide?type=resource&id=${resource.id}`);
    assert.equal(guide.status, 200, guide.text);
    assert.equal(guide.body.guide.available, false, label);
    assert.equal(guide.body.guide.publicPath, '', label);
    assert.equal(guide.body.guide.maskedUrl, '', label);
    assert.equal(guide.body.guide.snippetMasked, '', label);
    assert.equal(guide.body.guide.hasAccessToken, false, label);
    assert.match(guide.body.guide.notice, /资源不直接发布/, label);
    assertNoSecretText(guide.text, `资源指南 ${label}`);

    const copy = await instance.request('/api/clients/guide/copy', {
      method: 'POST',
      body: { type: 'resource', id: resource.id, kind: 'link' },
    });
    assert.equal(copy.status, 400, `${label}: ${copy.text}`);
    assert.equal(copy.body.error.message, '资源不直接发布，请在聚合中创建。', label);
    assertNoSecretText(copy.text, `资源复制 ${label}`);
  }
});

test('AI list_resources：不返回资源公开路径/token', async () => {
  const resource = await createRulesResource('AI 工具资源', 'ai-tool-resource', {
    accessToken: SECRET_ONE,
  });
  const tokenResponse = await instance.request('/api/mcp/tokens', {
    method: 'POST',
    body: { name: 'r3-public-fields', profile: 'full' },
  });
  assert.equal(tokenResponse.status, 201, tokenResponse.text);
  const token = tokenResponse.body.plaintext;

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
  const listed = payload.resources.find((item) => item.id === resource.id);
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
  const aggregate = await instance.request('/api/aggregates', {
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
  const disabled = await instance.request(`/api/resources/${drop.id}`, {
    method: 'PUT',
    body: { enabled: false, revision: drop.revision },
  });
  assert.equal(disabled.status, 200, disabled.text);
  const published = await instance.request('/rules/proxy/r3-resource-disabled-agg.list', {
    auth: false,
  });
  assert.equal(published.status, 200, published.text);
  assert.ok(published.text.includes('aggregate-keep.example'));
  assert.ok(!published.text.includes('aggregate-drop.example'));
  assert.equal(published.headers['x-subdeck-skipped'], '1');
});
