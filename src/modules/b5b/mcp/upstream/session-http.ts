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
  readBodyLimited,
  requestHeaders,
  sseEvents,
} from './messages.js';
import type { RpcMessage } from './messages.js';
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
    const text = await readBodyLimited(session.deps, response);
    if (signal.aborted) throw httpTimeoutError();
    for (const event of sseEvents(text)) {
      if (event.event && event.event !== 'message') continue;
      const parsed = parseJsonMessage(event.data);
      if (isResponseFor(parsed, message.id)) return parsed;
    }
    throw new UpstreamError('upstream_protocol_error', '上游事件流没有返回 JSON-RPC 响应');
  }
  const text = await readBodyLimited(session.deps, response);
  if (signal.aborted) throw httpTimeoutError();
  if (!text.trim()) return null;
  const parsed = parseJsonMessage(text);
  if (!parsed) throw new UpstreamError('upstream_protocol_error', '上游返回非 JSON 内容');
  return parsed;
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
