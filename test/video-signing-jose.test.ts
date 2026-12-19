/*
 * DEP-P2 #6（AC-07）：视频签名迁移 jose compact JWS（HS256）后的负向矩阵。
 * 覆盖：密钥派生（F4 ≥32 字节 + 域分隔）、旧格式 token 拒绝、算法混淆、
 * 篡改/伪造、过期（F2 exp）、载荷键集/类型、畸形 token、长度上限。
 */
import assert from 'node:assert/strict';
import { SignJWT, jwtVerify } from 'jose';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  decodeVideoId,
  deriveVideoSigningKey,
  signVideoId,
  verifyVideoId,
} from '../src/modules/ai-gateway/providers/video-signing.js';
import { VIDEO_ID_TTL_SECONDS } from '../src/modules/ai-gateway/constants.js';

const SECRET = Buffer.alloc(32, 0xab);
const derivedKey = deriveVideoSigningKey(SECRET);
assert.ok(derivedKey, 'secret.key 派生失败');
const KEY: Buffer = derivedKey;

const BINDING = { aggregateId: 7, aggregateSlug: 'media-agg', rowModel: 'video-up' };

function signedJws(payload: Record<string, unknown>, alg = 'HS256') {
  return new SignJWT({ ...payload }).setProtectedHeader({ alg }).sign(KEY);
}

async function signDefaultToken(issuedAt = Date.now()) {
  return signVideoId(11, 'up-video-1', issuedAt, 0, 'video-model', KEY, BINDING);
}

test('F4：派生密钥为 32 字节、有域分隔且根为 secret.key', () => {
  assert.equal(KEY.length, 32);
  assert.equal(
    Buffer.compare(KEY, createHmac('sha256', SECRET).update('subdeck:video-id:v1').digest()),
    0,
  );
  const other = deriveVideoSigningKey(Buffer.alloc(32, 0xcd));
  assert.ok(other && Buffer.compare(KEY, other) !== 0, '不同 secret.key 必须派生不同密钥');
  assert.equal(deriveVideoSigningKey(Buffer.alloc(16, 0xab)), null, '非 32 字节 secret.key 拒绝');
});

test('签发→验签往返：绑定字段与 issuedAt 保留，exp 为签发时间 + TTL', async () => {
  const issuedAt = Date.now();
  const token = await signDefaultToken(issuedAt);
  assert.match(token, /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  const [, payloadSegment] = token.split('.');
  const claims = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(claims), ['v', 'a', 'r', 's', 'u', 't', 'm', 'w', 'n', 'exp']);
  assert.equal(claims.exp, Math.floor(issuedAt / 1000) + VIDEO_ID_TTL_SECONDS);
  const decoded = await decodeVideoId(token, KEY);
  assert.ok(decoded);
  assert.equal(decoded?.a, 7);
  assert.equal(decoded?.s, 'media-agg');
  assert.equal(decoded?.r, 11);
  assert.equal(decoded?.u, 'up-video-1');
  assert.equal(decoded?.t, issuedAt);
  assert.equal(decoded?.m, 0);
  assert.equal(decoded?.w, 'video-up');
  assert.equal(decoded?.mapping, 'video-model');
});

test('verifyVideoId：签发后立即可验，绑定不匹配/无资源返回 null', async () => {
  const token = await signDefaultToken();
  const aggregate = { id: 7, slug: 'media-agg', config: { targets: [] } };
  const verified = await verifyVideoId(token, aggregate, {
    signingKey: KEY,
    lookupResource: () => null,
  });
  assert.equal(verified, null, '资源不存在必须 null');

  const cross = await verifyVideoId(
    token,
    { id: 8, slug: 'media-agg', config: {} },
    {
      signingKey: KEY,
      lookupResource: () => null,
    },
  );
  assert.equal(cross, null, '聚合 id 错配必须 null');
});

test('F2：过期 token 一律拒绝（jose exp 校验）', async () => {
  const expired = await signVideoId(
    11,
    'up-video-1',
    Date.now() - (VIDEO_ID_TTL_SECONDS + 120) * 1000,
    0,
    'video-model',
    KEY,
    BINDING,
  );
  assert.equal(await decodeVideoId(expired, KEY), null);
  // exp 形状非法（字符串）同样拒绝
  const badExp = await signedJws({
    v: 2,
    a: 7,
    r: 11,
    s: 'media-agg',
    u: 'up-video-1',
    t: Date.now(),
    m: 0,
    w: 'video-up',
    n: 'video-model',
    exp: 'soon',
  });
  assert.equal(await decodeVideoId(badExp, KEY), null);
});

