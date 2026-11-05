import assert from 'node:assert/strict';
import test from 'node:test';

const { AUTH_VERIFY_HINT, SIGNATURE_VERIFY_HINT, formatTestFailureMessage } =
  await import('../public/js/notification-test-feedback.js');

const base = { ok: false, status: 401, message: '测试失败：HTTP 401' };

test('已保存 Webhook 渠道 401 且已启用签名时追加签名核对建议', () => {
  assert.equal(
    formatTestFailureMessage(base, { type: 'webhook', hasSigningSecret: true }),
    `测试失败：HTTP 401 ${SIGNATURE_VERIFY_HINT}`
  );
});

test('草稿与已保存渠道使用同一文案，403 同样追加', () => {
  const result = { ok: false, status: 403, message: '测试失败：HTTP 403' };
  const saved = formatTestFailureMessage(result, { type: 'webhook', hasSigningSecret: true });
  const draft = formatTestFailureMessage(result, { type: 'webhook', hasSigningSecret: true });
  assert.equal(saved, draft);
  assert.ok(saved.includes('接收方可能校验签名失败，请核对密钥、签名串与时间戳'));
});

test('Webhook 401/403 未配置签名时不声称签名，只提示接收方鉴权', () => {
  for (const status of [401, 403]) {
    const text = formatTestFailureMessage(
      { ok: false, status, message: `测试失败：HTTP ${status}` },
      { type: 'webhook', hasSigningSecret: false }
    );
    assert.ok(text.endsWith(AUTH_VERIFY_HINT));
    assert.ok(!text.includes('签名'));
  }
});

test('其他状态码（500）保持原失败文案', () => {
  assert.equal(
    formatTestFailureMessage(
      { ok: false, status: 500, message: '测试失败：HTTP 500' },
      { type: 'webhook', hasSigningSecret: true }
    ),
    '测试失败：HTTP 500'
  );
});

test('非 Webhook 类型不追加签名建议', () => {
  assert.equal(
    formatTestFailureMessage(base, { type: 'feishu', hasSigningSecret: true }),
    '测试失败：HTTP 401'
  );
  assert.equal(
    formatTestFailureMessage(base, { type: 'pushplus', hasSigningSecret: true }),
    '测试失败：HTTP 401'
  );
});
