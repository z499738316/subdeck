/**
 * MCP 上游传输（http / sse / ws / stdio）。
 *
 * 客户端始终使用 Streamable HTTP；这里只负责网关到上游的连接。
 * 所有上游凭据只来自加密配置，绝不转发客户端的 Authorization /
 * Cookie / X-Forwarded-* / X-Subdeck-Proxy-Token。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR } from './paths.js';
import { assertSafeUrl } from './tvbox.js';
import { MCP_PROTOCOL_VERSION, MCP_SERVER_VERSION } from './mcp-server.js';

export const MCP_INIT_TIMEOUT_MS = 10_000;
export const MCP_CALL_TIMEOUT_DEFAULT_MS = 60_000;
export const MCP_CALL_TIMEOUT_MAX_MS = 300_000;
export const MCP_UPSTREAM_BODY_LIMIT = 4 * 1024 * 1024;
export const MCP_UPSTREAM_SSE_EVENT_LIMIT = 1024 * 1024;
export const MCP_UPSTREAM_MAX_TOOLS = 1000;
export const MCP_STDIO_OUTPUT_LIMIT = 1024 * 1024;
export const MCP_STDIO_MAX_CONCURRENCY = 8;
/** 同一 stdio 上游连续启动/握手/崩溃失败达到该次数后进入冷却。 */
export const MCP_STDIO_MAX_RESTARTS = 3;
/** stdio 连续失败后的冷却时间（毫秒）。 */
export const MCP_STDIO_RESTART_COOLDOWN_MS = 30_000;
export const MCP_REDIRECT_LIMIT = 3;
/** SSE 调用内断线重连上限（次数）与退避。 */
export const MCP_SSE_MAX_RECONNECTS = 2;
export const MCP_SSE_RECONNECT_BACKOFF_MS = 100;
/** 单次重连等待 upstream endpoint 事件的上限（毫秒）。 */
export const MCP_SSE_ENDPOINT_WAIT_MS = 3000;

export class UpstreamError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
  }
}

function sanitizeMessage(value) {
  return String(value || '')
    .replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\/\/[^/@\s]+@/g, '//[REDACTED]@')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .slice(0, 200);
}

export function toUpstreamError(err, fallback = 'upstream_unavailable') {
  if (err instanceof UpstreamError) return err;
  const aborted = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
  return new UpstreamError(aborted ? 'upstream_timeout' : fallback, sanitizeMessage(err?.message));
}

function isTimeout(err) {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'ETIMEDOUT';
}

function withTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  if (typeof timer.unref === 'function') timer.unref();
  return { controller, done: () => clearTimeout(timer) };
}

async function assertSafeTarget(url, { allowPrivate, protocols = ['http:', 'https:'] } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不合法');
  }
  if (!protocols.includes(parsed.protocol)) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 协议不支持');
  }
  if (parsed.username || parsed.password) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不允许包含账号密码');
  }
  const probe =
    parsed.protocol === 'ws:'
      ? `http://${parsed.host}${parsed.pathname}${parsed.search}`
      : parsed.protocol === 'wss:'
        ? `https://${parsed.host}${parsed.pathname}${parsed.search}`
        : parsed.toString();
  try {
    await assertSafeUrl(probe, { allowPrivate: Boolean(allowPrivate) });
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游地址被安全策略拒绝');
  }
}

async function followRedirect(url, response, { allowPrivate, method, headers, body, signal }) {
  let current = url;
  let nextResponse = response;
  for (let redirects = 0; redirects < MCP_REDIRECT_LIMIT; redirects += 1) {
    if (nextResponse.status < 300 || nextResponse.status >= 400) return nextResponse;
    const location = nextResponse.headers.get('location');
    if (!location) return nextResponse;
    const target = new URL(location, current).toString();
    await assertSafeTarget(target, { allowPrivate });
    current = target;
    nextResponse = await fetch(target, { method, headers, body, redirect: 'manual', signal });
  }
  throw new UpstreamError('upstream_protocol_error', '上游重定向次数过多');
}

async function readBodyLimited(response, limit = MCP_UPSTREAM_BODY_LIMIT) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value?.byteLength || 0;
    if (bytes > limit) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new UpstreamError('upstream_response_too_large', '上游响应体超过 4 MB');
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

function sseEvents(text) {
  const events = [];
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return events;
}

