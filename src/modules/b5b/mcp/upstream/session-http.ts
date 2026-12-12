import {
  discardBody,
  fetchUpstream,
  isTimeout,
  sanitizeMessage,
  toUpstreamError,
  UpstreamError,
  withTimeout,
} from './upstream-http.js';
import type { FetchImpl, SessionRequestOptions, UpstreamDeps } from './upstream-http.js';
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

export class HttpSession {
  declare deps: HttpSessionDeps;
  declare target: string;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare sessionId: string;
  declare initialized: boolean;
  declare nextId: number;

  constructor(deps: HttpSessionDeps, target: string, config: McpConfig, timeoutMs: number) {
    this.deps = deps;
    this.target = target;
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.sessionId = '';
    this.initialized = false;
    this.nextId = 1;
  }

  async sendRaw(message: RpcMessage, timeoutMs = this.timeoutMs): Promise<RpcMessage | null> {
    const body = JSON.stringify(message);
    const headers = requestHeaders(
      this.deps,
      this.config,
      this.sessionId ? { 'mcp-session-id': this.sessionId } : {},
    );
    const timer = withTimeout(timeoutMs);
    try {
      const { response, crossOrigin } = await fetchUpstream(this.deps, this.target, {
        allowPrivate: this.config.allowPrivate,
        method: 'POST',
        headers,
        body,
        signal: timer.controller.signal,
      });
      // 跨源跳转后的响应来自第三方：不采纳其下发的 mcp-session-id，避免会话固定。
      const sessionId = crossOrigin ? '' : response.headers.get('mcp-session-id');
      if (sessionId) this.sessionId = sessionId;
      if (response.status === 404 || response.status === 400) {
        await discardBody(response);
        const err = new UpstreamError(
          'upstream_protocol_error',
          `上游返回 HTTP ${response.status}`,
        );
        err.sessionExpired = true;
        throw err;
      }
      if (response.status < 200 || response.status >= 300) {
        await discardBody(response);
        throw new UpstreamError('upstream_unavailable', `上游返回 HTTP ${response.status}`);
      }
      const contentType = String(response.headers.get('content-type') || '');
      if (contentType.includes('text/event-stream')) {
        const text = await readBodyLimited(this.deps, response);
        for (const event of sseEvents(text)) {
          const parsed = parseJsonMessage(event.data);
          if (isResponseFor(parsed, message.id)) return parsed;
        }
        throw new UpstreamError('upstream_protocol_error', '上游事件流没有返回 JSON-RPC 响应');
      }
      const text = await readBodyLimited(this.deps, response);
      if (!text.trim()) return null;
      const parsed = parseJsonMessage(text);
      if (!parsed) throw new UpstreamError('upstream_protocol_error', '上游返回非 JSON 内容');
      return parsed;
    } catch (err) {
      if (isTimeout(err)) throw new UpstreamError('upstream_timeout', '上游连接超时');
      throw toUpstreamError(err);
    } finally {
      timer.done();
    }
  }

  async initialize(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS) {
    const id = this.nextId++;
    const response = await this.sendRaw(
      jsonRpcRequest(id, 'initialize', {
        protocolVersion: this.deps.MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: this.deps.MCP_SERVER_VERSION },
      }),
      timeoutMs,
    );
    if (!response || response.error) {
      throw new UpstreamError(
        'upstream_protocol_error',
        sanitizeMessage(response?.error?.message || '上游 initialize 失败'),
      );
    }
    this.initialized = true;
    await this.sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' }, timeoutMs).catch(
      (): null => null,
    );
    return response.result || {};
  }

  async request(
    method: string,
    params: unknown,
    { timeoutMs = this.timeoutMs, retry = true }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    if (!this.initialized)
      await this.initialize(Math.min(timeoutMs, this.deps.MCP_INIT_TIMEOUT_MS));
    const id = this.nextId++;
    try {
      const response = await this.sendRaw(jsonRpcRequest(id, method, params), timeoutMs);
      if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
      return response;
    } catch (raw) {
      if (retry) {
        // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 sessionExpired 标记。
        const err = raw as { sessionExpired?: unknown } | null | undefined;
        if (err?.sessionExpired) {
          this.initialized = false;
          this.sessionId = '';
          await this.initialize(Math.min(timeoutMs, this.deps.MCP_INIT_TIMEOUT_MS));
          const nextId = this.nextId++;
          const response = await this.sendRaw(jsonRpcRequest(nextId, method, params), timeoutMs);
          if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
          return response;
        }
      }
      throw raw;
    }
  }
}
