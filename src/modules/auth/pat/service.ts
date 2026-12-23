/*
 * 管理 API 访问令牌服务（PAT，4.7.0）。
 *
 * 业务规则唯一实现：
 * - 名称 trim 后 1–40 个 Unicode 字符，拒绝 C0/DEL/Cf/Cs；未吊销名称
 *   （含已过期）不区分大小写唯一；已吊销名称可复用；
 * - 权限只允许 readonly/readwrite（省略默认 readonly，安全默认）；
 * - expiresInDays 省略/null=永不过期，否则 1–365 整数；到期 now >= expires_at 即 401；
 * - 最多 50 枚未吊销（含已过期），计数+插入在同一 BEGIN IMMEDIATE 内完成；
 * - 只存 SHA-256，不依赖 secret.key；明文只在 create() 返回值出现一次。
 */
import { HttpError } from '../../../infra/errors.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { generatePatToken, hashPatToken, PAT_MASK } from './format.js';
import { createPatRepository } from './repository.js';
import type { PatInsertRow, PatRow } from './repository.js';

export const MAX_PAT_TOKENS = 50;
export const PAT_NAME_MAX_LENGTH = 40;
export const PAT_EXPIRES_DAYS_MAX = 365;
const TOUCH_INTERVAL_MS = 60_000;
const TOUCH_MAP_LIMIT = 1_000;
// eslint-disable-next-line no-control-regex -- 有意拒绝名称中的 C0/DEL 与格式/代理字符
const NAME_FORBIDDEN = /[\u0000-\u001f\u007f]|\p{Cf}|\p{Cs}/u;
const PERMISSIONS: Set<unknown> = new Set(['readonly', 'readwrite']);
const LIMIT_MESSAGE = '令牌上限 50 枚；吊销不用的令牌后再新建。';

type PatPermission = 'readonly' | 'readwrite';
type PatStatus = 'revoked' | 'expired' | 'active';

interface PatView {
  id: number;
  name: string;
  permission: string;
  mask: string;
  status: PatStatus;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface PatCreateInput {
  name?: unknown;
  permission?: unknown;
  expiresInDays?: unknown;
}

interface PatServiceContext {
  db: PlatformDatabase;
  clock: () => number;
  repository: ReturnType<typeof createPatRepository>;
  touched: Map<number, number>;
}

function fieldError(
  path: string,
  message: string,
  status = 422,
  code = 'validation_failed',
): HttpError {
  return new HttpError(status, message, { code, fieldErrors: [{ path, message }] });
}

export function validateName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw fieldError('body.name', '名称不能为空');
  if ([...name].length > PAT_NAME_MAX_LENGTH) {
    throw fieldError('body.name', `名称需为 1–${PAT_NAME_MAX_LENGTH} 个字符`);
  }
  if (NAME_FORBIDDEN.test(name)) throw fieldError('body.name', '名称不能包含控制字符');
  return name;
}

export function validatePermission(value: unknown): PatPermission {
  if (value === undefined || value === null) return 'readonly';
  if (!PERMISSIONS.has(value)) throw fieldError('body.permission', '权限取值无效');
  // PERMISSIONS.has 已保证取值只可能是 readonly/readwrite（守卫后类型收窄）。
  return value as PatPermission;
}

export function expiresAtOf(value: unknown, now: number): string | null {
  if (value === undefined || value === null) return null;
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > PAT_EXPIRES_DAYS_MAX
  ) {
    throw fieldError('body.expiresInDays', '有效天数需为 1–365 的整数');
  }
  // Number.isInteger 已保证是整数（守卫后类型收窄）。
  return new Date(now + (value as number) * 24 * 3600 * 1000).toISOString();
}

function duplicateError(): HttpError {
  return fieldError('body.name', '名称与未吊销的令牌重复', 409, 'conflict');
}

function limitError(): HttpError {
  return new HttpError(422, LIMIT_MESSAGE, { code: 'validation_failed' });
}

function isNameUniqueError(error: unknown): boolean {
  const detail = error as { message?: unknown } | null | undefined;
  const text = String(detail?.message || '');
  return /UNIQUE constraint failed: pat_tokens\.name/i.test(text);
}

/** revoked > expired > active（已过期令牌仍占未吊销名额）。 */
export function patStatusOf(row: PatRow, now: number): PatStatus {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && now >= Date.parse(row.expires_at)) return 'expired';
  return 'active';
}

/** 列表视图：固定掩码；不含 token/hash/前缀/末四位。 */
export function patViewOf(row: PatRow, now: number): PatView {
  return {
    id: row.id,
    name: row.name,
    permission: row.permission,
    mask: PAT_MASK,
    status: patStatusOf(row, now),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    lastUsedAt: row.last_used_at ?? null,
    revokedAt: row.revoked_at ?? null,
  };
}

function rollback(ctx: { db: PlatformDatabase }): void {
  try {
    ctx.db.exec('ROLLBACK');
  } catch {
    /* 事务已被 SQLite 回滚或连接已关闭时忽略。 */
  }
}

/** 名额检查与插入在同一写事务内完成；失败回滚，不产生半条记录。 */
function insertWithinLimit(ctx: PatServiceContext, row: PatInsertRow): PatRow | undefined {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    if (ctx.repository.countActive() >= MAX_PAT_TOKENS) throw limitError();
    if (ctx.repository.findActiveByName(row.name)) throw duplicateError();
    const created = ctx.repository.insert(row);
    ctx.db.exec('COMMIT');
    return created;
  } catch (error) {
    rollback(ctx);
    if (isNameUniqueError(error)) throw duplicateError();
    throw error;
  }
}

