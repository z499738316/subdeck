/* AI 模型测试/拉取（注入 3.0 db + 平台 crypto + fetch seam；响应不含 key/URL/正文）。 */
import { HttpError } from '../../../infra/errors.js';
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';
import { aiView, normalizeAiModelConfig } from '../../b3b/service.js';
import {
  AiUpstreamError,
  fetchAiUpstream,
  readResponseText,
  testAiUpstream,
} from '../../ai-gateway/b3c-admin/service.js';
import { findResourceRowById } from '../repository.js';
import type { B3cResourceRow } from '../repository.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

const BASE_URL_MAX = 2048;
const API_KEY_MAX = 4096;
const MODELS_MAX = 1000;
const FETCH_MODELS_TIMEOUT_MS = 15_000;
// 01 §8：AI 测试每端点 60s；另设总 deadline 防止多端点串行无限放大（B3c 管理员测试）。
const TEST_ENDPOINT_TIMEOUT_MS = 60_000;
const TEST_TOTAL_DEADLINE_MS = 180_000;
const MAX_UPSTREAM_BYTES = 32 * 1024 * 1024;
const EMPTY_MESSAGE = '上游没有返回模型。';

/** ai_upstream_keys 行（key_cipher 原值传给 decryptSecret，保持 null/undefined 语义）。 */
interface AiKeyRow extends SqlRow {
  key_cipher: string | null;
}

/** 平台加密 seam：解密失败返回 null（固定 500 映射）。 */
export interface AiDecryptor {
  decryptSecret(payload: unknown): string | null;
}

/** 注入错误的最小只读形状（上游错误状态/重试标记）。 */
interface UpstreamErrorLike {
  message?: unknown;
  status?: unknown;
  upstreamStatus?: unknown;
  retryable?: unknown;
  extra?: { code?: unknown } | null;
}

/** infra/errors JS seam：HttpError.extra 的固定错误码读取（类型层收窄，运行期不变）。 */
interface HttpErrorLike extends HttpError {
  extra: { code?: unknown } | null;
}

/** ai-gateway/internal/upstream-fetch JS seam 的调用入参（signal 在 base 调用中缺省）。 */
interface FetchAiUpstreamInput {
  ai?: unknown;
  apiKey?: unknown;
  body?: unknown;
  stream?: unknown;
  signal?: unknown;
  timeoutMs?: number;
  method?: string;
  endpointPath?: string;
  fetchImpl?: unknown;
  clientHeaders?: unknown;
}

/** ai-gateway/test-upstream JS seam 的调用入参（signal 在 base 调用中缺省）。 */
interface TestUpstreamInput {
  resource?: unknown;
  ai?: unknown;
  apiKey?: unknown;
  signal?: unknown;
  resolveKey?: (id: unknown) => unknown;
  fetchImpl?: unknown;
  endpointTimeoutMs?: number;
  deadlineAt?: number;
  now?: () => number;
}

export interface AiModelTestInput {
  resourceId?: unknown;
  ai?: unknown;
}

export interface AiFetchModelsInput {
  resourceId?: unknown;
  baseUrl?: unknown;
  auth?: unknown;
  apiKey?: unknown;
}

export interface AiModelServiceOptions {
  db?: PlatformDatabase;
  crypto?: AiDecryptor;
  fetchImpl?: unknown;
  clock?: () => number;
  testDeadlineMs?: unknown;
  testEndpointTimeoutMs?: unknown;
}

interface AiModelContext {
  db: PlatformDatabase;
  crypto: AiDecryptor;
  fetchImpl: unknown;
  clock: () => number;
  testDeadlineMs: number;
  testEndpointTimeoutMs: number;
}

