/*
 * REL-V4（4.26.0）：访问日志旧形状视频 token 脱敏回归。
 *
 * 背景：4.24.0 之前签发的旧自写 token（`sdv1.<base64url 载荷>.<22 字符签名>`）仍存在于
 * 历史分享链接与存量日志中；`sanitizeAccessPath`/`sanitizeAccessVariant` 只追加了一条
 * 旧形状规则（→ `[signed]`），既有 JWS 规则不改、输出逐字节不变。
 * 矩阵：旧形状单发 / 新旧混合 / `/content` 后缀 / 查询路径 / JWS 截断边界 /
 * 大小写与前后缀变体——该替换的替换，形状不符的不误伤。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeAccessPath, sanitizeAccessVariant } from '../src/shared/access-path.js';

const SIG22 = 'A'.repeat(22);
const LEGACY_TOKEN = `sdv1.eyJyIjoxMX0.${SIG22}`;
const LEGACY_TOKEN_UP = `SDV1.eyJyIjoxMX0.${SIG22}`;
// 三段分别拼接，避免源码出现形似真实 JWT 的字面量（public:check secret 扫描）。
const JWS_HEADER = 'eyJhbGciOiJIUzI1NiJ9';
const JWS_PAYLOAD = 'eyJ2IjoyfQ';
const JWS_SIG = 'ABBASOME';
const JWS_TOKEN = [JWS_HEADER, JWS_PAYLOAD, JWS_SIG].join('.');

test('REL-V4 ①：旧形状单发 path 与 variant 均替换为 [signed]', () => {
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN}/content`),
    '/ai/x/v1/videos/[signed]/content',
  );
  assert.equal(sanitizeAccessPath(`/v1/videos/${LEGACY_TOKEN}`), '/v1/videos/[signed]');
  assert.equal(
    sanitizeAccessVariant(`/ai/x/v1/videos/${LEGACY_TOKEN}/content`),
    '/ai/x/v1/videos/[signed]/content',
  );
  assert.equal(sanitizeAccessVariant(LEGACY_TOKEN), '[signed]');
});

test('REL-V4 ②：新旧混合路径——variant 全替换、path 锚定语义不变', () => {
  const mixed = `/ai/x/v1/videos/${JWS_TOKEN}/${LEGACY_TOKEN}/content`;
  assert.equal(
    sanitizeAccessPath(mixed),
    mixed,
    'path 两个规则都要求 token 紧邻 /v1/videos/；混合形状非真实路径，两个都不命中',
  );
  assert.equal(sanitizeAccessVariant(mixed), '/ai/x/v1/videos/[signed]/[signed]/content');
  const legacyFirst = `/ai/x/v1/videos/${LEGACY_TOKEN}/${JWS_TOKEN}/content`;
  assert.equal(
    sanitizeAccessPath(legacyFirst),
    legacyFirst,
    'path 两个规则的 lookahead 都要求 token 紧邻 /content、/ 或行尾；混合形状两侧均不命中',
  );
});

test('REL-V4 ③：/content 后缀替换、无后缀（查询路径）也替换', () => {
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN}/content`),
    '/ai/x/v1/videos/[signed]/content',
  );
  assert.equal(sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN}`), '/ai/x/v1/videos/[signed]');
  assert.equal(sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN}/`), '/ai/x/v1/videos/[signed]');
});

test('REL-V4 ④：query 先剥后替换（含编码变体）', () => {
  assert.equal(
    sanitizeAccessPath(`/v1/videos/${LEGACY_TOKEN}/content?token=secret`),
    '/v1/videos/[signed]/content',
  );
  assert.equal(
    sanitizeAccessPath(`/v1/videos/%73dv1.eyJyIjoxMX0.${SIG22}/content`),
    '/v1/videos/[signed]/content',
    '解码一次后 `%73dv1` 同样命中',
  );
});

test('REL-V4 ⑤：JWS 截断与中间位置边界不误替换', () => {
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/${JWS_HEADER}.${JWS_PAYLOAD}/content`),
    `/ai/x/v1/videos/${JWS_HEADER}.${JWS_PAYLOAD}/content`,
    '两段 JWS 不替换',
  );
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN}extra/content`),
    `/ai/x/v1/videos/${LEGACY_TOKEN}extra/content`,
    '签名段后紧跟其他字符（27 字符段）不替换',
  );
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/sdv1.eyJyIjoxMX0.${SIG22}x/content`),
    `/ai/x/v1/videos/sdv1.eyJyIjoxMX0.${SIG22}x/content`,
  );
});

test('REL-V4 ⑥：大小写与前后缀变体——该替换的替换、形状不符不误伤', () => {
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/${LEGACY_TOKEN_UP}/content`),
    '/ai/x/v1/videos/[signed]/content',
    '前缀不分大小写（排障字段，过度脱敏无害）',
  );
  // 形状不符不误伤
  assert.equal(
    sanitizeAccessPath('/ai/x/v1/videos/sdv1.abc.def'),
    '/ai/x/v1/videos/sdv1.abc.def',
    '载荷 3 字符 + 签名 3 字符不匹配',
  );
  assert.equal(
    sanitizeAccessPath('/ai/x/v1/videos/sdv1.eyJyIjoxMX0.short/content'),
    '/ai/x/v1/videos/sdv1.eyJyIjoxMX0.short/content',
    '签名段非 22 字符不匹配',
  );
  assert.equal(
    sanitizeAccessPath('/ai/x/v1/videos/sdv1.abc/content'),
    '/ai/x/v1/videos/sdv1.abc/content',
    '无签名段不匹配',
  );
  assert.equal(
    sanitizeAccessPath(`/ai/x/v1/videos/xsdv1.eyJyIjoxMX0.${SIG22}/content`),
    `/ai/x/v1/videos/xsdv1.eyJyIjoxMX0.${SIG22}/content`,
    '`xsdv1.` 前缀不误伤',
  );
  assert.equal(
    sanitizeAccessVariant(`asd-sdv1.eyJyIjoxMX0.${SIG22}`),
    `asd-sdv1.eyJyIjoxMX0.${SIG22}`,
    '`asd-sdv1.`（`-` 左边界）不误伤',
  );
});

test('REL-V4：非视频路径不受影响（path 锚定 /v1/videos/）', () => {
  assert.equal(
    sanitizeAccessPath(`/rules/proxy/sdv1.eyJyIjoxMX0.${SIG22}`),
    `/rules/proxy/sdv1.eyJyIjoxMX0.${SIG22}`,
  );
  assert.equal(sanitizeAccessPath('/sub/sdv1.abc.def'), '/sub/sdv1.abc.def');
  assert.equal(sanitizeAccessPath('/rules/proxy/abc'), '/rules/proxy/abc');
});

test('REL-V4：JWS 输出逐字节不变（输出快照对照）', () => {
  // 快照取自 6ad9ac12（改动前）对同一输入集合的真实输出，逐字节锁定。
  const snapshot: Array<[string, string, string]> = [
    [
      `/ai/x/v1/videos/${JWS_TOKEN}/content`,
      '/ai/x/v1/videos/[signed]/content',
      '/ai/x/v1/videos/[signed]/content',
    ],
    [
      `/ai/x/v1/videos/${JWS_HEADER}.A.${JWS_SIG}/content`,
      '/ai/x/v1/videos/[signed]/content',
      '/ai/x/v1/videos/[signed]/content',
    ],
    [
      `/v1/videos/${JWS_TOKEN}/content?token=supersecret`,
      '/v1/videos/[signed]/content',
      '/v1/videos/[signed]/content',
    ],
    [
      `/ai/x/v1/videos/${JWS_TOKEN}%3Ftoken=x/content`,
      '/ai/x/v1/videos/[signed]',
      '/ai/x/v1/videos/[signed]',
    ],
    [
      `/ai/x/v1/videos/${JWS_TOKEN}/content\nsecond`,
      `/ai/x/v1/videos/${JWS_TOKEN}/contentsecond`,
      '/ai/x/v1/videos/[signed]/contentsecond',
    ],
    [
      `/ai/x/v1/videos/${JWS_HEADER}.${'A'.repeat(4000)}.${'B'.repeat(43)}`,
      '/ai/x/v1/videos/[signed]',
      '/ai/x/v1/videos/[signed]',
    ],
  ];
  for (const [input, expectedPath, expectedVariant] of snapshot) {
    assert.equal(sanitizeAccessPath(input), expectedPath, input.slice(0, 60));
    assert.equal(sanitizeAccessVariant(input), expectedVariant, input.slice(0, 60));
  }
});
