/*
 * P1a 1a 上游密钥有序列表（01 §3.4 / AC-1a-06）：
 * - ai_upstream_keys 是唯一密钥列表；原默认密钥迁移为第一行；
 * - sort ASC, id ASC 取第一个启用；最多尝试 3 个；冷却跳过；
 * - 启停/增删改/排序；上限 10；最后一个启用密钥保护；无默认/权重/策略。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-upstream-keys-test-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource } = await import('../src/db.js');
const { encryptSecret, decryptSecret } = await import('../src/infra/crypto.js');
const {
  AI_UPSTREAM_KEY_MAX,
  AI_UPSTREAM_KEY_MAX_ATTEMPTS,
  createUpstreamKey,
  deleteUpstreamKey,
  hasEnabledKey,
  listUpstreamKeys,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  orderUpstreamKeys,
  resetUpstreamKeyState,
  selectUpstreamKeys,
  updateUpstreamKey,
} = await import('../src/modules/ai-gateway/upstream-keys.js');
const { migrateAiUpstreamKeys } = await import('../src/db/migrations/ai-upstream-keys.js');

let sequence = 0;
let keyCounter = 0;

function makeModel({ withKey = true, name = '有序密钥模型' } = {}) {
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
      auth: 'auto',
    },
    ...(withKey ? { aiKeyCipher: encryptSecret(`sk-default-${sequence}-0001`) } : {}),
    enabled: true,
  });
}

function addKey(model, name, overrides = {}) {
  keyCounter += 1;
  return createUpstreamKey(model.id, {
    name,
    key: `sk-extra-key-${keyCounter}-0002`,
    ...overrides,
  });
}

function expectHttpError(fn, status, label) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.status, status, label);
    return error;
  }
  assert.fail(`${label} 未抛错`);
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

test('新资源提交的密钥同步为第一行：加密落库、列表只返回掩码、无默认/权重/策略', () => {
  const model = makeModel();
  const list = listUpstreamKeys(model.id);
  assert.equal(list.max, AI_UPSTREAM_KEY_MAX);
  assert.equal(list.count, 1);
  assert.equal(list.enabledCount, 1);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].name, '密钥 1');
  assert.equal(list.items[0].enabled, true);
  assert.equal(list.items[0].sort, 0);
  assert.equal(list.defaultKey, undefined);
  assert.equal(list.strategy, undefined);
  assert.equal(list.items[0].weight, undefined);
  assert.ok(list.items[0].mask.includes('…'));
  const raw = db.prepare('SELECT * FROM ai_upstream_keys WHERE id = ?').get(list.items[0].id);
  assert.ok(raw.key_cipher);
  assert.ok(!raw.key_cipher.includes('sk-default'));
  assert.ok(decryptSecret(raw.key_cipher).startsWith('sk-default'));
});

test('新增追加到末尾；上限 10；超出拒绝', () => {
  const model = makeModel();
  const first = addKey(model, 'a');
  const second = addKey(model, 'b');
  assert.deepEqual([first.sort, second.sort], [1, 2]);
  for (let index = 3; index <= AI_UPSTREAM_KEY_MAX - 1; index += 1) addKey(model, `k${index}`);
  assert.equal(listUpstreamKeys(model.id).count, AI_UPSTREAM_KEY_MAX);
  expectHttpError(() => addKey(model, 'over'), 400, '超过上限');
});

test('选择顺序：sort ASC, id ASC 第一个启用优先；停用跳过；最多 3 个', () => {
  const model = makeModel();
  const a = addKey(model, 'a');
  const b = addKey(model, 'b');
  const c = addKey(model, 'c');
  const d = addKey(model, 'd');
  let entries = selectUpstreamKeys(model);
  assert.equal(entries.length, AI_UPSTREAM_KEY_MAX_ATTEMPTS);
  assert.deepEqual(
    entries.map((item) => item.id),
    [listUpstreamKeys(model.id).items[0].id, a.id, b.id],
  );
  assert.equal(entries[0].name, listUpstreamKeys(model.id).items[0].name);
  assert.equal(entries[1].name, a.name);
  updateUpstreamKey(model.id, listUpstreamKeys(model.id).items[0].id, { enabled: false });
  entries = selectUpstreamKeys(model);
  assert.equal(entries[0].id, a.id);
  assert.equal(entries.length, 3);
  void c;
  void d;
});

test('冷却中的密钥跳过；全部冷却返回空；成功清理冷却', () => {
  const model = makeModel();
  let list = listUpstreamKeys(model.id);
  const firstId = list.items[0].id;
  markUpstreamKeyFailure(model.id, { id: firstId }, 401);
  list = listUpstreamKeys(model.id);
  assert.equal(list.items[0].cooling, true);
  assert.equal(selectUpstreamKeys(model).some((item) => item.id === firstId), false);
  markUpstreamKeySuccess(model.id, { id: firstId });
  assert.equal(selectUpstreamKeys(model)[0].id, firstId);
  const only = makeModel({ withKey: true });
  db.prepare('DELETE FROM ai_upstream_keys WHERE resource_id = ? AND id <> ?').run(
    only.id,
    listUpstreamKeys(only.id).items[0].id,
  );
  const onlyId = listUpstreamKeys(only.id).items[0].id;
  markUpstreamKeyFailure(only.id, { id: onlyId }, 429);
  assert.deepEqual(selectUpstreamKeys(only), []);
});

test('最后一个启用密钥禁止禁用/删除；可先新增再禁用', () => {
  const model = makeModel();
  const firstId = listUpstreamKeys(model.id).items[0].id;
  expectHttpError(
    () => updateUpstreamKey(model.id, firstId, { enabled: false }),
    400,
    '最后一个启用禁用',
  );
  expectHttpError(() => deleteUpstreamKey(model.id, firstId), 400, '最后一个启用删除');
  addKey(model, '备用');
  updateUpstreamKey(model.id, firstId, { enabled: false });
  assert.equal(listUpstreamKeys(model.id).enabledCount, 1);
  deleteUpstreamKey(model.id, firstId);
  assert.equal(listUpstreamKeys(model.id).count, 1);
  assert.equal(hasEnabledKey(model.id), true);
});

test('排序覆盖全部密钥：写 sort=0..n-1；缺项/重复/外资源拒绝', () => {
  const model = makeModel();
  const a = addKey(model, 'a');
  addKey(model, 'b');
  const ids = listUpstreamKeys(model.id).items.map((item) => item.id);
  const reversed = [...ids].reverse();
  const ordered = orderUpstreamKeys(model.id, reversed);
  assert.deepEqual(
    ordered.items.map((item) => item.id),
    reversed,
  );
  assert.deepEqual(
    ordered.items.map((item) => item.sort),
    [0, 1, 2],
  );
  expectHttpError(() => orderUpstreamKeys(model.id, [ids[0]]), 400, '缺项');
  expectHttpError(() => orderUpstreamKeys(model.id, [...ids, ids[0]]), 400, '重复');
  expectHttpError(() => orderUpstreamKeys(model.id, [...ids, a.id + 9999]), 404, '未知 id');
});

test('迁移：旧 ai_key 变成第一行（密钥 1），额外密钥顺延；幂等且保留 ai_key', () => {
  const model = makeModel({ withKey: false });
  const defaultCipher = encryptSecret('sk-legacy-default-0001');
  db.prepare('UPDATE resources SET ai_key = ? WHERE id = ?').run(defaultCipher, model.id);
  const extra = addKey(model, '额外');
  assert.equal(extra.sort, 0);
  migrateAiUpstreamKeys();
  let list = listUpstreamKeys(model.id);
  assert.equal(list.count, 2);
  assert.equal(list.items[0].name, '密钥 1');
  assert.equal(list.items[0].sort, 0);
  assert.equal(list.items[1].name, '额外');
  assert.equal(list.items[1].sort, 1);
  migrateAiUpstreamKeys();
  list = listUpstreamKeys(model.id);
  assert.equal(list.count, 2, '重复启动不重复插入');
  const row = db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(model.id);
  assert.equal(row.ai_key, defaultCipher, 'ai_key 保留供回滚读取');
});
