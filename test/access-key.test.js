import assert from 'node:assert/strict';
import test from 'node:test';

import { hasStoredAccessToken, subscriptionAccessKeyView } from '../public/js/access-key.js';

test('hasStoredAccessToken：读取接口只返回 hasAccessToken 与掩码时仍视为已启用', () => {
  assert.equal(
    hasStoredAccessToken({ hasAccessToken: true, accessTokenMask: 'pipe…c123' }),
    true
  );
  assert.equal(hasStoredAccessToken({ hasAccessToken: true }), true);
});

test('hasStoredAccessToken：兼容 accessToken 明文形态与无密钥形态', () => {
  assert.equal(hasStoredAccessToken({ accessToken: 'resource-token-123' }), true);
  assert.equal(hasStoredAccessToken({ hasAccessToken: false, accessToken: '' }), false);
  assert.equal(hasStoredAccessToken({ accessToken: '   ' }), false);
  assert.equal(hasStoredAccessToken({}), false);
});

test('hasStoredAccessToken：空对象与非对象输入按未设置处理', () => {
  assert.equal(hasStoredAccessToken(null), false);
  assert.equal(hasStoredAccessToken(undefined), false);
  assert.equal(hasStoredAccessToken('hasAccessToken=true'), false);
  assert.equal(hasStoredAccessToken(1), false);
});

test('subscriptionAccessKeyView：只有 hasAccessToken 与掩码时默认勾选、可留空保持', () => {
  assert.deepEqual(
    subscriptionAccessKeyView({ hasAccessToken: true, accessTokenMask: 'pipe…c123' }),
    {
      saved: true,
      checked: true,
      inputDisabled: false,
      statusText: '已启用访问密钥',
      placeholder: '已保存 pipe…c123，留空保持不变',
      showClear: true,
    }
  );
  const noMask = subscriptionAccessKeyView({ hasAccessToken: true });
  assert.equal(noMask.checked, true);
  assert.equal(noMask.inputDisabled, false);
  assert.equal(noMask.placeholder, '已保存 ****，留空保持不变');
});

test('subscriptionAccessKeyView：无密钥时默认关闭且不自动生成', () => {
  assert.deepEqual(subscriptionAccessKeyView(null), {
    saved: false,
    checked: false,
    inputDisabled: true,
    statusText: '未启用',
    placeholder: '6–128 个字符，留空表示不启用',
    showClear: false,
  });
  assert.equal(subscriptionAccessKeyView({ hasAccessToken: false }).checked, false);
});
