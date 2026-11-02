import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  estimateAnthropicTokens,
  anthropicToOpenAiRequest,
  openAiResponseToAnthropic,
  OpenAiToAnthropicStream,
  anthropicMessageToSse,
  readSseEvents,
  sseEvent,
  buildAiEndpoint,
  defaultAnthropicVersion,
} from './ai-protocol.js';
import { decryptSecret } from './crypto.js';
import { findResourceById, findResourceRowById } from './db.js';
import { HttpError } from './errors.js';
import { assertSafeUrl } from './tvbox.js';

const UPSTREAM_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 20_000;
const MAX_UPSTREAM_BYTES = 32 * 1024 * 1024;
const ERROR_BODY_LIMIT = 64 * 1024;
const GATEWAY_USER_AGENT = 'Sub-Deck-AI-Gateway';

const cooldowns = new Map();
const roundRobin = new Map();

export class AiUpstreamError extends Error {
  constructor(message, { status = 502, upstreamStatus = 0, retryable = true } = {}) {
    super(String(message || 'AI 上游请求失败'));
    this.name = 'AiUpstreamError';
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.retryable = retryable;
  }
}

function enabledAiResources(aggregate) {
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  const resources = [];
  const seen = new Set();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = findResourceById(id);
    if (resource && resource.kind === 'ai_model') resources.push(resource);
  }
  return resources;
}

export function listAiAggregateModels(aggregate) {
  // 只暴露客户端需要的信息；上游接口地址与描述不通过公开网关信息接口下发。
  return enabledAiResources(aggregate).map((resource) => ({
    id: resource.id,
    name: resource.name,
    model: resource.ai?.model || '',
    protocol: resource.ai?.protocol || 'anthropic',
    enabled: Boolean(resource.enabled),
    hasKey: Boolean(resource.ai?.hasKey),
    auth: resource.ai?.auth || 'x-api-key',
  }));
}

function shuffle(values) {
  const list = [...values];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function isAiResourceReady(resource) {
  return resource?.ai?.auth === 'none' || Boolean(resource?.ai?.hasKey);
}

/**
 * 选出本次请求的候选顺序。
 * - 停用或未配置 API Key 的模型直接排除；
 * - random：每次随机打乱；
 * - round_robin：按聚合维护游标轮转；
 * - 冷却中的上游排到最后，只有其余都不可用时才会再尝试。
 */
export function orderCandidates(aggregate, resources, now = Date.now()) {
  const enabled = resources.filter((resource) => resource.enabled);
  if (!enabled.length) {
    throw new HttpError(503, '聚合中没有可用的 AI 模型');
  }
  const ready = enabled.filter(isAiResourceReady);
  if (!ready.length) {
    throw new HttpError(503, '所选 AI 模型均未配置 API Key');
  }

  const strategy = aggregate?.config?.strategy === 'round_robin' ? 'round_robin' : 'random';
  let ordered;
  if (strategy === 'round_robin') {
    const cursor = Number(roundRobin.get(aggregate.id) || 0) % ready.length;
    ordered = [...ready.slice(cursor), ...ready.slice(0, cursor)];
    roundRobin.set(aggregate.id, cursor + 1);
  } else {
    ordered = shuffle(ready);
  }

  const available = ordered.filter((resource) => (cooldowns.get(resource.id) || 0) <= now);
  const cooling = ordered.filter((resource) => (cooldowns.get(resource.id) || 0) > now);
  return [...available, ...cooling];
}

function markCooldown(resourceId, status) {
  const duration = status === 429 ? 30_000 : status >= 500 || !status ? 15_000 : 10_000;
  cooldowns.set(resourceId, Date.now() + duration);
}

function clearCooldown(resourceId) {
  cooldowns.delete(resourceId);
}

export function resetAiGatewayState() {
  cooldowns.clear();
  roundRobin.clear();
}

function resourceKey(resource) {
  if (resource.ai?.auth === 'none') return '';
  const row = findResourceRowById(resource.id);
  if (!row?.ai_key) {
    throw new HttpError(503, `AI 模型「${resource.name}」还没有配置 API Key`);
  }
  try {
    return decryptSecret(row.ai_key);
  } catch {
    throw new HttpError(503, `AI 模型「${resource.name}」的 API Key 无法解密，请重新保存`);
  }
}

function requestHeaders(ai, apiKey, { stream, clientHeaders = {} } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
    'user-agent': GATEWAY_USER_AGENT,
  };
  if (apiKey && ai.auth === 'x-api-key') headers['x-api-key'] = apiKey;
  if (apiKey && ai.auth === 'bearer') headers.authorization = `Bearer ${apiKey}`;
  if (ai.protocol === 'anthropic') {
    headers['anthropic-version'] = defaultAnthropicVersion(clientHeaders['anthropic-version']);
    const beta = clientHeaders['anthropic-beta'];
    if (beta) headers['anthropic-beta'] = String(beta).slice(0, 2048);
  }
  return headers;
}