function parseJsonMessage(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 解析单个 SSE 事件块（不含结尾空行）。 */
function parseSseBlock(block) {
  let event = 'message';
  let id = '';
  const data = [];
  for (const line of String(block || '').split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  return { event, id, data: data.join('\n') };
}

function jsonRpcRequest(id, method, params) {
  const payload = { jsonrpc: '2.0', id, method };
  if (params !== undefined) payload.params = params;
  return payload;
}

function isResponseFor(message, id) {
  return message && typeof message === 'object' && !Array.isArray(message) && message.id === id;
}

function requestHeaders(config, extra = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MCP_PROTOCOL_VERSION,
    ...extra,
  };
  for (const item of config.headers || []) headers[item.key] = item.value;
  return headers;
}

/* ------------------------------- http ------------------------------- */

class HttpSession {
  constructor(target, config, timeoutMs) {
    this.target = target;
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.sessionId = '';
    this.initialized = false;
    this.nextId = 1;
  }

  async sendRaw(message, timeoutMs = this.timeoutMs) {
    const body = JSON.stringify(message);
    const headers = requestHeaders(this.config, this.sessionId ? { 'mcp-session-id': this.sessionId } : {});
    const timer = withTimeout(timeoutMs);
    try {
      let response = await fetch(this.target, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: timer.controller.signal,
      });
      response = await followRedirect(this.target, response, {
        allowPrivate: this.config.allowPrivate,
        method: 'POST',
        headers,
        body,
        signal: timer.controller.signal,
      });
      const session = response.headers.get('mcp-session-id');
      if (session) this.sessionId = session;
      if (response.status === 404 || response.status === 400) {
        const err = new UpstreamError('upstream_protocol_error', `上游返回 HTTP ${response.status}`);
        err.sessionExpired = true;
        throw err;
      }
      if (response.status < 200 || response.status >= 300) {
        throw new UpstreamError('upstream_unavailable', `上游返回 HTTP ${response.status}`);
      }
      const contentType = String(response.headers.get('content-type') || '');
      if (contentType.includes('text/event-stream')) {
        const text = await readBodyLimited(response);
        for (const event of sseEvents(text)) {
          const parsed = parseJsonMessage(event.data);
          if (isResponseFor(parsed, message.id)) return parsed;
        }
        throw new UpstreamError('upstream_protocol_error', '上游事件流没有返回 JSON-RPC 响应');
      }
      const text = await readBodyLimited(response);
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

  async initialize(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    const id = this.nextId++;
    const response = await this.sendRaw(
      jsonRpcRequest(id, 'initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: MCP_SERVER_VERSION },
      }),
      timeoutMs
    );
    if (!response || response.error) {
      throw new UpstreamError('upstream_protocol_error', sanitizeMessage(response?.error?.message || '上游 initialize 失败'));
    }
    this.initialized = true;
    await this.sendRaw(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      timeoutMs
    ).catch(() => null);
    return response.result || {};
  }

  async request(method, params, { timeoutMs = this.timeoutMs, retry = true } = {}) {
    if (!this.initialized) await this.initialize(Math.min(timeoutMs, MCP_INIT_TIMEOUT_MS));
    const id = this.nextId++;
    try {
      const response = await this.sendRaw(jsonRpcRequest(id, method, params), timeoutMs);
      if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
      return response;
    } catch (err) {
      if (retry && err?.sessionExpired) {
        this.initialized = false;
        this.sessionId = '';
        await this.initialize(Math.min(timeoutMs, MCP_INIT_TIMEOUT_MS));
        const nextId = this.nextId++;
        const response = await this.sendRaw(jsonRpcRequest(nextId, method, params), timeoutMs);
        if (!response) throw new UpstreamError('upstream_protocol_error', '上游没有返回响应');
        return response;
      }
      throw err;
    }
  }
}

/* -------------------------------- sse -------------------------------- */

/**
 * HTTP+SSE 上游会话。
 *
 * 调用内断线重连：事件流结束/断开且仍有 pending 请求时，按 Last-Event-ID
 * 有上限地重连（次数、退避、单次等待 endpoint 时间都有上限），服务端可据此
 * 重放响应事件继续 pending；重连耗尽后以 upstream_unavailable 拒绝 pending，
 * 并清空 postUrl/initialized/lastEventId，避免下一次调用复用陈旧状态。
 * 没有 pending 时断开仅清空 postUrl，下一次调用重新建流。
 */
export class SseSession {
  constructor(target, config, timeoutMs) {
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

  rejectPending(error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  clearUpstreamState() {
    this.postUrl = '';
    this.initialized = false;
    this.lastEventId = '';
  }

  /** 事件流结束/断开后的统一处理：无 pending 清空 postUrl，有 pending 进入有界重连。 */
  handleStreamFinished(generation) {
    if (generation !== this.streamGeneration) return;
    if (this.closed) {
      this.rejectPending(new UpstreamError('upstream_unavailable', '上游连接已关闭'));
      return;
    }
    const fatal =
      this.streamFatal && this.streamFatal.generation === generation ? this.streamFatal.error : null;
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
    if (loop && typeof loop.catch === 'function') loop.catch(() => null);
  }

  runReconnectLoop() {
    if (this.reconnectLoopRunning || this.closed) return this.reconnectCompletion;
    this.reconnectLoopRunning = true;
    this.reconnectCompletion = (async () => {
      try {
        while (
          !this.closed &&
          this.pending.size > 0 &&
          this.reconnectUsed < MCP_SSE_MAX_RECONNECTS
        ) {
          this.reconnectUsed += 1;
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, MCP_SSE_RECONNECT_BACKOFF_MS);
            if (typeof timer.unref === 'function') timer.unref();
          });
          if (this.closed || this.pending.size === 0) return;
          try {
            await this.openStream(MCP_SSE_ENDPOINT_WAIT_MS, { reconnecting: true });
          } catch {
            // 本次重连失败（连接/endpoint 超时/非法 endpoint），按上限继续下一次。
            continue;
          }
          if (this.streamActive) return; // 重连成功，继续等待服务端按 Last-Event-ID 重放
          // 新流在 endpoint 之后立刻又断开，继续消耗重连额度。
        }
        if (this.closed || this.pending.size === 0) return;
        this.clearUpstreamState();
        this.rejectPending(
          new UpstreamError('upstream_unavailable', '上游事件流已断开且重连失败')
        );
      } finally {
        this.reconnectLoopRunning = false;
        this.reconnectCompletion = null;
      }
    })();
    return this.reconnectCompletion;
  }

  async openStream(timeoutMs = MCP_INIT_TIMEOUT_MS, { reconnecting = false } = {}) {
    if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
    const generation = ++this.streamGeneration;
    this.streamActive = false;
    this.streamFatal = null;
    const timer = withTimeout(timeoutMs);
    const controller = timer.controller;
    this.streamController = controller;
    let settled = false;
    let resolveEndpoint;
    let rejectEndpoint;
    const endpointReady = new Promise((resolve, reject) => {
      resolveEndpoint = resolve;
      rejectEndpoint = reject;
    });
    const settleEndpoint = (err) => {
      if (settled) return;
      settled = true;
      if (err) rejectEndpoint(err);
      else resolveEndpoint();
    };
    const endpointAborted = new Promise((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new UpstreamError('upstream_timeout', '等待上游 endpoint 事件超时')),
        { once: true }
      );
    });
    try {
      const headers = requestHeaders(this.config, { accept: 'text/event-stream' });
      if (reconnecting && this.lastEventId) headers['last-event-id'] = this.lastEventId;
      const response = await fetch(this.target, {
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new UpstreamError('upstream_unavailable', `上游事件流返回 HTTP ${response.status}`);
      }
      if (!String(response.headers.get('content-type') || '').includes('text/event-stream')) {
        throw new UpstreamError('upstream_protocol_error', '上游没有返回事件流');
      }
      const reader = response.body?.getReader();
      if (!reader) throw new UpstreamError('upstream_protocol_error', '上游事件流为空');
      const decoder = new TextDecoder();
      let buffer = '';
      const pump = (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf('\n\n');
            while (index !== -1) {
              const block = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              index = buffer.indexOf('\n\n');
              const parsed = parseSseBlock(block);
              if (parsed.id) this.lastEventId = parsed.id;
              if (!parsed.data) continue;
              if (parsed.event === 'endpoint') {
                let endpointError = null;
                let nextUrl = '';
                try {
                  nextUrl = new URL(parsed.data, this.target).toString();
                  // endpoint 事件等同于新的上游地址：协议/私网/回环/内嵌凭据
                  // 与 allowPrivate 约束都要重新校验，防止被上游引向内网（SSRF）。
                  await assertSafeTarget(nextUrl, {
                    allowPrivate: this.config.allowPrivate,
                    protocols: ['http:', 'https:'],
                  });
                } catch (err) {
                  endpointError =
                    err instanceof UpstreamError
                      ? err
                      : new UpstreamError('upstream_protocol_error', '上游 endpoint 事件不合法');
                }
                if (endpointError) {
                  // 非法 endpoint：postUrl 保持空，绝不向其 POST；断开事件流。
                  this.postUrl = '';
                  this.streamFatal = { generation, error: endpointError };
                  settleEndpoint(endpointError);
                  try {
                    controller.abort();
                  } catch {
                    /* ignore */
                  }
                  return;
                }
                this.postUrl = nextUrl;
                if (generation === this.streamGeneration) this.streamActive = true;
                settleEndpoint();
                continue;
              }
              if (parsed.data.length > MCP_UPSTREAM_SSE_EVENT_LIMIT) {
                const tooLarge = new UpstreamError(
                  'upstream_response_too_large',
                  '上游 SSE 事件超过 1 MB'
                );
                this.postUrl = '';
                this.streamFatal = { generation, error: tooLarge };
                settleEndpoint(tooLarge);
                try {
                  controller.abort();
                } catch {
                  /* ignore */
                }
                return;
              }
              const message = parseJsonMessage(parsed.data);
              if (!message) continue;
              const waiter = this.pending.get(message.id);
              if (waiter) {
                this.pending.delete(message.id);
                this.reconnectUsed = 0;
                waiter.resolve(message);
              }
            }
          }
        } catch (err) {
          // 读流异常（含 close()/endpoint 非法触发的 abort）：交由 finish 统一收敛。
          if (this.closed) {
            /* close() 已拒绝 pending */
          }
        } finally {
          if (generation === this.streamGeneration) this.streamActive = false;
          settleEndpoint(
            new UpstreamError('upstream_unavailable', '上游事件流在 endpoint 事件前断开')
          );
          try {
            this.handleStreamFinished(generation);
          } catch {
            /* 清理阶段的异常不影响调用方 */
          }
        }
      })();
      this.pump = pump;
      await Promise.race([endpointReady, endpointAborted]);
      if (this.streamFatal && this.streamFatal.generation === generation) {
        throw this.streamFatal.error;
      }
      return this;
    } catch (err) {
      if (isTimeout(err)) throw new UpstreamError('upstream_timeout', '上游连接超时');
      throw toUpstreamError(err);
    } finally {
      timer.done();
    }
  }

  async ensureStream(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
    if (this.postUrl && this.streamActive) return;
    if (this.reconnectLoopRunning && this.reconnectCompletion) {
      // 已有重连在进行：等它结束再决定是否复用新流（等待受调用超时约束）。
      await Promise.race([
        this.reconnectCompletion.catch(() => null),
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

  async request(method, params, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) throw new UpstreamError('upstream_unavailable', '上游连接已关闭');
    if (!this.postUrl || !this.streamActive) {
      await this.ensureStream(Math.min(timeoutMs, MCP_INIT_TIMEOUT_MS));
    }
    const id = this.nextId++;
    const message = jsonRpcRequest(id, method, params);
    const timer = withTimeout(timeoutMs);
    const responsePromise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      timer.controller.signal.addEventListener('abort', () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new UpstreamError('upstream_timeout', '上游调用超时'));
      });
    });
    // POST 本身失败/超时时不会再 await 这个 Promise，标记已处理避免 unhandled rejection。
    responsePromise.catch(() => null);
    const postUrl = this.postUrl;
    try {
      const response = await fetch(postUrl, {
        method: 'POST',
        headers: requestHeaders(this.config),
        body: JSON.stringify(message),
        signal: timer.controller.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        this.pending.delete(id);
        throw new UpstreamError('upstream_unavailable', `上游消息接口返回 HTTP ${response.status}`);
      }
      // 部分上游会直接在 POST 响应里返回 JSON-RPC 结果。
      const contentType = String(response.headers.get('content-type') || '');
      if (contentType.includes('application/json')) {
        const parsed = parseJsonMessage(await readBodyLimited(response));
        if (isResponseFor(parsed, id)) {
          this.pending.delete(id);
          return parsed;
        }
      }
      return await responsePromise;
    } catch (err) {
      this.pending.delete(id);
      if (isTimeout(err)) throw new UpstreamError('upstream_timeout', '上游调用超时');
      throw toUpstreamError(err);
    } finally {
      timer.done();
    }
  }

  async initialize(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    const response = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: MCP_SERVER_VERSION },
      },
      { timeoutMs }
    );
    if (response?.error) {
      throw new UpstreamError('upstream_protocol_error', sanitizeMessage(response.error.message || '上游 initialize 失败'));
    }
    this.initialized = true;
    await this.sendNotification('notifications/initialized');
    return response?.result || {};
  }

  async sendNotification(method, params) {
    if (!this.postUrl) return;
    try {
      await fetch(this.postUrl, {
        method: 'POST',
        headers: requestHeaders(this.config),
        body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }),
      });
    } catch {
      /* 通知失败不影响调用 */
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    // 主动关闭：拒绝 pending，且后续事件流结束不会再触发重连。
    this.rejectPending(new UpstreamError('upstream_unavailable', '上游连接已关闭'));
    try {
      this.streamController?.abort();
    } catch {
      /* ignore */
    }
  }
}

