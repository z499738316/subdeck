/*
 * B3b resources AI：上游密钥池（ai_upstream_keys 唯一事实源）、reveal、只读预算、
 * 单密钥测试。状态（in-flight）按服务实例持有，不使用模块级单例。
 */
import { HttpError } from '../../../infra/errors.js';
import { maskSecret } from '../../../infra/passwords.js';
import { budgetPayload, parseAiBudget } from '../../../shared/ai/budget-config.js';
import { testAiUpstreamKey } from '../../ai-gateway/test/service.js';
import { aiView } from './view.js';
import { readBudgetUsage } from './repository.js';
import { AI_UPSTREAM_KEY_MAX, countKeys, nextSort } from './key-change.js';
import type { KeyChangeCrypto } from './key-change.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type { ResourceRow } from './repository.js';
import type { FetchLike } from './service.js';

/** ai_upstream_keys 行（唯一事实源；key_cipher 永不返回）。 */
export interface AiUpstreamKeyRow extends SqlRow {
  id: number;
  resource_id: number;
  name: string;
  key_cipher: string;
  key_prefix: string;
  enabled: number;
  weight: number;
  sort: number;
  last_used_at: string | null;
  cooldown_until: string | null;
  failure_count: number;
  last_error_code: string | null;
  created_at: string;
}

export interface AiKeyInput {
  name?: unknown;
  key?: unknown;
  enabled?: unknown;
  [key: string]: unknown;
}

export interface AiKeyTestInput {
  modelRowId?: unknown;
  [key: string]: unknown;
}

export interface KeyTestOpts {
  timeoutMs?: number;
  fetchImpl?: FetchLike | null;
}

export interface KeyTestResult {
  ok: boolean;
  kind: string;
  status: number;
  message: string;
  errorKind: string;
  durationMs: number;
  key: unknown;
}

export interface KeyTestRunner {
  state(): { inFlight: number; globalInFlight: number };
  test(
    db: PlatformDatabase,
    crypto: KeyChangeCrypto,
    resource: ResourceRow,
    keyId: unknown,
    input?: AiKeyTestInput,
    now?: number,
  ): Promise<KeyTestResult>;
}

export interface KeyView {
  id: number;
  name?: string;
  keyPrefix: string;
  enabled: boolean;
  weight: number;
  sort: number;
  lastUsedAt: string;
  cooldownUntil: string;
  failureCount: number;
  lastErrorCode: string;
  createdAt?: string;
  [key: string]: unknown;
}

