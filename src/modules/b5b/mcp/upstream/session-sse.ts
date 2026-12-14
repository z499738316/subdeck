import { isSameOrigin, stripCrossOriginHeaders } from '../../../../shared/redirect-headers.js';
import {
  discardBody,
  fetchUpstream,
  isTimeout,
  sanitizeMessage,
  systemHeaders,
  toUpstreamError,
  UpstreamError,
  withTimeout,
} from './upstream-http.js';
import type { ResolvedUpstreamDeps, SessionRequestOptions } from './upstream-http.js';
import {
  isResponseFor,
  jsonRpcRequest,
  parseJsonMessage,
  readBodyLimited,
  requestHeaders,
} from './messages.js';
import type { RpcMessage } from './messages.js';
import { openSseStream } from './session-sse-stream.js';
import type { McpConfig } from '../config.js';

/** 在途请求等待者（事件流按 message.id 派发）。 */
export interface PendingWaiter {
  resolve: (message: RpcMessage) => void;
  reject: (error: unknown) => void;
}

export class SseSession {
  declare deps: ResolvedUpstreamDeps;
  declare target: string;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare postUrl: string;
  declare nextId: number;
  declare initialized: boolean;
  declare pending: Map<unknown, PendingWaiter>;
  declare streamController: AbortController | null;
  declare streamGeneration: number;
  declare streamActive: boolean;
  declare streamFatal: { generation: number; error: UpstreamError } | null;
  declare lastEventId: string;
  declare closed: boolean;
  declare reconnectUsed: number;
  declare reconnectLoopRunning: boolean;
  declare reconnectCompletion: Promise<void> | null;
  declare pump?: Promise<void>;

  constructor(deps: ResolvedUpstreamDeps, target: string, config: McpConfig, timeoutMs: number) {
    this.deps = deps;
    this.target = target;
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.postUrl = '';
    this.nextId = 1;
    this.initialized = false;
    this.pending = new Map();
    this.streamController = null;
    this.streamGeneration = 0;
    this.streamActive = false;
    this.streamFatal = null;
    this.lastEventId = '';
    this.closed = false;
    this.reconnectUsed = 0;
    this.reconnectLoopRunning = false;
    this.reconnectCompletion = null;
  }

  rejectPending(error: UpstreamError) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  clearUpstreamState() {
    this.postUrl = '';
    this.initialized = false;
    this.lastEventId = '';
  }

  /** 事件流结束/断开后的统一处理：无 pending 清空 postUrl，有 pending 进入有界重连。 */
  handleStreamFinished(generation: number) {
    if (generation !== this.streamGeneration) return;
    if (this.closed) {
      this.rejectPending(new UpstreamError('upstream_unavailable', '上游连接已关闭'));
      return;
    }
    const fatal =
      this.streamFatal && this.streamFatal.generation === generation
        ? this.streamFatal.error
        : null;
    this.postUrl = '';
    if (fatal) {
      this.clearUpstreamState();
      this.rejectPending(fatal);
      return;
    }
    if (!this.pending.size) {
      // 没有在途请求：丢弃事件流，下一次调用会重新建流。
      this.lastEventId = '';
      return;
    }
    const loop = this.runReconnectLoop();
    if (loop && typeof loop.catch === 'function') loop.catch((): null => null);
  }