/* --------------------------------- ws --------------------------------- */

class WsSession {
  constructor(target, config, timeoutMs) {
    this.target = target;
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = false;
    this.closedError = null;
  }

  async connect(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    if (typeof WebSocket !== 'function') {
      throw new UpstreamError('upstream_unavailable', '当前 Node 运行时不支持 WebSocket');
    }
    await assertSafeTarget(this.target, {
      allowPrivate: this.config.allowPrivate,
      protocols: ['ws:', 'wss:'],
    });
    this.socket = new WebSocket(this.target);
    this.socket.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : '';
      if (!text) return;
      if (text.length > MCP_UPSTREAM_BODY_LIMIT) {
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
        timeoutMs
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
    if (!this.socket || this.socket.readyState !== 1) await this.connect(Math.min(timeoutMs, MCP_INIT_TIMEOUT_MS));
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

  async initialize(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    const response = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: MCP_SERVER_VERSION },
      },
      { timeoutMs }
    );
    if (response?.error) {
      throw new UpstreamError('upstream_protocol_error', sanitizeMessage(response.error.message || '上游 initialize 失败'));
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

/* -------------------------------- stdio -------------------------------- */

let stdioActive = 0;

/**
 * 同一 stdio 上游的串行队列：按命令/参数/cwd/env 生成稳定 key，
 * 保证同一上游同时最多 1 个在途会话（initialize + tools/list/call 全生命周期）。
 */
const stdioLocks = new Map();
/** key -> { failures, cooldownUntil }：连续启动/握手/进程崩溃失败计数与冷却。 */
const stdioRestartState = new Map();

function stdioUpstreamKey(config = {}) {
  const env = (Array.isArray(config.env) ? config.env : [])
    .map((item) => [String(item?.key || ''), String(item?.value ?? '')])
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return JSON.stringify({
    command: String(config.command || ''),
    args: Array.isArray(config.args) ? config.args.map(String) : [],
    cwd: String(config.cwd || ''),
    env,
  });
}

function withStdioLock(key, task) {
  const previous = stdioLocks.get(key) || Promise.resolve();
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => hold);
  stdioLocks.set(key, tail);
  const run = (async () => {
    await previous.catch(() => null);
    try {
      return await task();
    } finally {
      release();
      if (stdioLocks.get(key) === tail) stdioLocks.delete(key);
    }
  })();
  return run;
}

function getStdioRestartState(key) {
  let state = stdioRestartState.get(key);
  if (!state) {
    state = { failures: 0, cooldownUntil: 0 };
    stdioRestartState.set(key, state);
  }
  return state;
}

/** 冷却期内快速失败，不再 spawn；冷却结束后清零计数允许重试。 */
function assertStdioRestartAllowed(key) {
  const state = stdioRestartState.get(key);
  if (!state) return;
  if (state.cooldownUntil && state.cooldownUntil > Date.now()) {
    throw new UpstreamError(
      'upstream_unavailable',
      '该 stdio 上游连续启动失败，已暂停，请稍后重试'
    );
  }
  if (state.cooldownUntil) {
    state.failures = 0;
    state.cooldownUntil = 0;
  }
}

/** 只统计启动/握手/进程崩溃类失败；普通调用超时、超大输出不计入。 */
function recordStdioFailure(key) {
  const state = getStdioRestartState(key);
  state.failures += 1;
  if (state.failures >= MCP_STDIO_MAX_RESTARTS) {
    state.cooldownUntil = Date.now() + MCP_STDIO_RESTART_COOLDOWN_MS;
  }
}

function recordStdioSuccess(key) {
  const state = stdioRestartState.get(key);
  if (!state) return;
  state.failures = 0;
  state.cooldownUntil = 0;
}

function stdioEnvironment(config) {
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: path.join(DATA_DIR, 'mcp-home'),
    LANG: 'C.UTF-8',
    TZ: process.env.TZ || 'UTC',
  };
  try {
    fs.mkdirSync(env.HOME, { recursive: true });
  } catch {
    /* HOME 创建失败时子进程仍可运行 */
  }
  for (const item of config.env || []) env[item.key] = item.value;
  return env;
}

