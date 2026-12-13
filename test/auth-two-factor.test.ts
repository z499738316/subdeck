/*
 * 两步验证服务单测：加密存储、恢复码一次性、挑战令牌重放/过期/篡改。
 * 只使用内存 settings 与假加密器；不写数据目录、不访问网络。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTwoFactor } from '../src/modules/auth/core/two-factor.js';
import { totpCode } from '../src/modules/auth/core/totp.js';

const CRYPTO_KEY = Buffer.from('0123456789abcdef0123456789abcdef');

type SetupResult = { ok?: boolean; secret?: string; otpauthUrl?: string; reason?: string };
type ConfirmResult = { ok?: boolean; recoveryCodes?: string[]; reason?: string };
type LoginResult = {
  ok?: boolean;
  reason?: string;
  recoveryUsed?: boolean;
  remaining?: number;
};
type DisableResult = { ok?: boolean; reason?: string };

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
    encryptSecret: (value: string) =>
      `enc:${Buffer.from(String(value), 'utf8').toString('base64')}`,
    decryptSecret: (cipher: string) => {
      const text = String(cipher || '');
      if (!text.startsWith('enc:')) return null;
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };
}

function enabledTwoFactor() {
  let clock = 1_700_000_000_000;
  const settings = memorySettings();
  const twoFactor = createTwoFactor({ settings, crypto: fakeCrypto(), now: () => clock });
  const setup: SetupResult = twoFactor.beginSetup('admin');
  const code = totpCode(setup.secret, { timestamp: clock });
  const confirmed: ConfirmResult = twoFactor.confirmSetup(code);
  clock += 30_000;
  return {
    twoFactor,
    settings,
    setup,
    confirmed,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    code: () => totpCode(setup.secret, { timestamp: clock }),
  };
}

test('启用流程：secret 与恢复码不落明文，状态与剩余数量正确', () => {
  const { twoFactor, settings, setup, confirmed } = enabledTwoFactor();
  assert.equal(setup.ok, true);
  assert.ok(setup.secret);
  assert.ok(setup.otpauthUrl);
  assert.match(setup.secret, /^[A-Z2-7]{32}$/);
  assert.match(setup.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.equal(confirmed.ok, true);
  assert.ok(confirmed.recoveryCodes);
  assert.equal(confirmed.recoveryCodes.length, 10);
  assert.ok(!settings.values().includes(setup.secret), 'settings 不得出现明文 TOTP secret');
  assert.ok(!settings.values().includes(confirmed.recoveryCodes[0]), 'settings 不得出现明文恢复码');
  const status = twoFactor.status();
  assert.equal(status.enabled, true);
  assert.equal(status.configured, true);
  assert.equal(status.recoveryCodesRemaining, 10);
  assert.equal(status.pending, false);
});

test('确认码错误不启用；未请求 setup 时返回 no_pending', () => {
  const settings = memorySettings();
  const twoFactor = createTwoFactor({
    settings,
    crypto: fakeCrypto(),
    now: () => 1_700_000_000_000,
  });
  assert.equal((twoFactor.confirmSetup('123456') as ConfirmResult).reason, 'no_pending');
  const setup: SetupResult = twoFactor.beginSetup('admin');
  assert.equal((twoFactor.confirmSetup('000000') as ConfirmResult).reason, 'invalid_code');
  assert.equal(twoFactor.status().enabled, false);
  assert.equal(twoFactor.status().pending, true);
  assert.ok(setup.secret);
  assert.match(setup.secret, /^[A-Z2-7]{32}$/);
});

test('挑战：正确验证码放行一次，重放/篡改/过期一律 invalid_challenge', () => {
  const context = enabledTwoFactor();
  const challenge = context.twoFactor.createChallenge();
  assert.match(challenge, /^[^.]+\./);

  const first: LoginResult = context.twoFactor.verifyLogin(challenge, context.code());
  assert.equal(first.ok, true);
  assert.equal(first.recoveryUsed, false);

  const replay: LoginResult = context.twoFactor.verifyLogin(challenge, context.code());
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'invalid_challenge');

  const forged = `${challenge.split('.')[0]}.AAAA`;
  assert.equal(
    (context.twoFactor.verifyLogin(forged, context.code()) as LoginResult).reason,
    'invalid_challenge',
  );

  const pending = context.twoFactor.createChallenge();
  context.advance(6 * 60 * 1000);
  const expired: LoginResult = context.twoFactor.verifyLogin(pending, context.code());
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'invalid_challenge');
});

test('同一 TOTP 时间步不能换新挑战重放；已启用时不允许静默换绑', () => {
  const context = enabledTwoFactor();
  const code = context.code();
  assert.equal(context.twoFactor.verifyLogin(context.twoFactor.createChallenge(), code).ok, true);
  const replay: LoginResult = context.twoFactor.verifyLogin(
    context.twoFactor.createChallenge(),
    code,
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'invalid_code');
  assert.equal((context.twoFactor.beginSetup('admin') as SetupResult).reason, 'already_enabled');
});

test('单挑战连续失败 5 次作废，后续返回 invalid_challenge', () => {
  const context = enabledTwoFactor();
  const challenge = context.twoFactor.createChallenge();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result: LoginResult = context.twoFactor.verifyLogin(challenge, '000000');
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'invalid_code');
  }
  assert.equal(
    (context.twoFactor.verifyLogin(challenge, context.code()) as LoginResult).reason,
    'invalid_challenge',
  );
});

test('恢复码：一次有效并扣减剩余，重复使用返回 invalid_code', () => {
  const context = enabledTwoFactor();
  assert.ok(context.confirmed.recoveryCodes);
  const [firstCode, secondCode] = context.confirmed.recoveryCodes;

  const first: LoginResult = context.twoFactor.verifyLogin(
    context.twoFactor.createChallenge(),
    firstCode,
  );
  assert.equal(first.ok, true);
  assert.equal(first.recoveryUsed, true);
  assert.equal(first.remaining, 9);

  const reused: LoginResult = context.twoFactor.verifyLogin(
    context.twoFactor.createChallenge(),
    firstCode,
  );
  assert.equal(reused.ok, false);
  assert.equal(reused.reason, 'invalid_code');

  const second: LoginResult = context.twoFactor.verifyLogin(
    context.twoFactor.createChallenge(),
    secondCode,
  );
  assert.equal(second.ok, true);
  assert.equal(second.remaining, 8);
  assert.equal(context.twoFactor.status().recoveryCodesRemaining, 8);
});

test('关闭：错误验证码拒绝；TOTP 或恢复码成功关闭并清空配置', () => {
  const context = enabledTwoFactor();
  assert.equal((context.twoFactor.disable('000000') as DisableResult).reason, 'invalid_code');
  assert.equal(context.twoFactor.status().enabled, true);
  assert.ok(context.confirmed.recoveryCodes);
  assert.equal(context.twoFactor.disable(context.confirmed.recoveryCodes[0]).ok, true);
  const status = context.twoFactor.status();
  assert.equal(status.enabled, false);
  assert.equal(status.configured, false);
  assert.equal(status.recoveryCodesRemaining, 0);
  assert.equal((context.twoFactor.disable('123456') as DisableResult).reason, 'not_enabled');
});

test('secret 密文损坏：required 保持 true、enabled=false，登录拒绝', () => {
  const context = enabledTwoFactor();
  context.settings.set('auth_2fa_secret_cipher', 'v1.bad.bad.bad');
  const status = context.twoFactor.status();
  assert.equal(status.required, true);
  assert.equal(status.enabled, false);
  assert.equal(status.configured, false);
  const result: LoginResult = context.twoFactor.verifyLogin(
    context.twoFactor.createChallenge(),
    '123456',
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not_enabled');
});

test('无 secret.key 时不可用：状态 available=false，流程返回 unavailable', () => {
  const twoFactor = createTwoFactor({
    settings: memorySettings(),
    now: () => 1_700_000_000_000,
  });
  assert.equal(twoFactor.status().available, false);
  assert.equal((twoFactor.beginSetup('admin') as SetupResult).reason, 'unavailable');
  assert.equal(twoFactor.createChallenge(), '');
  assert.equal((twoFactor.verifyLogin('a.b', '123456') as LoginResult).reason, 'unavailable');
  assert.equal((twoFactor.disable('123456') as DisableResult).reason, 'not_enabled');
});