function enabledKeyRow(db: PlatformDatabase, resourceId: unknown): AiKeyRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM ai_upstream_keys
         WHERE resource_id = ? AND enabled = 1
         ORDER BY sort ASC, id ASC LIMIT 1`,
      )
      .get(Number(resourceId)) as AiKeyRow | undefined) || null
  );
}

function hasEnabledKey(db: PlatformDatabase, resourceId: unknown): boolean {
  return Boolean(
    db
      .prepare('SELECT 1 FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1')
      .get(Number(resourceId)),
  );
}

function resolveKey(db: PlatformDatabase, crypto: AiDecryptor, resourceId: unknown): string | null {
  const row = enabledKeyRow(db, resourceId);
  if (!row) return null;
  const key = crypto.decryptSecret(row.key_cipher);
  if (key == null) throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  return key;
}

function requireAiResource(db: PlatformDatabase, resourceId: unknown): B3cResourceRow | null {
  if (resourceId === undefined || resourceId === null || resourceId === '') return null;
  const row = findResourceRowById(db, resourceId);
  if (!row) throw new HttpError(404, '资源不存在', { code: 'not_found' });
  if (row.kind !== 'ai_model') {
    throw new HttpError(422, '该资源不是 AI 模型', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.resourceId', message: '必须指向 AI 模型资源' }],
    });
  }
  return row;
}

function testRequiresKey(
  aiInput: { auth?: unknown; apiKey?: unknown },
  resource: B3cResourceRow | null,
  db: PlatformDatabase,
): boolean {
  const auth = normalizeAiAuthMode(aiInput.auth ?? (resource ? aiView(resource)?.auth : undefined));
  if (auth === 'none') return false;
  if (String(aiInput.apiKey || '').trim()) return false;
  return !(resource?.id && hasEnabledKey(db, resource.id));
}

function validationError(
  errors: unknown[],
  errorDetails: Array<{ field?: unknown }> = [],
): HttpError {
  const fieldErrors = errors.slice(0, 20).map((message, index) => {
    const field = String(errorDetails[index]?.field || '');
    return {
      path: field ? `body.${field}` : 'body.ai',
      message: String(message).slice(0, 200),
    };
  });
  return new HttpError(422, '请求参数校验未通过', { code: 'validation_failed', fieldErrors });
}

function fixedUpstreamError(raw: unknown): HttpError {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 status/retryable/upstreamStatus。
  const err = raw as UpstreamErrorLike | null | undefined;
  if (err instanceof HttpError && err.status === 422) return err;
  if (err instanceof HttpError && err.status === 400) {
    return new HttpError(422, String(err.message || '上游配置无效'), {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.ai', message: String(err.message || '上游配置无效') }],
    });
  }
  // 本批统一：密钥解密等本地服务端故障固定 500 internal_error（test 与 fetch 一致）；
  // 502/504 仍按上游语义固定映射，不得把上游 502 吞成 500。
  if (err instanceof HttpError && Number(err.status) === 500) {
    return new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  }
  if (err instanceof HttpError && Number(err.status) === 504) {
    return new HttpError(504, '上游服务超时', { code: 'timeout' });
  }
  const timeout =
    (err instanceof AiUpstreamError && Number(err.status) === 504) || Number(err?.status) === 504;
  if (timeout) return new HttpError(504, '上游服务超时', { code: 'timeout' });
  return new HttpError(502, '上游服务错误', { code: 'upstream_error' });
}

function timeoutError(): HttpError {
  return new HttpError(504, '上游服务超时', { code: 'timeout' });
}

function normalizeBaseUrl(
  value: unknown,
): { error: HttpError; value?: undefined } | { error?: undefined; value: string } {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址不能为空' }],
      }),
    };
  }
  if (raw.length > BASE_URL_MAX) {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址不能超过 2048 个字符' }],
      }),
    };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址不是合法的 URL' }],
      }),
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址只支持 http/https' }],
      }),
    };
  }
  if (parsed.username || parsed.password) {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址不能包含账号密码' }],
      }),
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      error: new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.baseUrl', message: '接口地址不能包含查询串或片段' }],
      }),
    };
  }
  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return { value: parsed.toString() };
}

function parseModelIds(text: string): string[] {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, '上游服务错误', { code: 'upstream_error' });
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.data;
  if (!Array.isArray(list)) {
    throw new HttpError(502, '上游服务错误', { code: 'upstream_error' });
  }
  const ids = [];
  const seen = new Set<string>();
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.id;
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function classifyFetchError(raw: unknown): HttpError {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 status/retryable/upstreamStatus。
  const err = raw as UpstreamErrorLike | null | undefined;
  if (err instanceof HttpError) {
    if ((err as HttpErrorLike).extra?.code === 'upstream_error') {
      return new HttpError(502, '上游服务错误', {
        code: 'upstream_error',
        details: { reason: 'invalid_response' },
      });
    }
    return err;
  }
  if (err instanceof AiUpstreamError) {
    const status = Number(err.upstreamStatus);
    if (Number(err.status) === 504) return new HttpError(504, '上游服务超时', { code: 'timeout' });
    if (status === 401 || status === 403) {
      return new HttpError(502, '上游服务错误', {
        code: 'upstream_error',
        details: { reason: 'auth' },
      });
    }
    if (Number(err.status) === 502 && err.retryable === false) {
      return new HttpError(502, '上游服务错误', {
        code: 'upstream_error',
        details: { reason: 'invalid_response' },
      });
    }
    return new HttpError(502, '上游服务错误', {
      code: 'upstream_error',
      details: { reason: 'network' },
    });
  }
  return new HttpError(502, '上游服务错误', {
    code: 'upstream_error',
    details: { reason: 'network' },
  });
}

function normalizeTestConfig(
  ctx: AiModelContext,
  row: B3cResourceRow | null,
  aiInput: { auth?: unknown; apiKey?: unknown },
) {
  const existing = row ? aiView(row, { hasKey: hasEnabledKey(ctx.db, row.id) }) : null;
  // 测试连接只覆盖连接/密钥字段；把既有配置作为提交基底，避免整对象 TTS 语义误报缺 provider。
  const input = existing ? { ...existing, ...aiInput } : aiInput;
  return normalizeAiModelConfig(
    input,
    existing,
    { requireKey: testRequiresKey(aiInput, row, ctx.db), validatePricing: false },
    {},
  );
}

async function testModel(
  ctx: AiModelContext,
  { resourceId, ai }: AiModelTestInput = {},
): Promise<{ result: unknown; warnings: string[] }> {
  const row = requireAiResource(ctx.db, resourceId);
  const aiInput: { auth?: unknown; apiKey?: unknown } = ai && typeof ai === 'object' ? ai : {};
  const { errors, errorDetails, warnings, value } = normalizeTestConfig(ctx, row, aiInput);
  if (errors.length) throw validationError(errors, errorDetails);
  if (value.apiKey && String(value.apiKey).length > API_KEY_MAX) {
    throw validationError(['API Key 不能超过 4096 个字符'], [{ field: 'ai.apiKey' }]);
  }
  const deadlineAt = ctx.clock() + ctx.testDeadlineMs;
  if (ctx.clock() >= deadlineAt) throw timeoutError();
  // 总 deadline：计时器到点 abort 在途请求；端点间由 testAiUpstream 用注入 clock 检查。
  const controller = new AbortController();
  let deadlineExpired = false;
  const timer = setTimeout(
    () => {
      deadlineExpired = true;
      controller.abort();
    },
    Math.max(1, deadlineAt - ctx.clock()),
  );
  timer.unref?.();
  try {
    const result = await (testAiUpstream as (input: TestUpstreamInput) => Promise<unknown>)({
      resource: row ? { id: row.id } : null,
      ai: value,
      apiKey: value.apiKey,
      signal: controller.signal,
      resolveKey: (id: unknown) => {
        const key = resolveKey(ctx.db, ctx.crypto, id);
        return key ? { key } : null;
      },
      fetchImpl: ctx.fetchImpl,
      endpointTimeoutMs: ctx.testEndpointTimeoutMs,
      deadlineAt,
      now: ctx.clock,
    });
    if (deadlineExpired) throw timeoutError();
    return { result, warnings };
  } catch (err) {
    if (deadlineExpired) throw timeoutError();
    throw fixedUpstreamError(err);
  } finally {
    clearTimeout(timer);
  }
}

function resolveFetchKey(
  ctx: AiModelContext,
  row: B3cResourceRow | null,
  auth: unknown,
  apiKey: unknown,
): { normalizedAuth: string; key: string } {
  const normalizedAuth = normalizeAiAuthMode(auth);
  let key = String(apiKey || '').trim();
  if (key.length > API_KEY_MAX) {
    throw validationError(['API Key 不能超过 4096 个字符'], [{ field: 'apiKey' }]);
  }
  if (!key && normalizedAuth !== 'none' && row?.id) {
    key = resolveKey(ctx.db, ctx.crypto, row.id) || '';
  }
  if (!key && normalizedAuth !== 'none') {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.apiKey', message: '没有可用的密钥' }],
    });
  }
  return { normalizedAuth, key };
}

async function requestModels(
  ctx: AiModelContext,
  base: string,
  auth: string,
  key: string,
): Promise<string> {
  const started = ctx.clock();
  try {
    const response = await (fetchAiUpstream as (input: FetchAiUpstreamInput) => Promise<unknown>)({
      ai: { baseUrl: base, auth, protocol: 'openai', allowPrivate: true },
      apiKey: key,
      body: null,
      stream: false,
      timeoutMs: FETCH_MODELS_TIMEOUT_MS,
      method: 'GET',
      endpointPath: '/v1/models',
      fetchImpl: ctx.fetchImpl,
    });
    const remaining = Math.max(1, FETCH_MODELS_TIMEOUT_MS - (ctx.clock() - started));
    return await readResponseText(response, MAX_UPSTREAM_BYTES, { timeoutMs: remaining });
  } catch (err) {
    throw classifyFetchError(err);
  }
}

function parseModelsOrThrow(text: string): string[] {
  try {
    return parseModelIds(text);
  } catch {
    throw new HttpError(502, '上游服务错误', {
      code: 'upstream_error',
      details: { reason: 'invalid_response' },
    });
  }
}

async function fetchModels(
  ctx: AiModelContext,
  { resourceId, baseUrl, auth, apiKey }: AiFetchModelsInput = {},
) {
  const row = requireAiResource(ctx.db, resourceId);
  const base = normalizeBaseUrl(baseUrl);
  if (base.error) throw base.error;
  const { normalizedAuth, key } = resolveFetchKey(ctx, row, auth, apiKey);
  const ids = parseModelsOrThrow(await requestModels(ctx, base.value, normalizedAuth, key));
  const truncated = ids.length > MODELS_MAX;
  const models = ids.slice(0, MODELS_MAX).map((id) => ({ id }));
  return {
    ok: true,
    baseUrl: base.value,
    models,
    count: models.length,
    truncated,
    emptyMessage: models.length ? '' : EMPTY_MESSAGE,
  };
}

export function createAiModelServices({
  db,
  crypto,
  fetchImpl,
  clock = Date.now,
  testDeadlineMs = TEST_TOTAL_DEADLINE_MS,
  testEndpointTimeoutMs = TEST_ENDPOINT_TIMEOUT_MS,
}: AiModelServiceOptions = {}): {
  test(input?: AiModelTestInput): Promise<{ result: unknown; warnings: string[] }>;
  fetchModels(input?: AiFetchModelsInput): Promise<{
    ok: boolean;
    baseUrl: string;
    models: Array<{ id: string }>;
    count: number;
    truncated: boolean;
    emptyMessage: string;
  }>;
} {
  if (!db) throw new Error('AI 模型服务需要 db');
  if (!crypto) throw new Error('AI 模型服务需要 crypto');
  if (typeof fetchImpl !== 'function') throw new Error('AI 模型服务需要 fetchImpl');
  const ctx: AiModelContext = {
    db,
    crypto,
    fetchImpl,
    clock,
    testDeadlineMs: Math.max(0, Number(testDeadlineMs) || 0),
    testEndpointTimeoutMs: Math.max(0, Number(testEndpointTimeoutMs) || 0),
  };
  return {
    test: (input) => testModel(ctx, input),
    fetchModels: (input) => fetchModels(ctx, input),
  };
}

export { TEST_ENDPOINT_TIMEOUT_MS, TEST_TOTAL_DEADLINE_MS };
