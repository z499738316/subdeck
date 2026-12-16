import { createOutboundDispatcher } from '../../../../infra/outbound-http.js';
import type { OutboundDispatcher } from '../../../../infra/outbound-http.js';
import { readSafeTarget } from '../../../../shared/safe-target.js';
import {
  assertSafeTarget,
  createStageBudget,
  raceBudget,
  remainingBudget,
  sanitizeMessage,
  UpstreamError,
} from './upstream-http.js';
import type {
  DeadlineBudget,
  ResolvedUpstreamDeps,
  SessionRequestOptions,
  StageBudget,
} from './upstream-http.js';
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

interface ResolvedAddress {
  address: string;
  family: number;
}

function normalizeAddresses(raw: unknown): ResolvedAddress[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .map((item) => {
      const view = item as { address?: unknown; family?: unknown } | null;
      const address = String(view?.address ?? item ?? '').trim();
      if (!address) return null;
      const family = Number(view?.family) || (address.includes(':') ? 6 : 4);
      return { address, family };
    })
    .filter((item): item is ResolvedAddress => Boolean(item));
}

interface ConnectionPlan {
  dispatcher: OutboundDispatcher;
}

export class WsSession {
  declare deps: ResolvedUpstreamDeps;
  declare target: string;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare socket: WsSocket | null;
  declare dispatcher: OutboundDispatcher | null;
  declare nextId: number;
  declare pending: Map<unknown, WsPendingWaiter>;
  declare initialized: boolean;
  declare closedError: UpstreamError | null;

  constructor(deps: ResolvedUpstreamDeps, target: string, config: McpConfig, timeoutMs: number) {
    this.deps = deps;
    this.target = target;
    this.config = config;
    this.timeoutMs = Number(timeoutMs) > 0 ? timeoutMs : deps.MCP_INIT_TIMEOUT_MS;
    this.socket = null;
    this.dispatcher = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = false;
    this.closedError = null;
  }

  private async resolvePinnedAddresses(safeUrl: URL): Promise<ResolvedAddress[] | null> {
    const tagged = readSafeTarget(safeUrl);
    if (tagged?.addresses && tagged.addresses.length) {
      return tagged.addresses.map((item) => ({
        address: item.address,
        family: Number(item.family) || 0,
      }));
    }
    // 严格目标必须携带校验阶段固定的地址集合；缺失时 fail-closed，绝不回退系统 DNS。
    if (tagged && !tagged.allowPrivate) {
      throw new UpstreamError('upstream_unavailable', '上游地址缺少安全解析结果');
    }
    const lookup = this.deps.dnsLookup;
    if (typeof lookup !== 'function') return null;
    let hostname: string;
    try {
      hostname = new URL(this.target).hostname.replace(/^\[|\]$/g, '');
    } catch {
      return null;
    }
    if (!hostname) return null;
    let resolved: unknown;
    try {
      resolved = await (lookup as (host: string) => Promise<unknown>)(hostname);
    } catch {
      throw new UpstreamError('upstream_unavailable', '上游地址解析失败');
    }
    const addresses = normalizeAddresses(resolved);
    if (!addresses.length) {
      throw new UpstreamError('upstream_unavailable', '上游地址解析失败');
    }
    return addresses;
  }

  private async createConnection(safeUrl: URL): Promise<ConnectionPlan> {
    const addresses = await this.resolvePinnedAddresses(safeUrl);
    // 每个连接独立 dispatcher：固定已校验地址（或 allowPrivate 交由 net 单次解析），不设全局 dispatcher。
    return { dispatcher: createOutboundDispatcher(addresses) };
  }

  private disposeDispatcher() {
    try {
      this.dispatcher?.destroy();
    } catch {
      /* 已销毁 */
    }
    this.dispatcher = null;
  }

  private handleMessage(event: { data?: unknown }) {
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
  }

