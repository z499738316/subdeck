import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-substates-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  deleteSubscriptionState,
  isSubscriptionEnabled,
  listSubscriptionStates,
  renameSubscriptionState,
  setSubscriptionEnabled,
} = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('订阅默认启用，状态表初始为空', () => {
  assert.equal(isSubscriptionEnabled('missing'), true);
  assert.deepEqual([...listSubscriptionStates()], []);
});

test('停用和启用会持久化到状态表', () => {
  setSubscriptionEnabled('sub-a', false);
  assert.equal(isSubscriptionEnabled('sub-a'), false);
  assert.deepEqual([...listSubscriptionStates()], [['sub-a', false]]);

  setSubscriptionEnabled('sub-a', true);
  assert.equal(isSubscriptionEnabled('sub-a'), true);
  assert.deepEqual([...listSubscriptionStates()], [['sub-a', true]]);
});

test('重命名订阅时迁移启停状态', () => {
  setSubscriptionEnabled('old-name', false);
  renameSubscriptionState('old-name', 'new-name');
  assert.equal(isSubscriptionEnabled('old-name'), true);
  assert.equal(isSubscriptionEnabled('new-name'), false);
});

test('删除订阅时清理启停状态', () => {
  setSubscriptionEnabled('gone', false);
  deleteSubscriptionState('gone');
  assert.equal(isSubscriptionEnabled('gone'), true);
});