const KEY_TEST_GLOBAL_LIMIT = 4;
const KEY_NAME_MAX = 60;
const KEY_MAX_LENGTH = 4096;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符
export function enabledKeyCount(db: PlatformDatabase, resourceId: unknown): number {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
      .get(Number(resourceId))?.n,
  );
}
export function hasEnabledKey(db: PlatformDatabase, resourceId: unknown): boolean {
  return enabledKeyCount(db, resourceId) > 0;
}
function keyView(row: AiUpstreamKeyRow, now = Date.now()): KeyView {
  const cooling = row.cooldown_until ? Date.parse(row.cooldown_until) > now : false;
  return {
    id: Number(row.id),
    name: row.name,
    keyPrefix: row.key_prefix || '',
    enabled: Boolean(row.enabled),
    weight: Number(row.weight) || 10,
    sort: Number(row.sort) || 0,
    lastUsedAt: row.last_used_at || '',
    cooldownUntil: cooling && row.cooldown_until ? row.cooldown_until : '',
    failureCount: Number(row.failure_count) || 0,
    lastErrorCode: cooling ? row.last_error_code || '' : '',
    createdAt: row.created_at,
  };
}
export function listKeys(db: PlatformDatabase, resource: ResourceRow, now = Date.now()) {
  const rows = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC')
    .all(Number(resource.id)) as AiUpstreamKeyRow[];
  return {
    items: rows.map((row) => keyView(row, now)),
    max: AI_UPSTREAM_KEY_MAX,
    count: rows.length,
    enabledCount: rows.filter((row) => Boolean(row.enabled)).length,
    resource: { id: Number(resource.id), name: resource.name },
  };
}
function requireAi(row: ResourceRow | null | undefined): ResourceRow {
  if (!row) throw new HttpError(404, 'AI 模型不存在', { code: 'not_found' });
  if (row.kind !== 'ai_model') {
    throw new HttpError(400, '该资源不是 AI 模型', { code: 'validation_failed' });
  }
  return row;
}
export function assertAiResource(row: ResourceRow | null | undefined): ResourceRow {
  return requireAi(row);
}
function readName(
  value: unknown,
  errors: string[],
  { required = false }: { required?: boolean } = {},
): string {
  const text = String(value ?? '').trim();
  if (!text) {
    if (required) errors.push('名称必须为 1–60 个字符，且不能包含控制字符');
    return '';
  }
  if (text.length > KEY_NAME_MAX || CONTROL_PATTERN.test(text)) {
    errors.push('名称必须为 1–60 个字符，且不能包含控制字符');
    return '';
  }
  return text;
}
function readSecret(value: unknown): { error?: string; key?: string } {
  const key = String(value ?? '').trim();
  if (!key) return { error: '密钥不能为空' };
  if (key.length > KEY_MAX_LENGTH) return { error: `密钥不能超过 ${KEY_MAX_LENGTH} 个字符` };
  if (/\s/.test(key)) return { error: '密钥不能包含空白字符' };
  return { key };
}
function invalid(message: string) {
  return new HttpError(422, message, {
    code: 'invalid_upstream_key',
    fieldErrors: [{ path: 'body.key', message }],
  });
}
function duplicate() {
  return new HttpError(409, '该密钥已存在', {
    code: 'conflict',
    fieldErrors: [{ path: 'body.key', message: '该密钥已存在' }],
  });
}
function findKeyRow(
  db: PlatformDatabase,
  resourceId: unknown,
  keyId: unknown,
): AiUpstreamKeyRow | null {
  return (
    (db
      .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
      .get(Number(keyId), Number(resourceId)) as AiUpstreamKeyRow | undefined) || null
  );
}
export function createKey(
  db: PlatformDatabase,
  crypto: KeyChangeCrypto,
  resource: ResourceRow,
  input: AiKeyInput = {},
  now = Date.now(),
): KeyView {
  requireAi(resource);
  const errors: string[] = [];
  const name = readName(input.name, errors) || `密钥 ${countKeys(db, resource.id) + 1}`;
  const secret = readSecret(input.key);
  if (secret.error) errors.push(secret.error);
  if (errors.length) throw invalid(errors[0]);
  if (countKeys(db, resource.id) >= AI_UPSTREAM_KEY_MAX) {
    throw new HttpError(409, `每个 AI 模型最多 ${AI_UPSTREAM_KEY_MAX} 个上游密钥`, {
      code: 'too_many_upstream_keys',
    });
  }
  const cipher = crypto.encryptSecret(secret.key);
  const existing = db
    .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?')
    .all(Number(resource.id)) as Array<{ key_cipher: string }>;
  if (existing.some((row) => crypto.decryptSecret(row.key_cipher) === secret.key)) {
    throw duplicate();
  }
  const result = db
    .prepare(
      `INSERT INTO ai_upstream_keys
        (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       VALUES (?, ?, ?, ?, ?, 10, ?, ?)`,
    )
    .run(
      Number(resource.id),
      name,
      cipher,
      maskSecret(secret.key),
      input.enabled === false ? 0 : 1,
      nextSort(db, resource.id),
      new Date(now).toISOString(),
    );
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
    .get(result.lastInsertRowid) as AiUpstreamKeyRow;
  return keyView(row, now);
}
function lastEnabledError() {
  return new HttpError(409, '至少保留 1 个启用的密钥；可先新增一个或选择「上游不需要鉴权」', {
    code: 'last_enabled_upstream_key',
  });
}
export function updateKey(
  db: PlatformDatabase,
  crypto: KeyChangeCrypto,
  resource: ResourceRow,
  keyId: unknown,
  input: AiKeyInput = {},
  now = Date.now(),
): KeyView {
  requireAi(resource);
  const row = findKeyRow(db, resource.id, keyId);
  if (!row) throw new HttpError(404, '上游密钥不存在', { code: 'not_found' });
  const errors: string[] = [];
  const name =
    input.name === undefined ? row.name : readName(input.name, errors, { required: true });
  const enabled = input.enabled === undefined ? Boolean(row.enabled) : input.enabled;
  if (typeof enabled !== 'boolean') errors.push('启用状态必须是布尔值');
  const hasNewKey = input.key !== undefined && input.key !== null && String(input.key).trim();
  const secret = hasNewKey ? readSecret(input.key) : { key: '' };
  if (secret.error) errors.push(secret.error);
  if (errors.length) throw invalid(errors[0]);
  if (row.enabled && !enabled && enabledKeyCount(db, resource.id) <= 1) throw lastEnabledError();
  const cipher = hasNewKey ? crypto.encryptSecret(secret.key) : row.key_cipher;
  if (hasNewKey) {
    const others = db
      .prepare('SELECT id, key_cipher FROM ai_upstream_keys WHERE resource_id = ? AND id <> ?')
      .all(Number(resource.id), Number(row.id)) as Array<{ id: number; key_cipher: string }>;
    if (others.some((item) => crypto.decryptSecret(item.key_cipher) === secret.key)) {
      throw duplicate();
    }
  }
  db.prepare(
    `UPDATE ai_upstream_keys SET name = ?, key_cipher = ?, key_prefix = ?, enabled = ?,
       cooldown_until = ${hasNewKey ? 'NULL' : 'cooldown_until'},
       failure_count = ${hasNewKey ? '0' : 'failure_count'},
       last_error_code = ${hasNewKey ? "''" : 'last_error_code'}
     WHERE id = ? AND resource_id = ?`,
  ).run(
    name,
    cipher,
    hasNewKey ? maskSecret(secret.key) : row.key_prefix,
    enabled ? 1 : 0,
    Number(row.id),
    Number(resource.id),
  );
  return keyView(
    db
      .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
      .get(Number(row.id)) as AiUpstreamKeyRow,
    now,
  );
}
export function deleteKey(db: PlatformDatabase, resource: ResourceRow, keyId: unknown): KeyView {
  requireAi(resource);
  const row = findKeyRow(db, resource.id, keyId);
  if (!row) throw new HttpError(404, '上游密钥不存在', { code: 'not_found' });
  if (row.enabled && enabledKeyCount(db, resource.id) <= 1) throw lastEnabledError();
  db.prepare('DELETE FROM ai_upstream_keys WHERE id = ? AND resource_id = ?').run(
    Number(row.id),
    Number(resource.id),
  );
  return keyView(row);
}
export function orderKeys(
  db: PlatformDatabase,
  resource: ResourceRow,
  ids: unknown,
  now = Date.now(),
) {
  requireAi(resource);
  if (!Array.isArray(ids)) {
    throw new HttpError(422, '排序列表必须是密钥 ID 数组', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.ids', message: '必须是数组' }],
    });
  }
  const order = ids.filter((id: number) => Number.isSafeInteger(id) && id > 0);
  if (order.length !== ids.length || new Set(order).size !== order.length) {
    throw new HttpError(422, '排序列表必须是现有全部密钥 ID 的排列（不重不漏）', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.ids', message: '不重不漏' }],
    });
  }
  const existing = (
    db
      .prepare('SELECT id FROM ai_upstream_keys WHERE resource_id = ?')
      .all(Number(resource.id)) as Array<{ id: number }>
  ).map((row) => Number(row.id));
  const existingSet = new Set(existing);
  if (order.length !== existing.length || order.some((id) => !existingSet.has(id))) {
    throw new HttpError(422, '排序列表必须是现有全部密钥 ID 的排列（不重不漏）', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.ids', message: '不重不漏' }],
    });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare(
      'UPDATE ai_upstream_keys SET sort = ? WHERE id = ? AND resource_id = ?',
    );
    order.forEach((id, index) => update.run(index, id, Number(resource.id)));
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务未开始或已结束 */
    }
    throw new HttpError(500, '保存密钥排序失败', { code: 'internal_error' });
  }
  return listKeys(db, resource, now);
}

