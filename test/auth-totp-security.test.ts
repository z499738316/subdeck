/*
 * W2-3 TOTP 保留分支的认证安全边界测试（补充既有 RFC 向量/双因素用例）：
 * 空/非法/旧式 Base32 密钥兼容、±1 时间窗边界、验证码输入规范化、
 * lastStep 跨实例重放防护与恢复码大小写/分隔符归一化。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base32Decode,
  base32Encode,
  findTotpStep,
  totpCode,
  verifyTotp,
} from '../src/modules/auth/core/totp.js';
import { createTwoFactor } from '../src/modules/auth/core/two-factor.js';

const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const CRYPTO_KEY = Buffer.from('0123456789abcdef0123456789abcdef');

function memorySettings() {
  const map = new Map<string, string>();
  return {
    get: (key: string) => map.get(key) ?? '',
    set: (key: string, value: string) => map.set(key, String(value)),
    transaction: (fn: () => void) => fn(),
    values: () => [...map.values()].join('\n'),
  };
}

function fakeCrypto() {
  return {
    key: CRYPTO_KEY,
    encryptSecret: (value: string) => `enc:${Buffer.from(value, 'utf8').toString('base64')}`,
    decryptSecret: (cipher: string) => {
      const text = String(cipher || '');
      if (!text.startsWith('enc:')) return null;
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };
}

test('Base32/密钥边界：空与非法密钥拒绝，旧式大小写/空白/等号填充兼容', () => {
  const now = 1_700_000_000_000;
  const code = totpCode(RFC_SECRET, { timestamp: now });
  assert.equal(verifyTotp('', code, { timestamp: now }), false, '空密钥不得通过');
  assert.equal(findTotpStep('!!!!', code, { timestamp: now }), null);
  assert.equal(base32Decode('').length, 0);
  const legacy = ` ${RFC_SECRET.toLowerCase()}====\n`;
  assert.equal(verifyTotp(legacy, code, { timestamp: now }), true, '旧式 Base32 编码需兼容');
  assert.equal(base32Decode(legacy).equals(Buffer.from('12345678901234567890')), true);
});

test('±1 时间窗与验证码输入规范化：边界命中、窗外拒绝、空白/连字符可接受', () => {
  const now = 1_700_000_000_000;
  const code = totpCode(RFC_SECRET, { timestamp: now });
  assert.equal(
    findTotpStep(RFC_SECRET, code, { timestamp: now, window: 0 }),
    Math.floor(now / 30_000),
  );
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now + 29_999 }), true);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now + 60_000 }), false);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: now - 60_000 }), false);
  const spaced = `${code.slice(0, 3)}-${code.slice(3)}`;
  assert.equal(verifyTotp(RFC_SECRET, spaced, { timestamp: now }), true);
  assert.equal(verifyTotp(RFC_SECRET, ` ${code} `, { timestamp: now }), true);
  for (const bad of ['', '12345', '1234567', '12a456', null, undefined]) {
    assert.equal(verifyTotp(RFC_SECRET, bad, { timestamp: now }), false, String(bad));
  }
});

test('重放防护跨实例生效：lastStep 持久化，同一时间步换挑战仍拒绝', () => {
  let clock = 1_700_000_000_000;
  const settings = memorySettings();
  const crypto = fakeCrypto();
  const first = createTwoFactor({ settings, crypto, now: () => clock });
  const setup = first.beginSetup('admin');
  assert.ok(setup.ok);
  const ready = first.confirmSetup(totpCode(setup.secret, { timestamp: clock }));
  assert.equal(ready.ok, true);
  clock += 30_000;
  const code = totpCode(setup.secret, { timestamp: clock });
  const ok = first.verifyLogin(first.createChallenge(), code);
  assert.equal(ok.ok, true);
  const restarted = createTwoFactor({ settings, crypto, now: () => clock });
  const replay = restarted.verifyLogin(restarted.createChallenge(), code);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'invalid_code');
  clock += 30_000;
  const next = restarted.verifyLogin(
    restarted.createChallenge(),
    totpCode(setup.secret, { timestamp: clock }),
  );
  assert.equal(next.ok, true);
});

test('恢复码：大小写/分隔符归一化后仍一次性有效，明文不落 settings', () => {
  const clock = 1_700_000_000_000;
  const settings = memorySettings();
  const twoFactor = createTwoFactor({ settings, crypto: fakeCrypto(), now: () => clock });
  const setup = twoFactor.beginSetup('admin');
  assert.ok(setup.ok);
  const ready = twoFactor.confirmSetup(totpCode(setup.secret, { timestamp: clock }));
  assert.ok(ready.ok);
  const raw = ready.recoveryCodes[0];
  const normalized = raw.toLowerCase().replaceAll('-', ' ');
  const login = twoFactor.verifyLogin(twoFactor.createChallenge(), normalized);
  assert.equal(login.ok, true);
  assert.equal(login.recoveryUsed, true);
  assert.equal(login.remaining, 9);
  const replay = twoFactor.verifyLogin(twoFactor.createChallenge(), raw);
  assert.equal(replay.ok, false);
  assert.ok(!settings.values().includes(raw));
  assert.ok(!settings.values().includes(raw.toLowerCase()));
});
