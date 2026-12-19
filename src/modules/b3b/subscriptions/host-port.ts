/*
 * 插件宿主代理订阅适配端口：把宿主 API 操作映射到真实 Sub-Store 代理订阅
 * （经注入的仓库/引擎/共享校验/内容变更/隐藏链接逻辑），不触碰聚合语义。
 * 所有宿主调用受总预算（读写 deadline/AbortSignal）约束，超预算立即抛固定错误。
 */
import { HttpError } from '../../../infra/errors.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { UpstreamRecord } from '../substore-client.js';
import type { SubscriptionPayload } from './input.js';
import { effectiveSubscriptionState, validateSubscriptionState } from './input.js';
import type { SubscriptionEngine } from './engine.js';
import {
  activeRawName,
  cleanupRemovedEngine,
  reconcilePendingCleanup,
  triggerSubscriptionSync,
} from './engine.js';
import { hasSubscriptionContentChanged } from './content-change.js';
import { removeLocalSubscriptionData } from './links.js';
import type { SubscriptionRepository } from './repository.js';
import {
  mergeSubscriptionResponse,
  projectSubscription,
  subscriptionDefinitionKey,
  subscriptionRevision,
  type HostSubscriptionCallOptions,
  type HostSubscriptionProjection,
  type HostSubscriptionsPort,
  type SubscriptionMeta,
} from './host-model.js';
import {
  assertHostActive,
  hostDeadline,
  hostError,
  hostErrorCode,
  isHostNotFound,
  mapHostEngineError,
  mapHostSharedError,
  remainingHostTimeout,
  validateExpectedRevision,
  validateHostCreateInput,
  validateHostId,
  validateHostUpdateInput,
  type HostCreateValidation,
  type HostUpdateValidation,
} from './host-input.js';
export type {
  HostSubscriptionCallOptions,
  HostSubscriptionProjection,
  HostSubscriptionsPort,
} from './host-model.js';
export interface HostSubscriptionsPortEnv {
  db: PlatformDatabase;
  repo: SubscriptionRepository;
  engine: SubscriptionEngine;
  clock: () => number;
  lock: { tail: Promise<unknown> };
}
const DEFAULT_WRITE_TIMEOUT_MS = 30_000;
const DEFAULT_READ_TIMEOUT_MS = 10_000;
const ENGINE_TIMEOUT_MS = 20_000;
function withLock<T>(env: HostSubscriptionsPortEnv, fn: () => Promise<T>): Promise<T> {
  const next = env.lock.tail.then(fn, fn);
  env.lock.tail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
function project(
  env: HostSubscriptionsPortEnv,
  raw: UpstreamRecord,
  metaArg?: SubscriptionMeta | null,
): HostSubscriptionProjection {
  const name = String(raw?.name || '').trim();
  const meta = metaArg === undefined ? env.repo.getMeta(name) : metaArg;
  return projectSubscription(raw, env.repo.isEnabled(name), meta);
}
async function engineList(
  env: HostSubscriptionsPortEnv,
  timeoutMs?: number,
): Promise<UpstreamRecord[]> {
  if (!env.engine.configured) throw hostError('engine_unavailable');
  try {
    const raws = await env.engine.listRaw(timeoutMs);
    if (!Array.isArray(raws)) throw hostError('engine_unavailable');
    return raws;
  } catch (err) {
    if (err instanceof HttpError && hostErrorCode(err) === 'engine_unavailable') throw err;
    throw hostError('engine_unavailable');
  }
}
function rawName(raw: UpstreamRecord): string {
  return String(raw?.name || '').trim();
}
function activeRawList(env: HostSubscriptionsPortEnv, raws: UpstreamRecord[]): UpstreamRecord[] {
  const pending = new Set(env.repo.pendingCleanup().names);
  return raws.filter((raw) => {
    const name = rawName(raw);
    return Boolean(name && !pending.has(name));
  });
}
function assertEffectiveState(
  raw: UpstreamRecord,
  patch: SubscriptionPayload,
): { effective: ReturnType<typeof effectiveSubscriptionState>; patch: SubscriptionPayload } {
  const nextPatch: SubscriptionPayload = { ...patch };
  let effective: ReturnType<typeof effectiveSubscriptionState>;
  try {
    effective = effectiveSubscriptionState(raw, nextPatch);
    validateSubscriptionState(effective);
  } catch (err) {
    throw mapHostSharedError(err);
  }
  const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (nextPatch.url === undefined && effective.url !== rawUrl) nextPatch.url = effective.url;
  return { effective, patch: nextPatch };
}
async function createEngineSubscription(
  env: HostSubscriptionsPortEnv,
  validation: HostCreateValidation,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<UpstreamRecord> {
  const payload = validation.payload;
  const name = String(payload.name || '').trim();
  await reconcilePendingCleanup(env.repo, env.engine, { deadline });
  const raws = await engineList(env, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
  assertHostActive(deadline, signal);
  if (raws.some((raw) => rawName(raw) === name)) throw hostError('already_exists');
  let data: UpstreamRecord;
  try {
    data = await env.engine.create(
      payload as Record<string, unknown>,
      remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal),
    );
  } catch (err) {
    throw mapHostEngineError(err, false);
  }
  assertHostActive(deadline, signal);
  return mergeSubscriptionResponse({ name }, payload, data);
}
function applyLocalCreate(
  env: HostSubscriptionsPortEnv,
  name: string,
  enabled: boolean | undefined,
): void {
  env.repo.transaction(() => {
    env.repo.recordCreation(name);
    if (enabled === false) env.repo.setState(name, false);
    else if (!env.repo.isEnabled(name)) env.repo.setState(name, true);
  });
}
async function create(
  env: HostSubscriptionsPortEnv,
  input: unknown,
  options: HostSubscriptionCallOptions = {},
): Promise<HostSubscriptionProjection> {
  const validation = validateHostCreateInput(input);
  const name = String(validation.payload.name || '').trim();
  const deadline = hostDeadline(options, DEFAULT_WRITE_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    const merged = await createEngineSubscription(env, validation, deadline, signal);
    applyLocalCreate(env, name, validation.enabled);
    return project(env, merged);
  });
}
async function list(
  env: HostSubscriptionsPortEnv,
  options: HostSubscriptionCallOptions = {},
): Promise<HostSubscriptionProjection[]> {
  const deadline = hostDeadline(options, DEFAULT_READ_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    await reconcilePendingCleanup(env.repo, env.engine, { deadline });
    const raws = await engineList(env, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
    assertHostActive(deadline, signal);
    return activeRawList(env, raws)
      .map((raw) => project(env, raw))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  });
}
async function get(
  env: HostSubscriptionsPortEnv,
  rawId: unknown,
  options: HostSubscriptionCallOptions = {},
): Promise<HostSubscriptionProjection> {
  const id = validateHostId(rawId);
  const deadline = hostDeadline(options, DEFAULT_READ_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    await reconcilePendingCleanup(env.repo, env.engine, { deadline });
    const raws = await engineList(env, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
    assertHostActive(deadline, signal);
    const hit = activeRawName(env.repo, raws)(id);
    if (!hit) throw hostError('not_found');
    return project(env, hit.raw);
  });
}
function updateLocked(
  env: HostSubscriptionsPortEnv,
  id: string,
  expectedRevision: string,
  validation: HostUpdateValidation,
  options: HostSubscriptionCallOptions,
): Promise<HostSubscriptionProjection> {
  const deadline = hostDeadline(options, DEFAULT_WRITE_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    await reconcilePendingCleanup(env.repo, env.engine, { deadline });
    const raws = await engineList(env, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
    assertHostActive(deadline, signal);
    const hit = activeRawName(env.repo, raws)(id);
    if (!hit) throw hostError('not_found');
    const { name, raw } = hit;
    const meta = env.repo.getMeta(name);
    const currentEnabled = env.repo.isEnabled(name);
    if (subscriptionRevision(raw, currentEnabled, meta?.gen ?? 0) !== expectedRevision) {
      throw hostError('revision_conflict');
    }
    const state = assertEffectiveState(raw, validation.patch);
    const changedDef =
      subscriptionDefinitionKey(raw) !== subscriptionDefinitionKey({ ...raw, ...state.patch });
    const enabledChanged =
      validation.enabled !== undefined && validation.enabled !== currentEnabled;
    if (!changedDef && !enabledChanged) return project(env, raw, meta);
    const merged = await applyUpdate(
      env,
      { name, raw },
      state.patch,
      validation.enabled,
      enabledChanged,
      changedDef,
      deadline,
      signal,
    );
    return project(env, merged);
  });
}
async function applyUpdate(
  env: HostSubscriptionsPortEnv,
  target: { name: string; raw: UpstreamRecord },
  patch: SubscriptionPayload,
  enabled: boolean | undefined,
  enabledChanged: boolean,
  changedDef: boolean,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<UpstreamRecord> {
  let merged = target.raw;
  if (changedDef) {
    let data: UpstreamRecord;
    try {
      data = await env.engine.update(
        target.name,
        patch as Record<string, unknown>,
        remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal),
      );
    } catch (err) {
      throw mapHostEngineError(err, true);
    }
    assertHostActive(deadline, signal);
    merged = mergeSubscriptionResponse(target.raw, patch, data);
    if (hasSubscriptionContentChanged(target.raw, merged)) {
      env.repo.clearReferencedContentCaches(target.name, { includeHidden: true });
    }
  } else {
    assertHostActive(deadline, signal);
  }
  env.repo.transaction(() => {
    if (enabledChanged && enabled !== undefined) env.repo.setState(target.name, enabled);
    env.repo.recordUpdate(target.name);
  });
  return merged;
}
async function update(
  env: HostSubscriptionsPortEnv,
  rawId: unknown,
  input: unknown,
  rawExpectedRevision: unknown,
  options: HostSubscriptionCallOptions = {},
): Promise<HostSubscriptionProjection> {
  const id = validateHostId(rawId);
  const expectedRevision = validateExpectedRevision(rawExpectedRevision);
  const validation = validateHostUpdateInput(input);
  return updateLocked(env, id, expectedRevision, validation, options);
}
async function remove(
  env: HostSubscriptionsPortEnv,
  rawId: unknown,
  rawExpectedRevision: unknown,
  options: HostSubscriptionCallOptions = {},
): Promise<{ deleted: true; id: string; warnings?: string[] }> {
  const id = validateHostId(rawId);
  const expectedRevision = validateExpectedRevision(rawExpectedRevision);
  const deadline = hostDeadline(options, DEFAULT_WRITE_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    await reconcilePendingCleanup(env.repo, env.engine, { deadline });
    const raws = await engineList(env, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
    assertHostActive(deadline, signal);
    const hit = activeRawName(env.repo, raws)(id);
    if (!hit) throw hostError('not_found');
    const { name, raw } = hit;
    const meta = env.repo.getMeta(name);
    if (subscriptionRevision(raw, env.repo.isEnabled(name), meta?.gen ?? 0) !== expectedRevision) {
      throw hostError('revision_conflict');
    }
    await deleteEngineThenLocal(env, name, deadline, signal);
    assertHostActive(deadline, signal);
    const local = removeLocalSubscriptionData(env.db, env.repo, name);
    await cleanupRemovedEngine(env.repo, env.engine, name, false, local.hiddenIds, { deadline });
    const pending = env.repo.pendingCleanup();
    const pendingStill =
      pending.names.includes(name) ||
      local.hiddenIds.some((hiddenId) => pending.hiddenIds.includes(hiddenId));
    return {
      deleted: true as const,
      id,
      ...(pendingStill ? { warnings: ['engine_sync_pending'] } : {}),
    };
  });
}
async function deleteEngineThenLocal(
  env: HostSubscriptionsPortEnv,
  name: string,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  try {
    await env.engine.remove(name, remainingHostTimeout(deadline, ENGINE_TIMEOUT_MS, signal));
  } catch (err) {
    if (isHostNotFound(err)) return;
    throw mapHostEngineError(err, false);
  }
}
async function triggerSync(
  env: HostSubscriptionsPortEnv,
  rawId: unknown,
  options: HostSubscriptionCallOptions = {},
): Promise<{ ok: true; id: string; synced: true }> {
  const id = validateHostId(rawId);
  const deadline = hostDeadline(options, DEFAULT_WRITE_TIMEOUT_MS);
  const signal = options.signal;
  return withLock(env, async () => {
    assertHostActive(deadline, signal);
    try {
      const result = await triggerSubscriptionSync({ repo: env.repo, engine: env.engine }, id, {
        deadline,
      });
      assertHostActive(deadline, signal);
      return result;
    } catch (err) {
      const code = hostErrorCode(err);
      if (
        err instanceof HttpError &&
        (code === 'invalid_params' ||
          code === 'not_found' ||
          code === 'engine_unavailable' ||
          code === 'revision_conflict')
      ) {
        throw err;
      }
      throw mapHostEngineError(err, false);
    }
  });
}
export function createHostSubscriptionsPort(env: HostSubscriptionsPortEnv): HostSubscriptionsPort {
  return {
    list: (options) => list(env, options),
    get: (id, options) => get(env, id, options),
    create: (input, options) => create(env, input, options),
    update: (id, input, expectedRevision, options) =>
      update(env, id, input, expectedRevision, options),
    remove: (id, expectedRevision, options) => remove(env, id, expectedRevision, options),
    triggerSync: (id, options) => triggerSync(env, id, options),
  };
}
