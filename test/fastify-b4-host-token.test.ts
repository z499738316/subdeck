/*
 * B4 安审打回 C4：hk_ token 格式恢复严格 32 位，不再接受 32+ 超长。
 * 生成器仍固定 32 位；Bearer 解析与安装命令校验对 31/33/非法字符一律拒绝。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOST_TOKEN_PATTERN,
  extractBearerHostToken,
  generateHostToken,
} from '../src/shared/host-token.js';
import { assertSafeToken } from '../src/modules/monitor-hosts/install-command.js';

function tokenOf(body: string) {
  return `hk_${body}`;
}

test('HOST_TOKEN_PATTERN：恰好 32 位字母数字；31/33/36 位与非法字符全部拒绝', () => {
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('A'.repeat(32))), true);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('0123456789abcdefGHIJKLMNOPQRSTUV')), true);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('A'.repeat(31))), false);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('A'.repeat(33))), false);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('A'.repeat(36))), false);
  assert.equal(HOST_TOKEN_PATTERN.test(`HK_${'A'.repeat(32)}`), false);
  assert.equal(HOST_TOKEN_PATTERN.test(`hk-${'A'.repeat(32)}`), false);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf(`${'A'.repeat(31)}-`)), false);
  assert.equal(HOST_TOKEN_PATTERN.test(tokenOf('A'.repeat(32)) + '\n'), false);
  assert.equal(HOST_TOKEN_PATTERN.test(`hk_${'A'.repeat(32)} `), false);
});

test('generateHostToken 仍固定 32 位 base62，总长 35', () => {
  for (let index = 0; index < 20; index += 1) {
    const token = generateHostToken();
    assert.match(token, /^hk_[A-Za-z0-9]{32}$/);
    assert.equal(token.length, 35);
  }
});

test('Bearer 解析：超长/过短 token 返回 null，标准 32 位返回原值', () => {
  const bearer = (value: string) => ({ headers: { authorization: `Bearer ${value}` } });
  const good = tokenOf('B'.repeat(32));
  assert.equal(extractBearerHostToken(bearer(good)), good);
  assert.equal(extractBearerHostToken(bearer(tokenOf('B'.repeat(31)))), null);
  assert.equal(extractBearerHostToken(bearer(tokenOf('B'.repeat(33)))), null);
  assert.equal(extractBearerHostToken(bearer(tokenOf('B'.repeat(36)))), null);
  assert.equal(extractBearerHostToken({ headers: { authorization: `Basic ${good}` } }), null);
});

test('安装命令 token 校验：32+ 不再放行（旧 → 新不兼容点）', () => {
  assert.doesNotThrow(() => assertSafeToken(tokenOf('C'.repeat(32))));
  for (const token of [
    tokenOf('C'.repeat(31)),
    tokenOf('C'.repeat(33)),
    tokenOf('C'.repeat(36)),
    'hk_invalid',
    `hk_${'C'.repeat(31)}-`,
  ]) {
    assert.throws(() => assertSafeToken(token), /主机凭据不可用/, token);
  }
});