function resolveStdioCwd(config) {
  const defaultDir = path.join(DATA_DIR, 'mcp-work');
  const requested = String(config.cwd || '').trim();
  try {
    fs.mkdirSync(defaultDir, { recursive: true });
  } catch {
    /* ignore */
  }
  if (!requested) return defaultDir;
  let real;
  try {
    real = fs.realpathSync(requested);
  } catch {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 不存在');
  }
  const dataReal = fs.realpathSync(DATA_DIR);
  if (real !== dataReal && !real.startsWith(`${dataReal}${path.sep}`)) {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 超出数据目录');
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 不是目录');
  }
  return real;
}

/**
 * stdio 会话按调用创建：调用结束在 finally 立即 kill()，不保留空闲子进程。
 * 因此不存在常驻空闲会话，天然严于“空闲 5 分钟回收”的上限。
 */
class StdioSession {
  constructor(config, timeoutMs, { onCrash } = {}) {
    this.config = config;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.initialized = false;
    this.failed = null;
    this.closing = false;
    this.crashReported = false;
    this.slotHeld = false;
    this.onCrash = typeof onCrash === 'function' ? onCrash : null;
  }

  releaseSlot() {
    if (!this.slotHeld) return;
    this.slotHeld = false;
    stdioActive = Math.max(0, stdioActive - 1);
  }

