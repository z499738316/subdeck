import {
  createStageBudget,
  discardBody,
  fetchUpstream,
  isTimeout,
  raceBudget,
  remainingBudget,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
} from './upstream-http.js';
import type {
  DeadlineBudget,
  FetchImpl,
  SessionRequestOptions,
  UpstreamDeps,
  UpstreamResponse,
} from './upstream-http.js';
import {
  isResponseFor,
  jsonRpcRequest,
  parseJsonMessage,
  parseSseBlock,
  readBodyLimited,
  requestHeaders,
} from './messages.js';
import type { RpcMessage } from './messages.js';
import { appendSseText } from './session-sse-stream.js';
import type { McpConfig } from '../config.js';

/** HttpSession 注入需求（resolveDeps 产物/测试同形子集均可）。 */
export type HttpSessionDeps = UpstreamDeps & {
  fetchImpl: FetchImpl;
  MCP_INIT_TIMEOUT_MS: number;
  MCP_PROTOCOL_VERSION: string;
  MCP_SERVER_VERSION: string;
  MCP_UPSTREAM_BODY_LIMIT: number;
};

function httpTimeoutError() {
  return new UpstreamError('upstream_timeout', '上游连接超时');
}

async function assertHttpStatus(response: UpstreamResponse) {
  if (response.status === 404 || response.status === 400) {
    await discardBody(response);
    const err = new UpstreamError('upstream_protocol_error', `上游返回 HTTP ${response.status}`);
    err.sessionExpired = true;
    throw err;
  }
  if (response.status < 200 || response.status >= 300) {
    await discardBody(response);
    throw new UpstreamError('upstream_unavailable', `上游返回 HTTP ${response.status}`);
  }
}

async function readHttpMessage(
  session: HttpSession,
  response: UpstreamResponse,
  message: RpcMessage,
  signal: AbortSignal,
): Promise<RpcMessage | null> {
  const contentType = String(response.headers.get('content-type') || '');
  if (contentType.includes('text/event-stream')) {
    return readSseResponseFor(session, response, message, signal);
  }
  const text = await readBodyLimited(session.deps, response);
  if (signal.aborted) throw httpTimeoutError();
  if (!text.trim()) return null;
  const parsed = parseJsonMessage(text);
  if (!parsed) throw new UpstreamError('upstream_protocol_error', '上游返回非 JSON 内容');
  return parsed;
}

/**
 * A27：HTTP 上游 SSE 响应流式增量解析——边读边按事件匹配请求 id，命中即返回并中止读取，
 * 不再整读正文；超时经 signal 在读流过程中生效。复用 SseSession 流的换行归一语义
 * （LF/CRLF/CR 跨块），保留单事件上限与累计上限安全语义。
 */
async function readSseResponseFor(
  session: HttpSession,
  response: UpstreamResponse,
  message: RpcMessage,
  signal: AbortSignal,
): Promise<RpcMessage | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new UpstreamError('upstream_protocol_error', '上游事件流为空');
  }
  const eventLimit = Number(session.deps.MCP_UPSTREAM_SSE_EVENT_LIMIT) || 1024 * 1024;
  let cancelled = false;
  const stopReading = async () => {
    if (cancelled) return;
    cancelled = true;
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
  };
  try {
    const decoder = new TextDecoder();
    const state = { buffer: '', pendingCr: false };
    const onAbort = () => void stopReading();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal.aborted) throw httpTimeoutError();
        const { done, value } = await reader.read();
        if (done) break;
        appendSseText(state, decoder.decode(value, { stream: true }));
        const reply = await matchSseBuffer(session, state, message, eventLimit, stopReading);
        if (reply !== undefined) return reply;
      }
      // EOF 尾块 flush：响应无结尾空行且流结束仍可完成匹配。
      appendSseText(state, decoder.decode());
      if (state.buffer.trim()) {
        const reply = matchSseBlock(session, state.buffer, message, eventLimit);
        if (reply) return reply;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  } catch (err) {
    await stopReading();
    throw err;
  }
  await stopReading();
  throw new UpstreamError('upstream_protocol_error', '上游事件流没有返回 JSON-RPC 响应');
}

/** 匹配单个完整 SSE 块：非 message/空 data 忽略，data 超限抛错，命中请求 id 返回响应。 */
function matchSseBlock(
  session: HttpSession,
  block: string,
  message: RpcMessage,
  eventLimit: number,
): RpcMessage | null {
  const parsed = parseSseBlock(block);
  if (!parsed.data || (parsed.event && parsed.event !== 'message')) return null;
  if (parsed.data.length > eventLimit) {
    throw new UpstreamError('upstream_response_too_large', '上游 SSE 事件超过 1 MB');
  }
  const reply = parseJsonMessage(parsed.data);
  return isResponseFor(reply, message.id) ? reply : null;
}

/** 消费缓冲中所有完整块：命中返回响应，超限抛错（先中止读取），未命中返回 undefined。 */
async function matchSseBuffer(
  session: HttpSession,
  state: { buffer: string; pendingCr: boolean },
  message: RpcMessage,
  eventLimit: number,
  stopReading: () => Promise<void>,
): Promise<RpcMessage | undefined> {
  let index = state.buffer.indexOf('\n\n');
  while (index !== -1) {
    const block = state.buffer.slice(0, index);
    state.buffer = state.buffer.slice(index + 2);
    index = state.buffer.indexOf('\n\n');
    try {
      const reply = matchSseBlock(session, block, message, eventLimit);
      if (reply) {
        await stopReading();
        return reply;
      }
    } catch (err) {
      await stopReading();
      throw err;
    }
  }
  // 未闭合缓冲超限（对齐 SseSession 语义，含前缀余量）：中止读取。
  if (state.buffer.length > eventLimit + 64 * 1024) {
    await stopReading();
    throw new UpstreamError('upstream_response_too_large', '上游 SSE 事件超过 1 MB');
  }
  return undefined;
}