function createPat(
  ctx: PatServiceContext,
  input: PatCreateInput,
): { token: string; item: PatView } {
  const name = validateName(input?.name);
  const permission = validatePermission(input?.permission);
  const now = ctx.clock();
  const expiresAt = expiresAtOf(input?.expiresInDays, now);
  const token = generatePatToken();
  const created = insertWithinLimit(ctx, {
    name,
    permission,
    token_hash: hashPatToken(token),
    created_at: new Date(now).toISOString(),
    expires_at: expiresAt,
  });
  if (!created) throw new TypeError('PAT 写入后回读失败');
  return { token, item: patViewOf(created, now) };
}

function listPats(ctx: PatServiceContext): {
  items: PatView[];
  meta: { max: number; activeCount: number };
} {
  const now = ctx.clock();
  const items = ctx.repository.listAll().map((row) => patViewOf(row, now));
  return {
    items,
    meta: {
      max: MAX_PAT_TOKENS,
      activeCount: items.filter((item) => item.status !== 'revoked').length,
    },
  };
}

function revokePat(
  ctx: PatServiceContext,
  id: unknown,
): { changed: boolean; previousStatus: PatStatus; item: PatView } {
  // Number.isInteger 已保证是整数（守卫后类型收窄）。
  const row =
    Number.isInteger(id) && (id as number) > 0 ? ctx.repository.findById(id as number) : null;
  if (!row) throw new HttpError(404, '资源不存在', { code: 'not_found' });
  const now = ctx.clock();
  const previousStatus = patStatusOf(row, now);
  const result = ctx.repository.revoke(row.id, new Date(now).toISOString());
  const current = result.changes > 0 ? ctx.repository.findById(row.id) : row;
  if (!current) throw new TypeError('PAT 回读失败');
  return { changed: result.changes > 0, previousStatus, item: patViewOf(current, now) };
}

const PURGE_CONFLICT_MESSAGE = '仅吊销状态的令牌可删除';

function purgeConflictError(): HttpError {
  return new HttpError(409, PURGE_CONFLICT_MESSAGE, { code: 'conflict' });
}

function purgeNotFoundError(): HttpError {
  return new HttpError(404, '资源不存在', { code: 'not_found' });
}

/**
 * 物理删除已吊销令牌：资格只看 revoked_at 是否非空，不依赖时钟。
 * 先取快照（审计/回显用），再条件 DELETE 按 changes 判定；changes=0 回读区分
 * 并发已删除（404）与资格变化（409）。revokedAt 取库内首次吊销时间原值。
 */
function purgePat(
  ctx: PatServiceContext,
  id: unknown,
): { id: number; name: string; permission: string; revokedAt: string } {
  // Number.isInteger 已保证是整数（守卫后类型收窄）；非正整数按不存在处理，与吊销一致。
  const row =
    Number.isInteger(id) && (id as number) > 0 ? ctx.repository.findById(id as number) : null;
  if (!row) throw purgeNotFoundError();
  if (!row.revoked_at) throw purgeConflictError();
  const result = ctx.repository.purgeRevoked(row.id);
  if (result.changes === 1) {
    return {
      id: row.id,
      name: row.name,
      permission: row.permission,
      revokedAt: row.revoked_at,
    };
  }
  const current = ctx.repository.findById(row.id);
  if (!current) throw purgeNotFoundError();
  if (!current.revoked_at) throw purgeConflictError();
  throw purgeNotFoundError();
}

/** 统一失败：不存在/吊销/过期都返回 null，不泄露令牌生命周期。 */
function authenticatePat(
  ctx: PatServiceContext,
  token: unknown,
): { id: number; name: string; permission: string } | null {
  const row = ctx.repository.findByHash(hashPatToken(token));
  if (!row || row.revoked_at) return null;
  if (row.expires_at && ctx.clock() >= Date.parse(row.expires_at)) return null;
  return { id: row.id, name: row.name, permission: row.permission };
}

function pruneTouched(ctx: PatServiceContext, now: number): void {
  for (const [id, at] of ctx.touched) {
    if (now - at >= TOUCH_INTERVAL_MS) ctx.touched.delete(id);
  }
}

function touchLastUsed(ctx: PatServiceContext, id: number): void {
  const now = ctx.clock();
  const last = ctx.touched.get(id);
  if (last !== undefined && now - last < TOUCH_INTERVAL_MS) return;
  if (ctx.touched.size > TOUCH_MAP_LIMIT) pruneTouched(ctx, now);
  ctx.touched.set(id, now);
  try {
    const minute = Math.floor(now / 60_000) * 60_000;
    ctx.repository.touchLastUsed(
      id,
      new Date(minute).toISOString(),
      new Date(now - TOUCH_INTERVAL_MS).toISOString(),
    );
  } catch {
    /* 最后使用写失败不阻塞认证/业务响应，也不回显错误。 */
  }
}

export function createPatService({
  db,
  clock = Date.now,
}: { db?: PlatformDatabase; clock?: () => number } = {}) {
  if (!db) throw new Error('createPatService 需要 db');
  const ctx: PatServiceContext = {
    db,
    clock: typeof clock === 'function' ? clock : Date.now,
    repository: createPatRepository({ db }),
    touched: new Map(),
  };
  return {
    create: (input: PatCreateInput) => createPat(ctx, input),
    list: () => listPats(ctx),
    revoke: (id: unknown) => revokePat(ctx, id),
    purge: (id: unknown) => purgePat(ctx, id),
    authenticate: (token: unknown) => authenticatePat(ctx, token),
    touchLastUsed: (id: number) => touchLastUsed(ctx, id),
    MAX_TOKENS: MAX_PAT_TOKENS,
  };
}