async function readLimitedText(response, limit = ERROR_BODY_LIMIT) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total >= limit) {
        chunks.push(chunk.subarray(0, Math.max(0, limit - (total - chunk.length))));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 读取非流式上游响应，超过 32 MB 时立即中止，避免无上限占用内存。 */
async function readResponseText(response, limit = MAX_UPSTREAM_BYTES) {
  const text = await readLimitedText(response, limit + 1);
  if (Buffer.byteLength(text, 'utf8') > limit) {
    throw new AiUpstreamError('上游响应超过 32 MB 限制', {
      status: 502,
      retryable: false,
    });
  }
  return text;
}

/** 清理上游错误文本：移除已知密钥、常见密钥格式并截断。 */
export function sanitizeUpstreamError(text, secrets = []) {
  let value = String(text || '');
  for (const secret of secrets) {
    if (secret) value = value.split(String(secret)).join('[redacted]');
  }
  value = value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted]')
    .replace(/(api[_-]?key\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (value.length > 300) value = `${value.slice(0, 300)}…`;
  return value || '上游请求失败';
}

function upstreamErrorMessage(status, text, secret) {
  const detail = sanitizeUpstreamError(text, [secret]);
  return `上游返回 ${status}：${detail}`;
}

/**
 * 调用一个上游。只等待响应头（流式响应不设整体超时），返回原始 Response。
 * 禁止自动跟随重定向，避免把 API Key 带到未知地址。
 */
export async function fetchAiUpstream({
  ai,
  apiKey,
  body,
  stream,
  clientHeaders = {},
  signal,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  endpoint = 'messages',
}) {
  const url = buildAiEndpoint(ai.baseUrl, ai.protocol, endpoint);
  await assertSafeUrl(url, { allowPrivate: Boolean(ai.allowPrivate) });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1000, Number(timeoutMs) || UPSTREAM_TIMEOUT_MS));
  if (typeof timer.unref === 'function') timer.unref();

  const signals = [controller.signal];
  if (signal) signals.push(signal);
  const combined = signals.length > 1 && typeof AbortSignal.any === 'function'
    ? AbortSignal.any(signals)
    : controller.signal;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: requestHeaders(ai, apiKey, { stream, clientHeaders }),
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (timedOut) {
      throw new AiUpstreamError('上游接口响应超时', {
        status: 504,
        retryable: true,
      });
    }
    throw new AiUpstreamError('无法连接上游接口，请检查地址与网络', {
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    await readLimitedText(response, 1024).catch(() => '');
    throw new AiUpstreamError('上游返回重定向，请直接填写最终接口地址', {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  if (!response.ok) {
    const text = await readLimitedText(response).catch(() => '');
    throw new AiUpstreamError(upstreamErrorMessage(response.status, text, apiKey), {
      status: response.status === 429 ? 429 : 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_UPSTREAM_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new AiUpstreamError('上游响应超过 32 MB 限制', {
      status: 502,
      upstreamStatus: response.status,
      retryable: true,
    });
  }

  return response;
}

/**
 * 按聚合策略依次尝试上游；成功时返回 { response, resource }。
 * failover=false 时只尝试第一个候选。
 */
export async function requestWithFailover(aggregate, {
  body,
  stream,
  clientHeaders = {},
  signal,
} = {}) {
  const candidates = orderCandidates(aggregate, enabledAiResources(aggregate));
  const failover = aggregate?.config?.failover !== false;
  const list = failover ? candidates : candidates.slice(0, 1);

  let lastError = null;
  for (const resource of list) {
    if (signal?.aborted) throw new HttpError(499, '客户端已断开');
    let apiKey = '';
    try {
      apiKey = resourceKey(resource);
    } catch (err) {
      lastError = err instanceof HttpError
        ? new AiUpstreamError(err.message, { status: 502, retryable: true })
        : new AiUpstreamError('无法读取上游 API Key', { status: 502, retryable: true });
      continue;
    }

    const ai = resource.ai;
    const upstreamBody = ai.protocol === 'openai'
      ? anthropicToOpenAiRequest(body, ai.model)
      : { ...body, model: ai.model };

    try {
      const response = await fetchAiUpstream({
        ai,
        apiKey,
        body: upstreamBody,
        stream,
        clientHeaders,
        signal,
      });
      clearCooldown(resource.id);
      return { response, resource, apiKey };
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof HttpError) {
        lastError = new AiUpstreamError(err.message, { status: 502, retryable: true });
      } else {
        const upstreamStatus = err instanceof AiUpstreamError ? err.upstreamStatus : 0;
        markCooldown(resource.id, upstreamStatus);
        lastError = err;
      }
    }
  }

  if (lastError instanceof AiUpstreamError) {
    const message = list.length > 1
      ? `所有 AI 模型上游均失败：${lastError.message}`
      : lastError.message;
    throw new AiUpstreamError(message, {
      status: lastError.status === 429 ? 429 : lastError.status === 504 ? 504 : 502,
      upstreamStatus: lastError.upstreamStatus,
      retryable: lastError.retryable,
    });
  }
  throw new AiUpstreamError('所有 AI 模型上游均不可用', { status: 502, retryable: true });
}

/* ------------------------------------------------------------------ */
/* HTTP 响应                                                           */
/* ------------------------------------------------------------------ */

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

export function anthropicErrorType(status) {
  switch (Number(status)) {
    case 400:
      return 'invalid_request_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'permission_error';
    case 404:
      return 'not_found_error';
    case 413:
      return 'request_too_large';
    case 429:
      return 'rate_limit_error';
    case 503:
      return 'overloaded_error';
    case 529:
      return 'overloaded_error';
    default:
      return 'api_error';
  }
}

export function sendAnthropicError(res, status, message, headers = {}) {
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(sseEvent('error', {
        type: 'error',
        error: { type: anthropicErrorType(status), message: String(message || '请求失败') },
      }));
      res.end();
    }
    return;
  }
  const code = [400, 401, 403, 404, 413, 429, 500, 503, 504, 529].includes(Number(status))
    ? Number(status)
    : 500;
  const body = JSON.stringify({
    type: 'error',
    error: {
      type: anthropicErrorType(code),
      message: String(message || '请求失败'),
    },
  });
  res.writeHead(code, {
    ...headers,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function writeWithBackpressure(res, text) {
  if (!text || res.writableEnded || res.destroyed) return false;
  if (res.write(text)) return true;
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    res.on('drain', onDrain);
    res.on('close', onClose);
  });
}

async function streamAnthropicUpstream(response, res, { signal } = {}) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    // 上游忽略了 stream=true，返回了普通 JSON：合成 SSE。
    const text = await readResponseText(response);
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, anthropicMessageToSse(message));
    res.end();
    return;
  }

  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (!response.body) {
    await writeWithBackpressure(res, sseEvent('error', {
      type: 'error',
      error: { type: 'api_error', message: '上游没有返回响应内容' },
    }));
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body), res);
  } catch (err) {
    if (signal?.aborted || res.destroyed) return;
    if (!res.writableEnded) {
      await writeWithBackpressure(res, sseEvent('error', {
        type: 'error',
        error: { type: 'api_error', message: '上游流式响应中断' },
      }));
      res.end();
    }
  }
}

