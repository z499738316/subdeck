/*
 * TOTP/Base32 单测：RFC 6238 向量、窗口、格式拒绝与 otpauth URL。
 * 只使用合成密钥，不访问网络、不写数据目录。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUrl,
  totpCode,
  verifyTotp,
} from '../src/modules/auth/core/totp.js';

const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('Base32 编解码往返；生成的密钥为 32 位大写字母数字', () => {
  const raw = Buffer.from('subdeck-totp-vector');
  assert.deepEqual(base32Decode(base32Encode(raw)), raw);
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
});

test('RFC 6238 SHA1 8 位向量全部命中', () => {
  const vectors = [
    [59_000, '94287082'],
    [1_111_111_109_000, '07081804'],
    [1_111_111_111_000, '14050471'],
    [1_234_567_890_000, '89005924'],
    [2_000_000_000_000, '69279037'],
    [20_000_000_000_000, '65353130'],
  ];
  for (const [timestamp, expected] of vectors) {
    assert.equal(totpCode(RFC_SECRET, { timestamp, digits: 8 }), expected, String(timestamp));
  }
});

test('6 位验证码允许 ±1 步，拒绝窗口外与格式错误', () => {
  const now = 1_700_000_000_000;
  const code = totpCode(RFC_SECRET, { timestamp: now });
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now }), true);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now + 30_000 }), true);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now - 30_000 }), true);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now + 90_000 }), false);
  assert.equal(verifyTotp(RFC_SECRET, '12345', { timestamp: now }), false);
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', { timestamp: now }), false);
  assert.equal(verifyTotp('not-base32!', code, { timestamp: now }), false);
});

test('otpauth URL 带 issuer、secret 与 6 位/30 秒参数', () => {
  const url = otpauthUrl({ account: 'admin', secret: RFC_SECRET });
  assert.match(url, /^otpauth:\/\/totp\/Sub-Deck:admin\?/);
  const params = new URL(url).searchParams;
  assert.equal(params.get('secret'), RFC_SECRET);
  assert.equal(params.get('issuer'), 'Sub-Deck');
  assert.equal(params.get('digits'), '6');
  assert.equal(params.get('period'), '30');
});