  private attachSocketEvents(socket: WsSocket) {
    socket.addEventListener('message', (event) => this.handleMessage(event));
    socket.addEventListener('close', () => {
      this.disposeDispatcher();
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 已断开'));
    });
    socket.addEventListener('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败'));
    });
  }

  private abortConnect(socket: WsSocket) {
    try {
      socket.close();
    } catch {
      /* ignore */
    }
    this.disposeDispatcher();
  }

  private waitForOpen(socket: WsSocket, stage: StageBudget): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        stage.signal.removeEventListener('abort', onAbort);
        fn();
      };
      const fail = () => {
        this.abortConnect(socket);
        settle(() => reject(new UpstreamError('upstream_unavailable', '上游 WebSocket 连接失败')));
      };
      const onAbort = () => {
        this.abortConnect(socket);
        settle(() => reject(new UpstreamError('upstream_timeout', '上游 WebSocket 连接超时')));
      };
      if (stage.signal.aborted) {
        onAbort();
        return;
      }
      stage.signal.addEventListener('abort', onAbort, { once: true });
      socket.addEventListener('open', () => settle(resolve));
      socket.addEventListener('error', fail);
      socket.addEventListener('close', fail);
    });
  }

  async connect(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS, budget?: DeadlineBudget) {
    const WsImpl = this.deps.WebSocketImpl;
    if (typeof WsImpl !== 'function') {
      throw new UpstreamError('upstream_unavailable', '当前 Node 运行时不支持 WebSocket');
    }
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    const timeoutError = () => new UpstreamError('upstream_timeout', '上游 WebSocket 连接超时');
    try {
      if (stage.signal.aborted) throw timeoutError();
      const validated = await raceBudget(
        stage.signal,
        assertSafeTarget(this.target, {
          allowPrivate: this.config.allowPrivate,
          protocols: ['ws:', 'wss:'],
          lookup: this.deps.dnsLookup,
        }),
        timeoutError,
      );
      const plan = await raceBudget(stage.signal, this.createConnection(validated), timeoutError);
      if (stage.signal.aborted) {
        try {
          plan.dispatcher.destroy();
        } catch {
          /* ignore */
        }
        throw timeoutError();
      }
      this.dispatcher = plan.dispatcher;
      // 安全校验探针使用 http/https；WebSocket 仍使用原始 ws/wss 地址（Host/SNI 为原域名）。
      const socket = new WsImpl(new URL(this.target).href, { dispatcher: plan.dispatcher });
      this.socket = socket;
      this.attachSocketEvents(socket);
      await this.waitForOpen(socket, stage);
    } finally {
      stage.done();
    }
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
    { timeoutMs = this.timeoutMs, budget }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    const reqBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
    const timeoutError = () => new UpstreamError('upstream_timeout', '上游调用超时');
    try {
      if (stage.signal.aborted) throw timeoutError();
      if (!this.socket || this.socket.readyState !== 1) {
        const left = remainingBudget(this.deps, stage.deadline);
        if (left <= 0) throw timeoutError();
        await this.connect(Math.min(left, this.deps.MCP_INIT_TIMEOUT_MS), reqBudget);
      }
      if (this.closedError) throw this.closedError;
      if (stage.signal.aborted) throw timeoutError();
      const id = this.nextId++;
      const message = jsonRpcRequest(id, method, params);
      let cleanup = () => {};
      const response = new Promise<RpcMessage>((resolve, reject) => {
        const onAbort = () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(timeoutError());
        };
        cleanup = () => stage.signal.removeEventListener('abort', onAbort);
        stage.signal.addEventListener('abort', onAbort, { once: true });
        this.pending.set(id, {
          resolve: (value) => {
            cleanup();
            resolve(value);
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        });
        if (stage.signal.aborted) onAbort();
      });
      try {
        this.requireSocket().send(JSON.stringify(message));
      } catch {
        cleanup();
        this.pending.delete(id);
        throw new UpstreamError('upstream_unavailable', '上游 WebSocket 发送失败');
      }
      return await response;
    } finally {
      stage.done();
    }
  }

  async initialize(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS, budget?: DeadlineBudget) {
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    const initBudget: DeadlineBudget = { deadline: stage.deadline, signal: stage.signal };
    const timeoutError = () => new UpstreamError('upstream_timeout', '上游初始化超时');
    try {
      if (stage.signal.aborted) throw timeoutError();
      const left = remainingBudget(this.deps, stage.deadline);
      if (left <= 0) throw timeoutError();
      const response = await this.request(
        'initialize',
        {
          protocolVersion: this.deps.MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'subdeck-gateway', version: this.deps.MCP_SERVER_VERSION },
        },
        { timeoutMs: left, budget: initBudget },
      );
      if (response?.error) {
        throw new UpstreamError(
          'upstream_protocol_error',
          sanitizeMessage(response.error.message || '上游 initialize 失败'),
        );
      }
      this.initialized = true;
      if (!stage.signal.aborted && remainingBudget(this.deps, stage.deadline) > 0) {
        try {
          this.requireSocket().send(
            JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
          );
        } catch {
          /* ignore */
        }
      }
      return response?.result || {};
    } finally {
      stage.done();
    }
  }

  close() {
    const socket = this.socket;
    if (!socket) {
      this.disposeDispatcher();
      return;
    }
    try {
      socket.close();
    } catch {
      /* ignore */
    }
    // 等 close 帧发出后再销毁连接 dispatcher；若对端无响应则短延迟兜底释放。
    const timer = setTimeout(() => this.disposeDispatcher(), 200);
    if (typeof timer.unref === 'function') timer.unref();
  }
}