async function streamOpenAiUpstream(response, res, { model, requestId, inputTokens, signal } = {}) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const text = await readResponseText(response);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
    }
    const message = openAiResponseToAnthropic(data, { model });
    res.writeHead(200, SSE_HEADERS);
    await writeWithBackpressure(res, anthropicMessageToSse(message));
    res.end();
    return;
  }

  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const converter = new OpenAiToAnthropicStream({ model, requestId, inputTokens });
  await writeWithBackpressure(res, converter.start());

  try {
    for await (const data of readSseEvents(response.body)) {
      if (signal?.aborted || res.destroyed) break;
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      const out = converter.pushChunk(chunk);
      if (out && !(await writeWithBackpressure(res, out))) break;
      if (converter.finished) break;
    }
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, converter.finish());
    }
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

async function sendNonStreaming(response, resource, res, { model } = {}) {
  const text = await readResponseText(response);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (resource.ai.protocol === 'openai') {
    data = openAiResponseToAnthropic(data, { model });
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

/**
 * 处理 POST /cc/<slug>/v1/messages。
 * 客户端始终收到 Anthropic Messages 格式。
 */
export async function handleMessagesRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
    sendAnthropicError(res, 400, '请求体必须包含 messages 数组');
    return;
  }
  const stream = body.stream === true;
  const { response, resource } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
  });

  if (stream) {
    if (resource.ai.protocol === 'openai') {
      await streamOpenAiUpstream(response, res, {
        model: resource.ai.model,
        inputTokens: estimateAnthropicTokens(body),
        signal,
      });
    } else {
      await streamAnthropicUpstream(response, res, { signal });
    }
    return;
  }

  await sendNonStreaming(response, resource, res, { model: resource.ai.model });
}