  async start() {
    if (stdioActive >= MCP_STDIO_MAX_CONCURRENCY) {
      throw new UpstreamError('upstream_unavailable', 'stdio 并发已达上限');
    }
    const cwd = resolveStdioCwd(this.config);
    stdioActive += 1;
    this.slotHeld = true;
    try {
      this.child = spawn(this.config.command, this.config.args || [], {
        cwd,
        env: stdioEnvironment(this.config),
        shell: false,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      this.releaseSlot();
      throw new UpstreamError('upstream_unavailable', 'stdio 进程启动失败');
    }
    const reportCrash = () => {
      // 只有 initialize 成功后、且不是我们主动 kill 的退出才算“进程崩溃”。
      if (this.closing || !this.initialized || this.crashReported) return;
      this.crashReported = true;
      try {
        this.onCrash?.();
      } catch {
        /* ignore */
      }
    };
    this.child.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程启动失败'));
      reportCrash();
    });
    this.child.on('exit', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程已退出'));
      reportCrash();
    });
    // 子进程提前退出后写入 stdin 会触发 EPIPE；未监听会变成 uncaught error 并拖垮服务。
    this.child.stdin.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程写入失败'));
    });
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
      if (this.stderr.length > MCP_STDIO_OUTPUT_LIMIT) {
        this.stderr = this.stderr.slice(-MCP_STDIO_OUTPUT_LIMIT);
      }
    });
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      if (this.buffer.length > MCP_STDIO_OUTPUT_LIMIT) {
        this.fail(new UpstreamError('upstream_output_too_large', 'stdio 输出超过 1 MB'));
        this.kill();
        return;
      }
      let index = this.buffer.indexOf('\n');
      while (index !== -1) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        index = this.buffer.indexOf('\n');
        if (!line) continue;
        const message = parseJsonMessage(line);
        if (!message) continue;
        const waiter = this.pending.get(message.id);
        if (waiter) {
          this.pending.delete(message.id);
          waiter.resolve(message);
        }
      }
    });
  }

  fail(err) {
    if (!this.failed) this.failed = err;
    for (const waiter of this.pending.values()) waiter.reject(err);
    this.pending.clear();
  }

  async request(method, params, { timeoutMs = this.timeoutMs } = {}) {
    if (!this.child) await this.start();
    if (this.failed) throw this.failed;
    const id = this.nextId++;
    const message = jsonRpcRequest(id, method, params);
    const response = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new UpstreamError('upstream_timeout', 'stdio 调用超时'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      this.pending.delete(id);
      throw new UpstreamError('upstream_unavailable', 'stdio 进程写入失败');
    }
    return await response;
  }

  async initialize(timeoutMs = MCP_INIT_TIMEOUT_MS) {
    const response = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: MCP_SERVER_VERSION },
      },
      { timeoutMs }
    );
    if (response?.error) {
      throw new UpstreamError('upstream_protocol_error', sanitizeMessage(response.error.message || '上游 initialize 失败'));
    }
    this.initialized = true;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    } catch {
      /* ignore */
    }
    return response?.result || {};
  }

  kill() {
    this.closing = true;
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        if (child.exitCode === null) {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill('SIGTERM');
          }
          const timer = setTimeout(() => {
            try {
              if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
            } catch {
              try {
                child.kill('SIGKILL');
              } catch {
                /* ignore */
              }
            }
          }, 2000);
          if (typeof timer.unref === 'function') timer.unref();
        }
      } catch {
        /* ignore */
      }
    }
    this.releaseSlot();
  }

  /**
   * 结束会话：SIGTERM → 等待退出（最多 1.5 秒，之后由 kill() 的 SIGKILL 兜底）。
   * 等待退出后再释放同一上游的串行锁，避免新旧进程短暂重叠。
   */
  async shutdown() {
    const child = this.child;
    this.kill();
    if (!child || child.exitCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1500);
      if (typeof timer.unref === 'function') timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

/* ----------------------------- 会话创建 ----------------------------- */

async function openSession(row, { timeoutMs = MCP_INIT_TIMEOUT_MS } = {}) {
  const config = row.config;
  if (row.transport === 'stdio') {
    const key = stdioUpstreamKey(config);
    // 冷却期内直接快速失败，不再 spawn 新进程。
    assertStdioRestartAllowed(key);
    const session = new StdioSession(config, timeoutMs, {
      onCrash: () => recordStdioFailure(key),
    });
    try {
      await session.start();
      await session.initialize(timeoutMs);
      // initialize 成功即视为一次成功启动，清零连续失败计数。
      recordStdioSuccess(key);
      return session;
    } catch (err) {
      // 启动/握手失败计入重启上限；普通调用超时与超大输出不经过这里。
      recordStdioFailure(key);
      session.kill();
      throw toUpstreamError(err);
    }
  }
  const target = config.url;
  await assertSafeTarget(target, {
    allowPrivate: config.allowPrivate,
    protocols: row.transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'],
  });
  if (row.transport === 'http') {
    const session = new HttpSession(target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  if (row.transport === 'sse') {
    const session = new SseSession(target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  if (row.transport === 'ws') {
    const session = new WsSession(target, config, timeoutMs);
    await session.initialize(timeoutMs);
    return session;
  }
  throw new UpstreamError('upstream_unavailable', '不支持的上游传输方式');
}

function closeSession(session) {
  try {
    if (typeof session?.kill === 'function') session.kill();
    else session?.close?.();
  } catch {
    /* ignore */
  }
}

/** 关闭会话；stdio 会等待子进程退出后再返回，确保同一上游的串行锁覆盖到进程结束。 */
async function closeSessionAsync(session) {
  try {
    if (session && typeof session.shutdown === 'function') await session.shutdown();
    else closeSession(session);
  } catch {
    /* 清理失败不影响调用结果 */
  }
}

function sanitizeToolName(name) {
  return String(name || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 128);
}

/**
 * 清洗并去重上游工具名。
 *
 * 规则：先按**原始工具名升序稳定排序**，再逐个 sanitize；映射到同一清洗名的
 * 工具保留排序后第一个，其余记录到 conflicts（不静默丢弃）。
 * 返回 { tools, conflicts }；conflicts 每项含 name/originalName/keptOriginalName。
 */
export function normalizeUpstreamTools(list) {
  const candidates = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const originalName = String(item.name || '');
    if (!originalName) continue;
    candidates.push({ item, originalName });
  }
  // 原始工具名升序（按码点比较，保证跨环境稳定）；Array#sort 本身稳定。
  candidates.sort((left, right) =>
    left.originalName < right.originalName ? -1 : left.originalName > right.originalName ? 1 : 0
  );
  const tools = [];
  const conflicts = [];
  const keptOriginalBySanitized = new Map();
  for (const { item, originalName } of candidates) {
    const name = sanitizeToolName(originalName);
    if (!name) continue;
    const keptOriginalName = keptOriginalBySanitized.get(name);
    if (keptOriginalName !== undefined) {
      conflicts.push({ name, originalName, keptOriginalName });
      continue;
    }
    keptOriginalBySanitized.set(name, originalName);
    tools.push({
      name,
      originalName,
      title: String(item.title || item.annotations?.title || originalName),
      description: String(item.description || ''),
      inputSchema:
        item.inputSchema && typeof item.inputSchema === 'object'
          ? item.inputSchema
          : { type: 'object', properties: {} },
      annotations: item.annotations && typeof item.annotations === 'object' ? item.annotations : {},
    });
  }
  return { tools, conflicts };
}

/**
 * 跨全部页收集**原始**工具，最后统一 normalize 一次，保证全局排序/去重稳定。
 * 单上游最多 MCP_UPSTREAM_MAX_TOOLS 个（超出截断并标记 truncated）。
 */
async function collectTools(session, timeoutMs) {
  const raw = [];
  let cursor;
  const normalize = () => normalizeUpstreamTools(raw);
  for (let page = 0; page < 100; page += 1) {
    const response = await session.request(
      'tools/list',
      cursor ? { cursor } : {},
      { timeoutMs, retry: true }
    );
    if (response?.error) {
      throw new UpstreamError(
        'upstream_protocol_error',
        sanitizeMessage(response.error.message || '上游 tools/list 失败')
      );
    }
    if (Array.isArray(response?.result?.tools)) raw.push(...response.result.tools);
    const result = normalize();
    if (result.tools.length >= MCP_UPSTREAM_MAX_TOOLS) {
      return {
        tools: result.tools.slice(0, MCP_UPSTREAM_MAX_TOOLS),
        conflicts: result.conflicts,
        truncated: true,
      };
    }
    cursor = response?.result?.nextCursor;
    if (!cursor) {
      return { tools: result.tools, conflicts: result.conflicts, truncated: false };
    }
  }
  const result = normalize();
  return {
    tools: result.tools.slice(0, MCP_UPSTREAM_MAX_TOOLS),
    conflicts: result.conflicts,
    truncated: Boolean(cursor) || result.tools.length >= MCP_UPSTREAM_MAX_TOOLS,
  };
}

/**
 * 连接上游并拉取工具列表（initialize + tools/list，处理分页）。
 * 总预算默认 10 秒；超时抛出 upstream_timeout，由调用方决定是否用缓存。
 */
function withStdioSerialization(row, task) {
  if (row?.transport !== 'stdio') return task();
  const key = stdioUpstreamKey(row?.config || {});
  return withStdioLock(key, task);
}

/**
 * 连接上游并拉取工具列表（initialize + tools/list，处理分页）。
 * 总预算默认 10 秒；超时抛出 upstream_timeout，由调用方决定是否用缓存。
 * 同一 stdio 上游的整个会话生命周期（initialize + 分页 tools/list）串行执行。
 */
export async function fetchUpstreamTools(row, { budgetMs = MCP_INIT_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  try {
    return await withStdioSerialization(row, async () => {
      let session = null;
      try {
        session = await openSession(row, { timeoutMs: Math.min(budgetMs, MCP_INIT_TIMEOUT_MS) });
        const remaining = Math.max(1, deadline - Date.now());
        const result = await collectTools(session, remaining);
        // stdio 会话不保留空闲进程：调用结束立即回收（严于空闲 5 分钟上限）。
        return { ...result, sessionReclaim: 'immediate' };
      } finally {
        await closeSessionAsync(session);
      }
    });
  } catch (err) {
    throw toUpstreamError(err);
  }
}

/**
 * 连接上游并调用工具；客户端参数原样转发。
 * 同一 stdio 上游同时最多 1 个在途会话（含 initialize 与 tools/call）。
 */
export async function callUpstreamTool(row, toolName, args, { timeoutMs } = {}) {
  const callTimeout = Math.min(
    MCP_CALL_TIMEOUT_MAX_MS,
    Math.max(1000, Number(timeoutMs) || MCP_CALL_TIMEOUT_DEFAULT_MS)
  );
  try {
    return await withStdioSerialization(row, async () => {
      let session = null;
      try {
        session = await openSession(row, { timeoutMs: MCP_INIT_TIMEOUT_MS });
        const response = await session.request(
          'tools/call',
          { name: toolName, arguments: args && typeof args === 'object' ? args : {} },
          { timeoutMs: callTimeout, retry: true }
        );
        if (response?.error) {
          const message = sanitizeMessage(response.error.message || '上游工具调用失败');
          throw new UpstreamError('upstream_error', message);
        }
        return response?.result;
      } finally {
        // stdio 会话不保留空闲进程：成功/失败/超时都在 finally 立即回收。
        await closeSessionAsync(session);
      }
    });
  } catch (err) {
    throw toUpstreamError(err);
  }
}

/**
 * 健康检查：真实 initialize + tools/list；返回状态与工具缓存内容。
 *
 * - openSession（连接/握手/initialize）失败 → bad；
 * - initialize 成功但 tools/list 失败/超时 → warn（tools=null，保留脱敏 error/errorCode）；
 * - 工具名清洗冲突 → warn + error=tool_name_conflict，并保留 tools/toolCount；
 * - 工具数超过单上游上限被截断 → warn + error=tool_limit_exceeded。
 */
export async function checkUpstream(row, { budgetMs = MCP_INIT_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const deadline = started + budgetMs;
  const summarize = (fields) => ({ durationMs: Date.now() - started, ...fields });
  try {
    return await withStdioSerialization(row, async () => {
      let session = null;
      try {
        session = await openSession(row, {
          timeoutMs: Math.min(budgetMs, MCP_INIT_TIMEOUT_MS),
        });
      } catch (err) {
        return summarize({
          status: 'bad',
          tools: null,
          toolCount: 0,
          error: sanitizeMessage(err?.message || '上游检查失败'),
          errorCode: err?.code || 'upstream_unavailable',
          sessionReclaim: 'immediate',
        });
      }
      try {
        const remaining = Math.max(1, deadline - Date.now());
        const result = await collectTools(session, remaining);
        const conflicts = result.conflicts || [];
        const base = {
          tools: result.tools,
          toolCount: result.tools.length,
          conflicts,
          sessionReclaim: 'immediate',
        };
        if (conflicts.length) {
          return summarize({ ...base, status: 'warn', error: 'tool_name_conflict', errorCode: 'tool_name_conflict' });
        }
        if (result.truncated) {
          return summarize({ ...base, status: 'warn', error: 'tool_limit_exceeded', errorCode: 'tool_limit_exceeded' });
        }
        return summarize({ ...base, status: 'on', error: '', errorCode: '' });
      } catch (err) {
        // 握手已成功（initialize 通过），只有工具列表获取失败 → warn。
        return summarize({
          status: 'warn',
          tools: null,
          toolCount: 0,
          error: sanitizeMessage(err?.message || '上游工具列表获取失败'),
          errorCode: err?.code || 'upstream_unavailable',
          sessionReclaim: 'immediate',
        });
      } finally {
        await closeSessionAsync(session);
      }
    });
  } catch (err) {
    // 串行化/冷却等会话外失败，同样视为无法完成健康检查。
    return summarize({
      status: 'bad',
      tools: null,
      toolCount: 0,
      error: sanitizeMessage(err?.message || '上游检查失败'),
      errorCode: err?.code || 'upstream_unavailable',
      sessionReclaim: 'immediate',
    });
  }
}
