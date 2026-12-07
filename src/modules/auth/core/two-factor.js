/*
 * 管理员两步验证：TOTP 密钥 AES-256-GCM 加密存 settings，恢复码用 secret.key
 * 做 HMAC-SHA256（80 bit 随机码）；登录挑战用 secret.key 签名，5 分钟有效、
 * 成功一次即作废、单挑战失败 5 次作废。
 * 所有失败只返回固定 reason，不区分过期/篡改/用过的挑战，避免探测。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { findTotpStep, generateTotpSecret, otpauthUrl, verifyTotp, TOTP_ISSUER } from './totp.js';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ENTRIES = 5000;
const CHALLENGE_MAX_FAILURES = 5;
const RECOVERY_COUNT = 10;
const RECOVERY_LENGTH = 16;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEYS = Object.freeze({
  enabled: 'auth_2fa_enabled',
  secret: 'auth_2fa_secret_cipher',
  pending: 'auth_2fa_pending_cipher',
  recovery: 'auth_2fa_recovery',
  lastStep: 'auth_2fa_last_step',
});

function iso(ms) {
  return new Date(ms).toISOString();
}

function normalizeRecovery(code) {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

function hashRecovery(code, key) {
  return createHmac('sha256', key || '')
    .update(normalizeRecovery(code))
    .digest('hex');
}

function sameHash(left, right) {
  const a = Buffer.from(String(left || ''), 'hex');
  const b = Buffer.from(String(right || ''), 'hex');
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function createRecoveryCodes() {
  const codes = [];
  for (let index = 0; index < RECOVERY_COUNT; index += 1) {
    const bytes = randomBytes(RECOVERY_LENGTH);
    let text = '';
    for (const byte of bytes) text += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    codes.push(`${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8, 12)}-${text.slice(12)}`);
  }
  return codes;
}

function readRecovery(settings) {
  try {
    const parsed = JSON.parse(settings.get(KEYS.recovery) || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item.hash === 'string')
      : [];
  } catch {
    return [];
  }
}

function remainingRecovery(settings) {
  return readRecovery(settings).filter((item) => !item.usedAt).length;
}

function decryptSecret(crypto, cipher) {
  if (!cipher) return '';
  try {
    return String(crypto.decryptSecret(cipher) || '');
  } catch {
    return '';
  }
}

function readSecret({ settings, crypto }) {
  return decryptSecret(crypto, settings.get(KEYS.secret));
}

function writeAll(settings, entries) {
  const apply = () => {
    for (const [key, value] of entries) settings.set(key, value);
  };
  if (typeof settings.transaction === 'function') settings.transaction(apply);
  else apply();
}

function pruneChallenges(used, failures, now) {
  for (const [nonce, expires] of used) {
    if (expires <= now) used.delete(nonce);
  }
  for (const [nonce, entry] of failures) {
    if (!entry || entry.expires <= now) failures.delete(nonce);
  }
  while (used.size > CHALLENGE_MAX_ENTRIES) {
    used.delete(used.keys().next().value);
  }
  while (failures.size > CHALLENGE_MAX_ENTRIES) {
    failures.delete(failures.keys().next().value);
  }
}

function challengePayload(now) {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      n: randomBytes(16).toString('hex'),
      e: now + CHALLENGE_TTL_MS,
    }),
    'utf8',
  ).toString('base64url');
}

function signChallenge(key, body) {
  return createHmac('sha256', key).update(body).digest('base64url');
}

function createChallenge({ crypto, now }) {
  if (!crypto?.key) return '';
  const body = challengePayload(now());
  return `${body}.${signChallenge(crypto.key, body)}`;
}

function verifyChallenge({ crypto, used, failures, now }, token) {
  if (!crypto?.key) return { ok: false, reason: 'unavailable' };
  const parts = String(token ?? '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'invalid_challenge' };
  }
  const [body, signature] = parts;
  const expected = signChallenge(crypto.key, body);
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: 'invalid_challenge' };
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_challenge' };
  }
  const current = now();
  if (!data || data.v !== 1 || typeof data.n !== 'string' || Number(data.e) <= current) {
    return { ok: false, reason: 'invalid_challenge' };
  }
  pruneChallenges(used, failures, current);
  if (used.has(data.n)) return { ok: false, reason: 'invalid_challenge' };
  return { ok: true, nonce: data.n, expires: Number(data.e) };
}

function recordChallengeFailure({ used, failures, now }, nonce, expires) {
  const current = failures.get(nonce) || { count: 0, expires };
  current.count += 1;
  current.expires = expires;
  if (current.count >= CHALLENGE_MAX_FAILURES) {
    used.set(nonce, expires);
    failures.delete(nonce);
    return;
  }
  failures.set(nonce, current);
  pruneChallenges(used, failures, now());
}

function consumeRecovery({ settings, crypto, now }, code) {
  const list = readRecovery(settings);
  const target = hashRecovery(code, crypto?.key);
  let matched = false;
  for (const item of list) {
    if (!item.usedAt && sameHash(item.hash, target)) {
      item.usedAt = iso(now());
      matched = true;
      break;
    }
  }
  if (!matched) return { ok: false, reason: 'invalid_code' };
  settings.set(KEYS.recovery, JSON.stringify(list));
  return { ok: true, remaining: list.filter((item) => !item.usedAt).length };
}

function beginSetup({ settings, crypto, account }) {
  if (!crypto?.key) return { ok: false, reason: 'unavailable' };
  // 已启用时换绑必须走关闭流程（密码 + 现有验证码），避免会话被劫持后静默换绑。
  if (readSecret({ settings, crypto })) return { ok: false, reason: 'already_enabled' };
  const secret = generateTotpSecret();
  settings.set(KEYS.pending, crypto.encryptSecret(secret));
  return { ok: true, secret, otpauthUrl: otpauthUrl({ issuer: TOTP_ISSUER, account, secret }) };
}

function confirmSetup({ settings, crypto, now }, code) {
  const cipher = settings.get(KEYS.pending);
  if (!cipher) return { ok: false, reason: 'no_pending' };
  const secret = decryptSecret(crypto, cipher);
  if (!secret) return { ok: false, reason: 'unavailable' };
  const step = findTotpStep(secret, code, { timestamp: now() });
  if (step === null) return { ok: false, reason: 'invalid_code' };
  const recoveryCodes = createRecoveryCodes();
  writeAll(settings, [
    [KEYS.secret, cipher],
    [
      KEYS.recovery,
      JSON.stringify(recoveryCodes.map((item) => ({ hash: hashRecovery(item, crypto.key) }))),
    ],
    [KEYS.enabled, '1'],
    [KEYS.pending, ''],
    [KEYS.lastStep, String(step)],
  ]);
  return { ok: true, recoveryCodes };
}

function disable({ settings, crypto, now }, code) {
  const secret = readSecret({ settings, crypto });
  if (!secret) return { ok: false, reason: 'not_enabled' };
  const valid = verifyTotp(secret, code, { timestamp: now() });
  const recovery = valid ? null : consumeRecovery({ settings, crypto, now }, code);
  if (!valid && !recovery?.ok) return { ok: false, reason: 'invalid_code' };
  writeAll(settings, [
    [KEYS.enabled, ''],
    [KEYS.secret, ''],
    [KEYS.pending, ''],
    [KEYS.recovery, ''],
    [KEYS.lastStep, ''],
  ]);
  return { ok: true };
}

function status({ settings, crypto, used, failures, now }) {
  pruneChallenges(used, failures, now());
  const secret = decryptSecret(crypto, settings.get(KEYS.secret));
  const flag = settings.get(KEYS.enabled) === '1';
  return {
    available: Boolean(crypto?.key),
    required: flag || Boolean(secret),
    enabled: Boolean(secret),
    configured: Boolean(secret),
    recoveryCodesRemaining: remainingRecovery(settings),
    pending: Boolean(settings.get(KEYS.pending)),
  };
}

function verifyLogin(ctx, challenge, code) {
  const { settings, crypto, used, failures, now } = ctx;
  const parsed = verifyChallenge(ctx, challenge);
  if (!parsed.ok) return parsed;
  const secret = readSecret({ settings, crypto });
  if (!secret) return { ok: false, reason: 'not_enabled' };
  const step = findTotpStep(secret, code, { timestamp: now() });
  if (step !== null) {
    const last = Number(settings.get(KEYS.lastStep)) || 0;
    if (step <= last) {
      recordChallengeFailure(ctx, parsed.nonce, parsed.expires);
      return { ok: false, reason: 'invalid_code' };
    }
    settings.set(KEYS.lastStep, String(step));
    used.set(parsed.nonce, parsed.expires);
    failures.delete(parsed.nonce);
    return { ok: true, recoveryUsed: false, remaining: remainingRecovery(settings) };
  }
  const recovery = consumeRecovery(ctx, code);
  if (!recovery.ok) {
    recordChallengeFailure(ctx, parsed.nonce, parsed.expires);
    return { ok: false, reason: 'invalid_code' };
  }
  used.set(parsed.nonce, parsed.expires);
  failures.delete(parsed.nonce);
  return { ok: true, recoveryUsed: true, remaining: recovery.remaining };
}

export function createTwoFactor({ settings, crypto = null, now = () => Date.now() } = {}) {
  const used = new Map();
  const failures = new Map();
  const ctx = { settings, crypto, used, failures, now };
  return {
    status: () => status(ctx),
    createChallenge: () => createChallenge(ctx),
    verifyLogin: (challenge, code) => verifyLogin(ctx, challenge, code),
    beginSetup: (account) => beginSetup({ settings, crypto, account }),
    confirmSetup: (code) => confirmSetup(ctx, code),
    disable: (code) => disable(ctx, code),
  };
}
