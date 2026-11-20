import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-upstream-keys-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  findResourceById,
  insertResource,
} = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const {
  AI_UPSTREAM_KEY_MAX,
  AI_UPSTREAM_KEY_MAX_ATTEMPTS,
  UPSTREAM_KEY_COOLDOWNS,
  createUpstreamKey,
  deleteUpstreamKey,
  hasEnabledExtraKeys,
  listUpstreamKeys,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  resetUpstreamKeyState,
  selectUpstreamKeys,
  updateUpstreamKey,
} = await import('../src/modules/ai-gateway/upstream-keys.js');

const DEFAULT_KEY = 'sk-default-upstream-key-0001';
let sequence = 0;
let keyCounter = 0;

function makeModel(name = '多 key 模型') {
  sequence += 1;
  return insertResource({
    slug: `upstream-key-model-${sequence}`,
    name,
    kind: 'ai_model',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    content: '',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-test',
      auth: 'bearer',
      allowPrivate: false,
    },
    aiKeyCipher: encryptSecret(DEFAULT_KEY),
    enabled: true,
  });
}

function makeModelWithoutDefaultKey(name = '仅额外 key 模型') {
  const model = makeModel(name);
  db.prepare('UPDATE resources SET ai_key = ? WHERE id = ?').run('', model.id);
  return findResourceById(model.id);
}

function addKey(model, name, overrides = {}) {
  keyCounter += 1;
  return createUpstreamKey(model.id, {
    name,
    key: `sk-extra-key-${keyCounter}-0002`,
    weight: 10,
    ...overrides,
  });
}

test.beforeEach(() => {
  db.exec('DELETE FROM ai_upstream_keys');
  db.exec('DELETE FROM resources');
  resetUpstreamKeyState();
});

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('新增/列表：密钥加密落库，接口只返回掩码和前缀', () => {
  const model = makeModel();
  const created = addKey(model, '主备用');

  const raw = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
    .get(created.id);
  assert.ok(raw.key_cipher);
  assert.ok(!raw.key_cipher.includes('sk-extra-主备用'));
  assert.ok(raw.key_prefix.startsWith('sk-'));
  assert.ok(raw.key_prefix.includes('…'));

  const list = listUpstreamKeys(model.id);
  assert.equal(list.max, AI_UPSTREAM_KEY_MAX);
  assert.equal(list.strategy, 'rotate');
  assert.equal(list.count, 2);
  assert.equal(list.defaultKey.set, true);
  assert.equal(list.defaultKey.isDefault, true);
  assert.ok(list.defaultKey.mask.includes('…'));
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].name, '主备用');
  assert.equal(list.items[0].enabled, true);
  assert.equal(list.items[0].weight, 10);
  assert.ok(list.items[0].mask.includes('…'));

  const serialized = JSON.stringify(list);
  assert.ok(!serialized.includes(DEFAULT_KEY));
  assert.ok(!serialized.includes('sk-extra-主备用'));
  assert.ok(!serialized.includes(raw.key_cipher.split(':').pop()));

  // 没有额外 key 时，列表只返回默认 key，且 hasEnabledExtraKeys=false。
  assert.equal(hasEnabledExtraKeys(model.id), true);
  deleteUpstreamKey(model.id, created.id);
  assert.equal(hasEnabledExtraKeys(model.id), false);
  assert.equal(listUpstreamKeys(model.id).items.length, 0);
  assert.equal(listUpstreamKeys(model.id).count, 1);
});

test('上限 10 个（含默认 key），第 11 个拒绝；名称/密钥校验', () => {
  const model = makeModel();
  for (let index = 0; index < AI_UPSTREAM_KEY_MAX - 1; index += 1) {
    addKey(model, `key-${index}`);
  }
  assert.equal(listUpstreamKeys(model.id).count, AI_UPSTREAM_KEY_MAX);

  assert.throws(
    () => addKey(model, 'overflow'),
    (error) => error.status === 400 && error.extra?.code === 'too_many_upstream_keys'
  );

  assert.throws(
    () => createUpstreamKey(model.id, { name: '', key: 'sk-x' }),
    (error) => error.status === 400 && error.extra?.code === 'invalid_upstream_key'
  );
  assert.throws(
    () => createUpstreamKey(model.id, { name: '空白 key', key: 'sk has space' }),
    (error) => error.status === 400
  );
  assert.throws(
    () => createUpstreamKey(model.id, { name: '无 key' }),
    (error) => error.status === 400
  );
  assert.throws(
    () => createUpstreamKey(99999, { name: '不存在', key: 'sk-x' }),
    (error) => error.status === 404
  );
});

test('编辑：可改名称/权重/启停，留空 key 保留旧密钥；换 key 清除冷却', () => {
  const model = makeModel();
  const key = addKey(model, '待编辑');

  // 先制造一次冷却，验证换 key 后冷却/失败计数清零。
  const entries = selectUpstreamKeys(findResourceById(model.id));
  const target = entries.find((entry) => entry.id === key.id);
  markUpstreamKeyFailure(model.id, target, 401);
  const coolingRow = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
    .get(key.id);
  assert.ok(coolingRow.cooldown_until);
  assert.equal(coolingRow.last_error_code, '401');

  const updated = updateUpstreamKey(model.id, key.id, {
    name: '已改名',
    weight: 5,
    enabled: false,
  });
  assert.equal(updated.name, '已改名');
  assert.equal(updated.weight, 5);
  assert.equal(updated.enabled, false);

  // 禁用后不再参与选择。
  const afterDisable = selectUpstreamKeys(findResourceById(model.id));
  assert.ok(!afterDisable.some((entry) => entry.id === key.id));

  const newKey = 'sk-extra-replaced-0003';
  const replaced = updateUpstreamKey(model.id, key.id, {
    key: newKey,
    enabled: true,
    name: '换 key',
  });
  assert.equal(replaced.failureCount, 0);
  assert.equal(replaced.cooldownUntil, '');
  const rawAfter = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
    .get(key.id);
  assert.ok(!rawAfter.key_cipher.includes(newKey));
  assert.ok(rawAfter.key_prefix.includes('…'));
  assert.ok(hasEnabledExtraKeys(model.id));

  assert.throws(
    () => updateUpstreamKey(model.id, 99999, { name: '不存在' }),
    (error) => error.status === 404
  );
  assert.throws(
    () => updateUpstreamKey(model.id, key.id, { weight: 0 }),
    (error) => error.status === 400
  );
});