/** reveal：读第一把启用密钥；无 key 返回空结构（审计由路由写）。 */
export function revealKey(db: PlatformDatabase, crypto: KeyChangeCrypto, resource: ResourceRow) {
  requireAi(resource);
  const row = db
    .prepare(
      `SELECT * FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1
        ORDER BY sort ASC, id ASC LIMIT 1`,
    )
    .get(Number(resource.id)) as AiUpstreamKeyRow;
  if (!row) return { apiKey: '', keyId: null, keyName: '', enabled: false };
  const apiKey = crypto.decryptSecret(row.key_cipher);
  if (apiKey == null) {
    throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  }
  return {
    apiKey,
    keyId: Number(row.id),
    keyName: row.name,
    enabled: Boolean(row.enabled),
  };
}
export function budgetView(db: PlatformDatabase, resource: ResourceRow, now = Date.now()) {
  requireAi(resource);
  return {
    budget: budgetPayload(parseAiBudget(resource.ai_budget || '')),
    usage: {
      day: readBudgetUsage(db, 'model', resource.id, 'day', now),
      month: readBudgetUsage(db, 'model', resource.id, 'month', now),
    },
    readOnly: true,
  };
}

/*
 * 资源创建/更新提交 ai.apiKey / clearKey 时同步密钥池。
 * prepare/apply 拆在 key-change.js：先校验/加密，再由调用方与资源行同事务写入。
 */