function remainingOrThrow(
  session: HttpSession,
  budget: DeadlineBudget,
  error: () => UpstreamError,
) {
  if (budget.signal.aborted) throw error();
  const left = remainingBudget(session.deps, budget.deadline);
  if (left <= 0) throw error();
  return left;
}

async function retrySessionExpired(
  session: HttpSession,
  method: string,
  params: unknown,
  budget: DeadlineBudget,
  timeoutError: () => UpstreamError,
): Promise<RpcMessage> {
  session.initialized = false;
  session.sessionId = '';
  const initLeft = Math.min(
    remainingOrThrow(session, budget, timeoutError),
    session.deps.MCP_INIT_TIMEOUT_MS,
  );
  await session.initialize(initLeft, budget);
  const nextId = session.nextId++;
  const response = await session.sendRaw(
    jsonRpcRequest(nextId, method, params),
    remainingOrThrow(session, budget, timeoutError),
    budget,
  );
  if (budget.signal.aborted) throw timeoutError();
  if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
  return response;
}

export class HttpSession {
  declare deps: HttpSessionDeps;
  declare target: string;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare sessionId: string;
  declare initialized: boolean;
  declare nextId: number;
  declare active: Set<AbortController>;

  constructor(deps: HttpSessionDeps, target: string, config: McpConfig, timeoutMs: number) {
    this.deps = deps;
    this.target = target;
    this.config = config;
    this.timeoutMs = Number(timeoutMs) > 0 ? timeoutMs : deps.MCP_INIT_TIMEOUT_MS;
    this.sessionId = '';
    this.initialized = false;
    this.nextId = 1;
    this.active = new Set();
  }

  close() {
    for (const controller of this.active) {
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    }
    this.active.clear();
  }

  async sendRaw(
    message: RpcMessage,
    timeoutMs = this.timeoutMs,
    budget?: DeadlineBudget,
  ): Promise<RpcMessage | null> {
    const body = JSON.stringify(message);
    const headers = requestHeaders(
      this.deps,
      this.config,
      this.sessionId ? { 'mcp-session-id': this.sessionId } : {},
    );
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    this.active.add(stage.controller);
    let response: UpstreamResponse | null = null;
    try {
      if (stage.signal.aborted) throw httpTimeoutError();
      const fetched = await fetchUpstream(this.deps, this.target, {
        allowPrivate: this.config.allowPrivate,
        method: 'POST',
        headers,
        body,
        signal: stage.signal,
      });
      response = fetched.response;
      if (stage.signal.aborted) throw httpTimeoutError();
      // 跨源跳转后的响应来自第三方：不采纳其下发的 mcp-session-id，避免会话固定。
      if (!fetched.crossOrigin) {
        const sessionId = response.headers.get('mcp-session-id');
        if (sessionId) this.sessionId = sessionId;
      }
      await assertHttpStatus(response);
      return await raceBudget(
        stage.signal,
        readHttpMessage(this, response, message, stage.signal),
        httpTimeoutError,
      );
    } catch (err) {
      if (response?.body?.cancel) {
        try {
          await response.body.cancel();
        } catch {
          /* ignore */
        }
      }
      if (isTimeout(err) || stage.signal.aborted) throw httpTimeoutError();
      throw toUpstreamError(err);
    } finally {
      this.active.delete(stage.controller);
      stage.done();
    }
  }

  async initialize(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS, budget?: DeadlineBudget) {
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    const initBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
    const timeoutError = () => new UpstreamError('upstream_timeout', '上游连接超时');
    try {
      if (stage.signal.aborted) throw timeoutError();
      const id = this.nextId++;
      const firstLeft = remainingBudget(this.deps, stage.deadline);
      if (firstLeft <= 0) throw timeoutError();
      const response = await this.sendRaw(
        jsonRpcRequest(id, 'initialize', {
          protocolVersion: this.deps.MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'subdeck-gateway', version: this.deps.MCP_SERVER_VERSION },
        }),
        firstLeft,
        initBudget,
      );
      if (!response || response.error) {
        throw new UpstreamError(
          'upstream_protocol_error',
          sanitizeMessage(response?.error?.message || '上游 initialize 失败'),
        );
      }
      this.initialized = true;
      const noticeLeft = remainingBudget(this.deps, stage.deadline);
      if (noticeLeft > 0 && !stage.signal.aborted) {
        await this.sendRaw(
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          noticeLeft,
          initBudget,
        ).catch((): null => null);
      }
      return response.result || {};
    } finally {
      stage.done();
    }
  }

  async request(
    method: string,
    params: unknown,
    { timeoutMs = this.timeoutMs, retry = true, budget }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    const reqBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
    const timeoutError = () => new UpstreamError('upstream_timeout', '上游调用超时');
    try {
      if (!this.initialized) {
        const initLeft = Math.min(
          remainingOrThrow(this, reqBudget, timeoutError),
          this.deps.MCP_INIT_TIMEOUT_MS,
        );
        await this.initialize(initLeft, reqBudget);
      }
      const id = this.nextId++;
      try {
        const response = await this.sendRaw(
          jsonRpcRequest(id, method, params),
          remainingOrThrow(this, reqBudget, timeoutError),
          reqBudget,
        );
        if (stage.signal.aborted) throw timeoutError();
        if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
        return response;
      } catch (raw) {
        // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 sessionExpired 标记。
        const err = raw as { sessionExpired?: unknown } | null | undefined;
        if (retry && err?.sessionExpired) {
          return await retrySessionExpired(this, method, params, reqBudget, timeoutError);
        }
        throw raw;
      }
    } finally {
      stage.done();
    }
  }
}