test('选择策略：rotate 连续请求首个 key 不同，first 固定默认 key，最多尝试 3 个', () => {
  const model = makeModel();
  addKey(model, 'A');
  addKey(model, 'B');
  addKey(model, 'C');
  addKey(model, 'D');
  const resource = findResourceById(model.id);

  const first = selectUpstreamKeys(resource);
  const second = selectUpstreamKeys(resource);
  const third = selectUpstreamKeys(resource);
  assert.notEqual(first[0].id, second[0].id);
  assert.notEqual(second[0].id, third[0].id);
  assert.equal(first.length, AI_UPSTREAM_KEY_MAX_ATTEMPTS);

  // first：默认 key 永远第一（存在且未冷却）。
  const firstPolicy = selectUpstreamKeys(
    findResourceById(model.id),
    { strategy: 'first' }
  );
  assert.equal(firstPolicy[0].id, 'default');
  assert.equal(firstPolicy.length, AI_UPSTREAM_KEY_MAX_ATTEMPTS);

  // 所有 key 都进入候选，但每次最多 3 个。
  const selected = new Set(first.map((entry) => entry.id));
  assert.ok(selected.has('default'));
});

test('冷却时长：401/403 300s、429 30s、5xx/超时 15s；全部冷却返回空', () => {
  const model = makeModel();
  const authKey = addKey(model, 'auth');
  const rateKey = addKey(model, 'rate');
  const serverKey = addKey(model, 'server');

  const started = Date.parse('2026-11-07T00:00:00Z');
  markUpstreamKeyFailure(model.id, { id: authKey.id }, 401, started);
  markUpstreamKeyFailure(model.id, { id: rateKey.id }, 429, started);
  markUpstreamKeyFailure(model.id, { id: serverKey.id }, 500, started);
  markUpstreamKeyFailure(model.id, { id: 'default', isDefault: true }, 0, started);

  const rowOf = (id) =>
    db
      .prepare('SELECT cooldown_until FROM ai_upstream_keys WHERE id = ?')
      .get(id);
  assert.equal(
    Date.parse(rowOf(authKey.id).cooldown_until) - started,
    UPSTREAM_KEY_COOLDOWNS.auth
  );
  assert.equal(
    Date.parse(rowOf(rateKey.id).cooldown_until) - started,
    UPSTREAM_KEY_COOLDOWNS.rateLimit
  );
  assert.equal(
    Date.parse(rowOf(serverKey.id).cooldown_until) - started,
    UPSTREAM_KEY_COOLDOWNS.unavailable
  );

  // 全部冷却：返回 []，由网关跳过该模型走既有故障转移。
  assert.deepEqual(
    selectUpstreamKeys(findResourceById(model.id), { now: started + 1 }),
    []
  );

  // 15s 后 5xx/超时 key 恢复，401/429 仍冷却。
  const after15 = selectUpstreamKeys(findResourceById(model.id), {
    now: started + UPSTREAM_KEY_COOLDOWNS.unavailable + 1,
    strategy: 'first',
  });
  assert.ok(after15.some((entry) => entry.id === serverKey.id));
  assert.ok(!after15.some((entry) => entry.id === authKey.id));
  assert.ok(!after15.some((entry) => entry.id === rateKey.id));

  // 300s 后全部恢复；成功会清除冷却。
  const after300 = selectUpstreamKeys(findResourceById(model.id), {
    now: started + UPSTREAM_KEY_COOLDOWNS.auth + 1,
    strategy: 'first',
  });
  assert.equal(after300.length, AI_UPSTREAM_KEY_MAX_ATTEMPTS);
  markUpstreamKeySuccess(model.id, { id: 'default', isDefault: true }, started);
  for (const key of [authKey, rateKey, serverKey]) {
    markUpstreamKeySuccess(model.id, { id: key.id }, started);
  }
  const recovered = listUpstreamKeys(model.id, started);
  assert.equal(recovered.defaultKey.cooling, false);
  assert.equal(recovered.items.every((item) => !item.cooling), true);
});

test('只有额外 key 没有默认 key 时也可用；禁用额外 key 后回落到默认路径', () => {
  const model = makeModelWithoutDefaultKey();
  assert.equal(listUpstreamKeys(model.id).defaultKey.set, false);
  assert.equal(hasEnabledExtraKeys(model.id), false);

  const key = addKey(model, '唯一 key');
  assert.equal(hasEnabledExtraKeys(model.id), true);
  const entries = selectUpstreamKeys(findResourceById(model.id));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, key.id);
  assert.equal(entries[0].isDefault, false);

  updateUpstreamKey(model.id, key.id, { enabled: false });
  assert.equal(hasEnabledExtraKeys(model.id), false);
  assert.deepEqual(selectUpstreamKeys(findResourceById(model.id)), []);
});
