import { assertSafeTarget, sanitizeMessage, UpstreamError } from './upstream-http.js';
import { jsonRpcRequest, parseJsonMessage } from './messages.js';

export class WsSession {
  constructor(deps, target, config, timeoutMs) {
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
    this.socket = new WsImpl(this.target);
    this.socket.addEventListener('message', (event) => {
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
    this.socket.addEventListener('close', () => {
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 已断开'));
    });
    this.socket.addEventListener('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new UpstreamError('upstream_timeout', '上游 WebSocket 连接超时')),
        timeoutMs,
      );
      this.socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
      });
      this.socket.addEventListener('close', () => {
        clearTimeout(timer);
        reject(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
      });
    });
  }

  fail(err) {
    if (!this.closedError) this.closedError = err;
    for (const waiter of this.pending.values()) waiter.reject(err);
    this.pending.clear();
  }

  async request(method, params, { timeoutMs = this.timeoutMs } = {}) {
    if (!this.socket || this.socket.readyState !== 1)
      await this.connect(Math.min(timeoutMs, this.deps.MCP_INIT_TIMEOUT_MS));
    if (this.closedError) throw this.closedError;
    const id = this.nextId++;
    const message = jsonRpcRequest(id, method, params);
    const response = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new UpstreamError('upstream_timeout', '上游调用超时'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      this.socket.send(JSON.stringify(message));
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
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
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