export {
  AI_UPSTREAM_KEY_MAX,
  applyResourceKeyChange,
  applyResourceKeyPlan,
  prepareResourceKeyChange,
} from './key-change.js';
function keyViewForResource(
  db: PlatformDatabase,
  resourceId: unknown,
  keyId: unknown,
  now: number,
): KeyView | null {
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyId), Number(resourceId)) as AiUpstreamKeyRow | undefined;
  return row ? keyView(row, now) : null;
}

/** 每服务实例的密钥测试状态与执行器；fetchImpl 透传单密钥测试 seam。 */
export function createKeyTestRunner({ timeoutMs = 30_000, fetchImpl = null }: KeyTestOpts = {}) {
  const inFlight = new Set<string>();
  let globalInFlight = 0;
  return {
    state() {
      return { inFlight: inFlight.size, globalInFlight };
    },
    async test(db, crypto, resource, keyId, input = {}, now = Date.now()) {
      requireAi(resource);
      const flight = `${Number(resource.id)}:${Number(keyId)}`;
      if (inFlight.has(flight)) {
        throw new HttpError(409, '这把密钥正在测试中', { code: 'upstream_key_test_in_flight' });
      }
      if (globalInFlight >= KEY_TEST_GLOBAL_LIMIT) {
        throw new HttpError(409, '密钥测试请求过多，请稍后再试', {
          code: 'upstream_key_test_busy',
        });
      }
      const row = findKeyRow(db, resource.id, keyId);
      if (!row) throw new HttpError(404, '上游密钥不存在', { code: 'not_found' });
      const apiKey = crypto.decryptSecret(row.key_cipher);
      if (apiKey == null) {
        throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
      }
      inFlight.add(flight);
      globalInFlight += 1;
      const started = Date.now();
      try {
        const config = { ...aiView(resource, { hasKey: true }), allowPrivate: true };
        const result = await testAiUpstreamKey({
          config,
          apiKey,
          modelRowId: input?.modelRowId,
          timeoutMs,
          ...(fetchImpl ? { fetchImpl } : {}),
        } as Parameters<typeof testAiUpstreamKey>[0]);
        if (result.ok) {
          db.prepare(
            `UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0,
               last_error_code = '' WHERE id = ? AND resource_id = ?`,
          ).run(Number(row.id), Number(resource.id));
        }
        const durationMs = Number(result.latencyMs) || Date.now() - started;
        return {
          ok: Boolean(result.ok),
          kind: result.ok ? 'success' : result.errorKind || 'network',
          status: Number(result.status) || 0,
          message: result.ok ? '测试成功' : '测试失败',
          errorKind: result.errorKind || '',
          durationMs,
          key: keyViewForResource(db, resource.id, row.id, now),
        };
      } finally {
        inFlight.delete(flight);
        globalInFlight -= 1;
      }
    },
  } satisfies KeyTestRunner;
}
