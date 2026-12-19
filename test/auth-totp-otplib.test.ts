/*
 * otplib 替换后的 TOTP/Base32 兼容与安全测试：
 * RFC 6238 向量、旧式 Base32 归一化、窗口/时间步边界、非法密钥拒绝、
 * 跨实例 lastStep 重放、otpauth 参数与库调用静态边界。
 * 只使用合成密钥，不访问网络、不写数据目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  base32Decode,
  base32Encode,
  findTotpStep,
  generateTotpSecret,
  otpauthUrl,
  totpCode,
  verifyTotp,
} from '../src/modules/auth/core/totp.js';
import { createTwoFactor } from '../src/modules/auth/core/two-factor.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const ALIGNED = 1_700_000_010_000;
const STEP = ALIGNED / 30_000;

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
  const key = Buffer.from('0123456789abcdef0123456789abcdef');
  return {
    key,
    encryptSecret: (value: string) => `enc:${Buffer.from(value, 'utf8').toString('base64')}`,
    decryptSecret: (cipher: string) => {
      const text = String(cipher || '');
      if (!text.startsWith('enc:')) return null;
      return Buffer.from(text.slice(4), 'base64').toString('utf8');
    },
  };
}

test('Base32 编解码：逐字符兼容旧式大小写/空白/填充，非法输入固定报错', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Encode(Buffer.alloc(0)), '');
  assert.equal(base32Decode('').length, 0);
  for (const length of [0, 1, 2, 3, 5, 10, 20, 32]) {
    const raw = Buffer.from(Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff));
    const encoded = base32Encode(raw);
    assert.match(encoded, /^[A-Z2-7]*$/);
    assert.deepEqual(base32Decode(encoded), raw);
  }
  const legacy = ` ${RFC_SECRET.toLowerCase()}====\n`;
  assert.deepEqual(base32Decode(legacy), Buffer.from('12345678901234567890'));
  assert.equal(base32Decode('MZXW6===').toString(), 'foo');
  assert.equal(base32Decode(null).length, 0);
  assert.equal(base32Decode(undefined).length, 0);
  for (const bad of ['not-base32!', 'A', 'AA-A', 'MZXW6*']) {
    assert.throws(
      () => base32Decode(bad),
      (error: unknown) => error instanceof Error && error.message === 'invalid base32',
      bad,
    );
  }
});

test('generateTotpSecret 生成 160 位 CSPRNG 密钥且每次不同', () => {
  const secrets = new Set<string>();
  for (let index = 0; index < 20; index += 1) {
    const secret = generateTotpSecret();
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.equal(base32Decode(secret).length, 20);
    secrets.add(secret);
  }
  assert.equal(secrets.size, 20);
});

test('RFC 6238 SHA1 8 位与 6 位向量全部命中', () => {
  const vectors: Array<[number, string]> = [
    [59_000, '94287082'],
    [1_111_111_109_000, '07081804'],
    [1_111_111_111_000, '14050471'],
    [1_234_567_890_000, '89005924'],
    [2_000_000_000_000, '69279037'],
    [20_000_000_000_000, '65353130'],
  ];
  for (const [timestamp, eightDigit] of vectors) {
    const eight = totpCode(RFC_SECRET, { timestamp, digits: 8 });
    const six = totpCode(RFC_SECRET, { timestamp, digits: 6 });
    assert.equal(eight, eightDigit, String(timestamp));
    assert.equal(six, eightDigit.slice(-6), String(timestamp));
    assert.equal(
      findTotpStep(RFC_SECRET, eight, { timestamp, digits: 8, window: 0 }),
      Math.floor(timestamp / 30_000),
    );
  }
});

test('totpCode 严格按 stepMs 与毫秒时间戳换算，非法/空密钥 fail-closed', () => {
  assert.equal(
    totpCode(RFC_SECRET, { timestamp: 0, stepMs: 60_000 }),
    totpCode(RFC_SECRET, { timestamp: 0 }),
  );
  const code60 = totpCode(RFC_SECRET, { timestamp: 0, stepMs: 60_000 });
  assert.equal(
    findTotpStep(RFC_SECRET, code60, { timestamp: 30_000, stepMs: 60_000, window: 0 }),
    0,
  );
  assert.equal(
    findTotpStep(RFC_SECRET, code60, { timestamp: 60_000, stepMs: 60_000, window: 0 }),
    null,
  );
  assert.equal(
    findTotpStep(RFC_SECRET, code60, { timestamp: 59_000, stepMs: 60_000, window: 0 }),
    0,
  );
  for (const secret of ['', null, undefined, 'not-base32!', '!!!!']) {
    assert.throws(() => totpCode(secret, { timestamp: 0 }), /invalid base32/, String(secret));
    assert.equal(findTotpStep(secret, '123456', { timestamp: 0 }), null, String(secret));
  }
  const short = base32Encode(Buffer.from('short'));
  const shortCode = totpCode(short, { timestamp: ALIGNED });
  assert.match(shortCode, /^\d{6}$/);
  assert.equal(verifyTotp(short, shortCode, { timestamp: ALIGNED }), true);
  const large = base32Encode(Buffer.alloc(1024, 7));
  assert.match(totpCode(large, { timestamp: 0 }), /^\d{6}$/);
  const tooLong = base32Encode(Buffer.alloc(1025, 7));
  assert.throws(() => totpCode(tooLong, { timestamp: 0 }));
  assert.equal(findTotpStep(tooLong, '123456', { timestamp: 0 }), null);
});

test('±1 窗口、window=0 与时间步边界返回精确命中 step', () => {
  const code = totpCode(RFC_SECRET, { timestamp: ALIGNED });
  const nextCode = totpCode(RFC_SECRET, { timestamp: ALIGNED + 30_000 });
  const prevCode = totpCode(RFC_SECRET, { timestamp: ALIGNED - 30_000 });
  const plus2 = totpCode(RFC_SECRET, { timestamp: ALIGNED + 60_000 });
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED, window: 0 }), STEP);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED + 29_999, window: 0 }), STEP);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED + 30_000, window: 0 }), null);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED - 30_000, window: 0 }), null);
  assert.equal(findTotpStep(RFC_SECRET, nextCode, { timestamp: ALIGNED, window: 0 }), null);
  assert.equal(findTotpStep(RFC_SECRET, nextCode, { timestamp: ALIGNED, window: 1 }), STEP + 1);
  assert.equal(findTotpStep(RFC_SECRET, prevCode, { timestamp: ALIGNED, window: 1 }), STEP - 1);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED + 30_000, window: 1 }), STEP);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED - 30_000, window: 1 }), STEP);
  assert.equal(findTotpStep(RFC_SECRET, plus2, { timestamp: ALIGNED, window: 1 }), null);
  assert.equal(findTotpStep(RFC_SECRET, plus2, { timestamp: ALIGNED, window: 2 }), STEP + 2);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: ALIGNED + 60_000 }), false);
  assert.equal(verifyTotp(RFC_SECRET, code, { timestamp: ALIGNED - 60_000 }), false);
});

test('验证码格式、非法参数与异常输入一律返回 null/false', () => {
  const code = totpCode(RFC_SECRET, { timestamp: ALIGNED });
  const spaced = `${code.slice(0, 3)}-${code.slice(3)}`;
  assert.equal(verifyTotp(RFC_SECRET, spaced, { timestamp: ALIGNED }), true);
  assert.equal(verifyTotp(RFC_SECRET, ` ${code} `, { timestamp: ALIGNED }), true);
  for (const bad of ['', '12345', '1234567', '12a456', null, undefined, {}, '１２３４５６']) {
    assert.equal(verifyTotp(RFC_SECRET, bad, { timestamp: ALIGNED }), false, String(bad));
  }
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED, window: -1 }), null);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED, window: 1.5 }), null);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED, digits: 0 }), null);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: Number.NaN }), null);
  assert.equal(findTotpStep('!!!!', code, { timestamp: ALIGNED }), null);
  assert.equal(findTotpStep('', code, { timestamp: ALIGNED }), null);
  assert.equal(findTotpStep(RFC_SECRET, code, { timestamp: ALIGNED, stepMs: Number.NaN }), null);
});

test('otpauth URL 保持 Sub-Deck/secret/SHA1/6 位/30 秒与账号编码', () => {
  const url = otpauthUrl({ account: 'admin', secret: RFC_SECRET });
  assert.equal(
    url,
    `otpauth://totp/Sub-Deck:admin?secret=${RFC_SECRET}&issuer=Sub-Deck&algorithm=SHA1&digits=6&period=30`,
  );
  const params = new URL(url).searchParams;
  assert.equal(params.get('secret'), RFC_SECRET);
  assert.equal(params.get('issuer'), 'Sub-Deck');
  assert.equal(params.get('algorithm'), 'SHA1');
  assert.equal(params.get('digits'), '6');
  assert.equal(params.get('period'), '30');
  const custom = otpauthUrl({
    issuer: 'My Issuer',
    account: 'a b@example.com',
    secret: RFC_SECRET,
  });
  assert.match(custom, /^otpauth:\/\/totp\/My%20Issuer:a%20b%40example\.com\?/);
  assert.equal(otpauthUrl({ secret: RFC_SECRET }).includes('Sub-Deck:admin'), true);
});

test('跨实例 lastStep 防重放仍生效：同一时间步换挑战被拒', () => {
  let clock = ALIGNED;
  const settings = memorySettings();
  const crypto = fakeCrypto();
  const first = createTwoFactor({ settings, crypto, now: () => clock });
  const setup = first.beginSetup('admin');
  assert.equal(setup.ok, true);
  if (!setup.ok) throw new Error('setup failed');
  assert.equal(first.confirmSetup(totpCode(setup.secret, { timestamp: clock })).ok, true);
  clock += 30_000;
  const code = totpCode(setup.secret, { timestamp: clock });
  assert.equal(first.verifyLogin(first.createChallenge(), code).ok, true);
  const restarted = createTwoFactor({ settings, crypto, now: () => clock });
  const replay = restarted.verifyLogin(restarted.createChallenge(), code);
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.reason, 'invalid_code');
  clock += 30_000;
  assert.equal(
    restarted.verifyLogin(restarted.createChallenge(), totpCode(setup.secret, { timestamp: clock }))
      .ok,
    true,
  );
});

test('静态边界：totp.ts 使用 otplib 原语，无手写 HMAC/Base32 循环与弱随机/日志', () => {
  const source = fs.readFileSync(path.join(root, 'src/modules/auth/core/totp.ts'), 'utf8');
  assert.match(source, /from 'otplib'/);
  for (const name of [
    'ScureBase32Plugin',
    'NobleCryptoPlugin',
    'createGuardrails',
    'generateSecret',
    'generateSync',
    'verifySync',
  ]) {
    assert.ok(source.includes(name), `缺少 otplib 原语 ${name}`);
  }
  for (const pattern of [
    /createHmac/,
    /timingSafeEqual/,
    /Math\.random/,
    /ALPHABET/,
    /readUInt32BE/,
    /console\./,
  ]) {
    assert.doesNotMatch(source, pattern);
  }
});
