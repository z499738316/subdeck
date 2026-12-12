import { assertSafeTarget, sanitizeMessage, UpstreamError } from './upstream-http.js';
import type { ResolvedUpstreamDeps, SessionRequestOptions } from './upstream-http.js';
import { jsonRpcRequest, parseJsonMessage } from './messages.js';
import type { RpcMessage } from './messages.js';
import type { McpConfig } from '../config.js';

/** WebSocket 实例 seam（只声明会话用到的成员）。 */
export interface WsSocket {
  readyState: number;
  addEventListener(event: string, listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
}

/** 在途 WS 请求等待者（按 JSON-RPC id 派发）。 */
export interface WsPendingWaiter {
  resolve: (message: RpcMessage) => void;
  reject: (error: unknown) => void;
}

export class WsSession {
  declare deps: ResolvedUpstreamDeps;
  declare target: string;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare socket: WsSocket | null;
  declare nextId: number;
  declare pending: Map<unknown, WsPendingWaiter>;
  declare initialized: boolean;
  declare closedError: UpstreamError | null;

  constructor(deps: ResolvedUpstreamDeps, target: string, config: McpConfig, timeoutMs: number) {
    this.deps = deps;
    this.target = target;
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = false;
    this.closedError = null;
  }

  async connect(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS) {
    const WsImpl = this.deps.WebSocketImpl;
    if (typeof WsImpl !== 'function') {
      throw new UpstreamError('upstream_unavailable', '当前 Node 运行时不支持 WebSocket');
    }
    await assertSafeTarget(this.target, {
      allowPrivate: this.config.allowPrivate,
      protocols: ['ws:', 'wss:'],
    });
    const socket = new WsImpl(this.target);
    this.socket = socket;
    socket.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : '';
      if (!text) return;
      if (text.length > this.deps.MCP_UPSTREAM_BODY_LIMIT) {
        this.fail(new UpstreamError('upstream_response_too_large', '上游 WebSocket 消息超过 4 MB'));
        return;
      }
      const message = parseJsonMessage(text);
      if (!message) {
        this.fail(new UpstreamError('upstream_protocol_error', '上游返回非 JSON 帧'));
        return;
      }
      const waiter = this.pending.get(message.id);
      if (waiter) {
        this.pending.delete(message.id);
        waiter.resolve(message);
      }
    });
    socket.addEventListener('close', () => {
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 已断开'));
    });
    socket.addEventListener('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new UpstreamError('upstream_timeout', '上游 WebSocket 连接超时')),
        timeoutMs,
      );
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
      });
      socket.addEventListener('close', () => {
        clearTimeout(timer);
        reject(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
      });
    });
  }

  /** 已建立的 socket；request/initialize 保证连接后才取用。 */
  requireSocket(): WsSocket {
    const socket = this.socket;
    if (!socket) throw new UpstreamError('upstream_unavailable', '上游 WebSocket 未连接');
    return socket;
  }

  fail(err: UpstreamError) {
    if (!this.closedError) this.closedError = err;
    for (const waiter of this.pending.values()) waiter.reject(err);
    this.pending.clear();
  }

  async request(
    method: string,
    params: unknown,
    { timeoutMs = this.timeoutMs }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    if (!this.socket || this.socket.readyState !== 1)
      await this.connect(Math.min(timeoutMs, this.deps.MCP_INIT_TIMEOUT_MS));
    if (this.closedError) throw this.closedError;
    const id = this.nextId++;
    const message = jsonRpcRequest(id, method, params);
    const response = new Promise<RpcMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new UpstreamError('upstream_timeout', '上游调用超时'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      this.requireSocket().send(JSON.stringify(message));
    } catch {
      this.pending.delete(id);
      throw new UpstreamError('upstream_unavailable', '上游 WebSocket 发送失败');
    }
    return await response;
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
    try {
      this.requireSocket().send(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      );
    } catch {
      /* ignore */
    }
    return response?.result || {};
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      /* ignore */
    }
  }
}
