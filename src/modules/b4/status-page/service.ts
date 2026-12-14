import crypto from 'node:crypto';
import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { conflict } from '../common/errors.js';
import { randomBase62 } from '../../../shared/base62.js';
import type { B4Crypto } from '../common/crypto.js';
import type { StatusPageSettings, StatusPageStore } from './store.js';
import { createStatusPageStore, STATUS_PAGE_KEYS, STATUS_PAGE_PATH_PREFIX } from './store.js';

/*
 * 3.0-B4 状态页管理服务。
 *
 * - GET 视图不含完整 token/密文；reveal 是唯一明文入口（409 未配置 / 503 key 不可用）；
 * - PUT 两字段严格布尔（由 schema 保证），首次启用生成 slug；tokenRequired 首次为真
 *   生成 spt_ token；关闭后重新启用重置 slug 并轮换已有 token（旧分享链接不复活）；
 * - rotate 只换 token、slug 不变；reset 只换 slug、旧分享链接立即 404；
 * - 先加密再写设置，key 不可用时 503 且不留下半套凭据。
 */

export interface StatusPageView {
  enabled: boolean;
  tokenRequired: boolean;
  path: string;
  tokenHint: string;
}

interface StatusPageUpdateInput {
  enabled?: unknown;
  tokenRequired?: unknown;
}

interface StatusPageServiceDeps {
  db: PlatformDatabase;
  crypto: B4Crypto;
  clock?: () => unknown;
}

function generateSlug(existing: string): string {
  let slug: string;
  do {
    slug = `sp-${crypto.randomBytes(16).toString('hex')}`;
  } while (slug === existing);
  return slug;
}

function generateToken(): string {
  return `spt_${randomBase62(32)}`;
}

function view(settings: StatusPageSettings): StatusPageView {
  return {
    enabled: Boolean(settings.enabled),
    tokenRequired: Boolean(settings.tokenRequired),
    path: settings.slug ? `${STATUS_PAGE_PATH_PREFIX}${settings.slug}` : '',
    tokenHint: settings.tokenHint || '',
  };
}

function assertCanEncrypt(store: StatusPageStore, cryptoAdapter: B4Crypto): void {
  const sample = store.readStatusPageSettings().tokenCipher;
  if (!cryptoAdapter.keyPresent) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  if (sample && cryptoAdapter.decrypt(sample) === null) {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

function newCipher(
  store: StatusPageStore,
  cryptoAdapter: B4Crypto,
  token: string,
): { cipher: string; hint: string } {
  assertCanEncrypt(store, cryptoAdapter);
  return {
    cipher: cryptoAdapter.encrypt(token),
    hint: `${token.slice(0, 4)}…${token.slice(-4)}`,
  };
}

function applyUpdate(
  store: StatusPageStore,
  cryptoAdapter: B4Crypto,
  { enabled, tokenRequired }: StatusPageUpdateInput,
) {
  const current = store.readStatusPageSettings();
  // 已有密文时先验证当前 key 可用；否则关闭再启用/改开关会把不可解密的密文留下并 200。
  if (current.tokenCipher) assertCanEncrypt(store, cryptoAdapter);
  const reenabling = enabled && !current.enabled;
  let slug = current.slug;
  let tokenCipher = current.tokenCipher;
  let tokenHint = current.tokenHint;
  if (enabled && (!slug || reenabling)) slug = generateSlug(slug);
  let rotatedToken = false;
  if ((tokenRequired && !tokenCipher) || (reenabling && tokenCipher)) {
    const created = newCipher(store, cryptoAdapter, generateToken());
    tokenCipher = created.cipher;
    tokenHint = created.hint;
    rotatedToken = true;
  }
  // 多字段设置一次事务提交：任一写失败不得留下半套 slug/token/开关。
  store.withTransaction(() => {
    if (slug !== current.slug) store.writeStatusPageSetting(STATUS_PAGE_KEYS.slug, slug);
    if (tokenCipher !== current.tokenCipher) {
      store.writeStatusPageSetting(STATUS_PAGE_KEYS.tokenCipher, tokenCipher);
      store.writeStatusPageSetting(STATUS_PAGE_KEYS.tokenHint, tokenHint);
    }
    store.writeStatusPageSetting(STATUS_PAGE_KEYS.enabled, enabled ? '1' : '0');
    store.writeStatusPageSetting(STATUS_PAGE_KEYS.tokenRequired, tokenRequired ? '1' : '0');
  });
  return {
    view: view(store.readStatusPageSettings()),
    reenabling,
    resetSlug: slug !== current.slug,
    rotatedToken,
    previousHadToken: Boolean(current.tokenCipher),
  };
}

function revealToken(store: StatusPageStore, cryptoAdapter: B4Crypto) {
  const settings = store.readStatusPageSettings();
  if (!settings.tokenCipher) throw conflict('状态页 Token 未启用');
  if (!cryptoAdapter.keyPresent) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  const token = cryptoAdapter.decrypt(settings.tokenCipher);
  if (typeof token !== 'string' || !token) {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
  return { token };
}

function rotateToken(store: StatusPageStore, cryptoAdapter: B4Crypto) {
  const token = generateToken();
  const created = newCipher(store, cryptoAdapter, token);
  store.withTransaction(() => {
    store.writeStatusPageSetting(STATUS_PAGE_KEYS.tokenCipher, created.cipher);
    store.writeStatusPageSetting(STATUS_PAGE_KEYS.tokenHint, created.hint);
  });
  return { view: view(store.readStatusPageSettings()) };
}

function resetSlug(store: StatusPageStore) {
  const settings = store.readStatusPageSettings();
  store.writeStatusPageSetting(STATUS_PAGE_KEYS.slug, generateSlug(settings.slug));
  return { view: view(store.readStatusPageSettings()) };
}

export function createStatusPageServices({
  db,
  crypto: cryptoAdapter,
  clock = Date.now,
}: StatusPageServiceDeps) {
  if (!db) throw new Error('createStatusPageServices 需要 db');
  if (!cryptoAdapter) throw new Error('createStatusPageServices 需要 crypto');
  const store = createStatusPageStore({ db, crypto: cryptoAdapter });
  return {
    store,
    get: () => ({ view: view(store.readStatusPageSettings()) }),
    update: (input: StatusPageUpdateInput) => applyUpdate(store, cryptoAdapter, input),
    reveal: () => revealToken(store, cryptoAdapter),
    rotateToken: () => rotateToken(store, cryptoAdapter),
    resetSlug: () => resetSlug(store),
    view,
    nowMs: () => Number(clock()),
  };
}