export function sendCountTokens(res, body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
    sendAnthropicError(res, 400, '请求体必须包含 messages 数组');
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({ input_tokens: estimateAnthropicTokens(body) }));
}

export function sendModels(res, aggregate) {
  const models = listAiAggregateModels(aggregate).filter(
    (item) => item.enabled && (item.hasKey || item.auth === 'none')
  );
  const seen = new Set();
  const data = [];
  for (const item of models) {
    if (!item.model || seen.has(item.model)) continue;
    seen.add(item.model);
    data.push({
      type: 'model',
      id: item.model,
      display_name: item.name,
      created_at: '1970-01-01T00:00:00Z',
    });
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({
    data,
    has_more: false,
    first_id: data[0]?.id ?? null,
    last_id: data[data.length - 1]?.id ?? null,
  }));
}

export function sendGatewayInfo(res, aggregate) {
  const models = listAiAggregateModels(aggregate);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({
    name: aggregate.name,
    slug: aggregate.slug,
    kind: 'ai',
    strategy: aggregate.config?.strategy === 'round_robin' ? 'round_robin' : 'random',
    failover: aggregate.config?.failover !== false,
    enabled: Boolean(aggregate.enabled),
    endpoints: {
      messages: `/cc/${aggregate.slug}/v1/messages`,
      count_tokens: `/cc/${aggregate.slug}/v1/messages/count_tokens`,
      models: `/cc/${aggregate.slug}/v1/models`,
    },
    models,
    auth: '在请求头中提供 x-api-key、Authorization: Bearer <token> 或 X-Access-Token',
  }, null, 2));
}

/* ------------------------------------------------------------------ */
/* 测试连接                                                            */
/* ------------------------------------------------------------------ */

export async function testAiUpstream({ resource, ai, apiKey, signal }) {
  const config = ai || resource?.ai;
  if (!config?.baseUrl || !config?.model) {
    throw new HttpError(400, '请先填写接口地址和模型名称');
  }
  let key = String(apiKey || '');
  if (!key && config.auth !== 'none') {
    if (!resource?.id) throw new HttpError(400, '请填写 API Key');
    const row = findResourceRowById(resource.id);
    if (!row?.ai_key) throw new HttpError(400, '请填写 API Key');
    try {
      key = decryptSecret(row.ai_key);
    } catch {
      throw new HttpError(500, '已保存的 API Key 无法解密，请重新填写');
    }
  }

  const body = config.protocol === 'openai'
    ? {
        model: config.model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'ping' }],
      }
    : {
        model: config.model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'ping' }],
      };

  const started = Date.now();
  try {
    const response = await fetchAiUpstream({
      ai: config,
      apiKey: key,
      body,
      stream: false,
      clientHeaders: {},
      signal,
      timeoutMs: TEST_TIMEOUT_MS,
    });
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const text = await readResponseText(response);
    if (contentType.includes('text/event-stream') || text.trimStart().startsWith('event:') || text.trimStart().startsWith('data:')) {
      return {
        ok: true,
        protocol: config.protocol,
        model: config.model,
        latencyMs: Date.now() - started,
        status: response.status,
      };
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AiUpstreamError('上游返回了无法解析的响应', {
        status: 502,
        retryable: false,
      });
    }
    if (config.protocol === 'openai') {
      if (!Array.isArray(data.choices)) {
        throw new AiUpstreamError('上游响应缺少 choices，可能不是 OpenAI Chat Completions 接口', {
          status: 502,
          retryable: false,
        });
      }
    } else if (data.type !== 'message' && !Array.isArray(data.content)) {
      throw new AiUpstreamError('上游响应不是 Anthropic Messages 格式', {
        status: 502,
        retryable: false,
      });
    }
    return {
      ok: true,
      protocol: config.protocol,
      model: config.model,
      latencyMs: Date.now() - started,
      status: response.status,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const status = err instanceof AiUpstreamError && err.status === 504 ? 504 : 502;
    throw new HttpError(status, sanitizeUpstreamError(err.message, [key]));
  }
}