  runReconnectLoop(): Promise<void> | null {
    if (this.reconnectLoopRunning || this.closed) return this.reconnectCompletion;
    this.reconnectLoopRunning = true;
    this.reconnectCompletion = (async () => {
      try {
        while (
          !this.closed &&
          this.pending.size > 0 &&
          this.reconnectUsed < this.deps.MCP_SSE_MAX_RECONNECTS
        ) {
          this.reconnectUsed += 1;
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, this.deps.MCP_SSE_RECONNECT_BACKOFF_MS);
            if (typeof timer.unref === 'function') timer.unref();
          });
          if (this.closed || this.pending.size === 0) return;
          try {
            await this.openStream(this.deps.MCP_SSE_ENDPOINT_WAIT_MS, { reconnecting: true });
          } catch {
            // 本次重连失败，按上限继续下一次。
            continue;
          }
          if (this.streamActive) return;
          // 新流在 endpoint 之后立刻又断开，继续消耗重连额度。
        }
        if (this.closed || this.pending.size === 0) return;
        this.clearUpstreamState();
        this.rejectPending(new UpstreamError('upstream_unavailable', '上游事件流已断开且重连失败'));
      } finally {
        this.reconnectLoopRunning = false;
        this.reconnectCompletion = null;
      }
    })();
    return this.reconnectCompletion;
  }

  async openStream(
    timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS,
    { reconnecting = false }: { reconnecting?: boolean } = {},
  ) {
    return openSseStream(this, timeoutMs, reconnecting);
  }

  async ensureStream(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS) {
    if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
    if (this.postUrl && this.streamActive) return;
    if (this.reconnectLoopRunning && this.reconnectCompletion) {
      // 已有重连在进行：等它结束再决定是否复用新流（等待受调用超时约束）。
      await Promise.race([
        this.reconnectCompletion.catch((): null => null),
        new Promise((resolve) => {
          const timer = setTimeout(resolve, Math.max(1, timeoutMs));
          if (typeof timer.unref === 'function') timer.unref();
        }),
      ]);
      if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
      if (this.postUrl && this.streamActive) return;
    }
    await this.openStream(timeoutMs, { reconnecting: false });
  }

  async request(
    method: string,
    params: unknown,
    { timeoutMs = this.timeoutMs }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
    if (!this.postUrl || !this.streamActive)
      await this.ensureStream(Math.min(timeoutMs, this.deps.MCP_INIT_TIMEOUT_MS));
    const id = this.nextId++;
    const message = jsonRpcRequest(id, method, params);
    const timer = withTimeout(timeoutMs);
    const responsePromise = new Promise<RpcMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      timer.controller.signal.addEventListener('abort', () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new UpstreamError('upstream_timeout', '上游调用超时'));
      });
    });
    // POST 本身失败/超时时不会再 await 这个 Promise，标记已处理避免 unhandled rejection。
    responsePromise.catch((): null => null);
    const postUrl = this.postUrl;
    try {
      const { response } = await fetchUpstream(this.deps, postUrl, {
        ...this.postOptions(postUrl),
        body: JSON.stringify(message),
        signal: timer.controller.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        this.pending.delete(id);
        await discardBody(response);
        throw new UpstreamError('upstream_unavailable', `上游消息接口返回 HTTP ${response.status}`);
      }
      // 部分上游会直接在 POST 响应里返回 JSON-RPC 结果。
      const contentType = String(response.headers.get('content-type') || '');
      if (contentType.includes('application/json')) {
        const parsed = parseJsonMessage(await readBodyLimited(this.deps, response));
        if (isResponseFor(parsed, id)) {
          this.pending.delete(id);
          return parsed;
        }
      }
      // 非 JSON POST 响应（常见 202）正文不再使用：取消后再等事件流结果，避免连接悬挂。
      await discardBody(response);
      return await responsePromise;
    } catch (err) {
      this.pending.delete(id);
      if (isTimeout(err)) throw new UpstreamError('upstream_timeout', '上游调用超时');
      throw toUpstreamError(err);
    } finally {
      timer.done();
    }
  }

  async initialize(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS) {
    const response = await this.request(
      'initialize',
      {
        protocolVersion: this.deps.MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: this.deps.MCP_SERVER_VERSION },
      },
      { timeoutMs },
    );
    if (response?.error) {
      throw new UpstreamError(
        'upstream_protocol_error',
        sanitizeMessage(response.error.message || '上游 initialize 失败'),
      );
    }
    this.initialized = true;
    await this.sendNotification('notifications/initialized');
    return response?.result || {};
  }

  /** endpoint 跨源时首跳剥离凭据/自定义头，后续重定向保持剥离。 */
  postOptions(postUrl: string) {
    const crossOrigin = !isSameOrigin(this.target, postUrl);
    return {
      allowPrivate: this.config.allowPrivate,
      method: 'POST',
      headers: crossOrigin
        ? stripCrossOriginHeaders(
            this.target,
            postUrl,
            requestHeaders(this.deps, this.config),
            systemHeaders(this.deps.MCP_PROTOCOL_VERSION),
          )
        : requestHeaders(this.deps, this.config),
      crossOrigin,
    };
  }

  async sendNotification(method: string, params?: unknown) {
    if (!this.postUrl) return;
    const postUrl = this.postUrl;
    const timer = withTimeout(
      Math.min(this.timeoutMs || this.deps.MCP_INIT_TIMEOUT_MS, this.deps.MCP_INIT_TIMEOUT_MS),
    );
    try {
      const { response } = await fetchUpstream(this.deps, postUrl, {
        ...this.postOptions(postUrl),
        body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }),
        signal: timer.controller.signal,
      });
      await discardBody(response);
    } catch {
      /* 通知失败不影响调用 */
    } finally {
      timer.done();
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new UpstreamError('upstream_unavailable', '上游连接已关闭'));
    try {
      this.streamController?.abort();
    } catch {
      /* ignore */
    }
  }
}