test('算法混淆：alg:none / 非 HS256 / 缺 alg / 未知 crit 一律拒绝', async () => {
  const claims = {
    v: 2,
    a: 7,
    r: 11,
    s: 'media-agg',
    u: 'up-video-1',
    t: Date.now(),
    m: 0,
    w: 'video-up',
    n: 'video-model',
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const noneToken = `${b64({ alg: 'none' })}.${b64(claims)}.`;
  assert.equal(await decodeVideoId(noneToken, KEY), null, 'alg:none 拒绝');

  const hs512Forged = `${b64({ alg: 'HS512' })}.${b64(claims)}.${'A'.repeat(43)}`;
  assert.equal(await decodeVideoId(hs512Forged, KEY), null, 'HS512 伪造拒绝');

  const noAlg = `${b64({ typ: 'video' })}.${b64(claims)}.AAAA`;
  assert.equal(await decodeVideoId(noAlg, KEY), null, '缺 alg 拒绝');

  await assert.rejects(
    new SignJWT({ ...claims }).setProtectedHeader({ alg: 'HS256', crit: ['x'], x: 1 }).sign(KEY),
    /Extension Header Parameter/,
    '未知 crit 在签发侧即被 jose 拒绝',
  );

  // 用对称密钥但把 alg 写成非 HS256 后重签（真实签名、错误 alg）
  const wrongAlg = await new SignJWT({ ...claims }).setProtectedHeader({ alg: 'HS384' }).sign(KEY);
  assert.equal(await decodeVideoId(wrongAlg, KEY), null, 'HS384 签名拒绝');
});

test('篡改与伪造：载荷/签名位翻转、跨密钥签发一律拒绝', async () => {
  const token = await signDefaultToken();
  const [h, p, s] = token.split('.');
  const payloadBytes = Buffer.from(p, 'base64url');
  payloadBytes[0] ^= 0xff;
  assert.equal(await decodeVideoId(`${h}.${payloadBytes.toString('base64url')}.${s}`, KEY), null);
  const sigBytes = Buffer.from(s, 'base64url');
  sigBytes[sigBytes.length - 1] ^= 0x01;
  assert.equal(await decodeVideoId(`${h}.${p}.${sigBytes.toString('base64url')}`, KEY), null);

  const otherKey = deriveVideoSigningKey(Buffer.alloc(32, 0xcd)) as Buffer;
  const foreign = await signVideoId(
    11,
    'up-video-1',
    Date.now(),
    0,
    'video-model',
    otherKey,
    BINDING,
  );
  assert.equal(await decodeVideoId(foreign, KEY), null, '其他密钥签发的 token 拒绝');
});

test('旧格式三段 token（sdv1.*）一律拒绝，不做新旧双格式兼容', async () => {
  const payloadSegment = Buffer.from(
    JSON.stringify({ r: 11, u: 'up-video-1', t: Date.now() }),
  ).toString('base64url');
  const legacy = `sdv1.${payloadSegment}.${createHmac('sha256', KEY)
    .update(`sdv1:${payloadSegment}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url')}`;
  assert.equal(await decodeVideoId(legacy, KEY), null);
});

test('畸形 token：段数/字符集/超长/空值拒绝，验签前 fail-closed', async () => {
  const valid = await signDefaultToken();
  assert.equal(await decodeVideoId('', KEY), null);
  assert.equal(await decodeVideoId('only-one-segment', KEY), null);
  assert.equal(await decodeVideoId('a.b.c.d', KEY), null);
  assert.equal(await decodeVideoId('@@@.@@@.@@@', KEY), null);
  assert.equal(await decodeVideoId(`${valid}x`, KEY), null, '尾部拼接拒绝');
  assert.equal(await decodeVideoId(`${'A'.repeat(64)}.@@@.${'B'.repeat(64)}`, KEY), null);
  const [, p, s] = valid.split('.');
  assert.equal(
    await decodeVideoId(`eyJhbGciOiJIUzI1NiJ9.${'A'.repeat(4097)}.${s}`, KEY),
    null,
    '载荷段超 4096 拒绝',
  );
  assert.equal(
    await decodeVideoId(`eyJhbGciOiJIUzI1NiJ9.${p}.${'A'.repeat(513)}`, KEY),
    null,
    '签名段超长拒绝',
  );
});

test('载荷键集：缺失/多余/类型错误一律拒绝', async () => {
  const claims = {
    v: 2,
    a: 7,
    r: 11,
    s: 'media-agg',
    u: 'up-video-1',
    t: Date.now(),
    m: 0,
    w: 'video-up',
    n: 'video-model',
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  const without = { ...claims } as Record<string, unknown>;
  delete without.u;
  assert.equal(await decodeVideoId(await signedJws(without), KEY), null, '缺 u 拒绝');
  assert.equal(
    await decodeVideoId(await signedJws({ ...claims, extra: 1 }), KEY),
    null,
    '多余 claim 拒绝',
  );
  assert.equal(
    await decodeVideoId(await signedJws({ ...claims, v: '2' }), KEY),
    null,
    '版本类型错误拒绝',
  );
  assert.equal(
    await decodeVideoId(await signedJws({ ...claims, s: 'x'.repeat(121) }), KEY),
    null,
    '聚合 slug 超长拒绝',
  );
  // proto 污染形状
  const polluted = JSON.parse(
    '{"v":2,"a":7,"r":11,"s":"agg","u":"u","t":1,"m":0,"w":"m","n":"x","exp":9999999999,"__proto__":{"x":1}}',
  ) as Record<string, unknown>;
  const token = await new SignJWT(polluted).setProtectedHeader({ alg: 'HS256' }).sign(KEY);
  assert.equal(await decodeVideoId(token, KEY), null, '多余 __proto__ 键拒绝');
  assert.equal((Object.prototype as Record<string, unknown>).x, undefined);
});

test('无 signingKey / 非 32 字节 secret.key 时不签发不验签', async () => {
  await assert.rejects(signVideoId(11, 'up', Date.now(), 0, 'm', null, BINDING), /signingKey/);
  assert.equal(await decodeVideoId('anything', null), null);
  await assert.rejects(jwtVerify('x.y.z', KEY, { algorithms: ['HS256'] }));
});
