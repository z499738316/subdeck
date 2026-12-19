/* 插件宿主子进程入口：Node 权限模型 + 最小环境，协议只走 Node IPC（含流式帧扩展）。 */
import { pathToFileURL } from 'node:url';
import { createHttpStreamRuntime } from './runner-http/runner-entry.js';
import {
  createOutboundStreamRuntime,
  httpStream,
  setHttpStreamCallWaitMs,
} from './runner-outbound/runner-entry.js';
import { buildHost } from './runner-host/runner-entry.js';
const MAX_IPC_BYTES = 1024 * 1024;
const SUBSCRIPTIONS_MAX_PAYLOAD_BYTES = 12 * 1024 * 1024;
const SUBSCRIPTIONS_LARGE_CONCURRENCY = 2;
const MAX_RESPONSE_BYTES = 1024 * 1024;
type Dict = Record<string, unknown>;
type PluginModule = {
  activate?: (host: unknown) => unknown;
  deactivate?: () => unknown;
  migrate?: (host: unknown, meta: { from: number; to: number }) => unknown;
  handleApi?: (request: unknown) => unknown;
  handleHttp?: (request: unknown, response: unknown) => unknown;
  configChanged?: (host: unknown) => unknown;
};
type RawUnderSend = (
  message: unknown,
  handle: unknown,
  options: unknown,
  callback: unknown,
) => unknown;
const processWithRawSend = process as typeof process & { _send?: RawUnderSend };
const rawUnderSend =
  typeof processWithRawSend._send === 'function' ? processWithRawSend._send.bind(process) : null;
const rawSend = rawUnderSend
  ? (message: Dict): unknown =>
      rawUnderSend(message, undefined, { swallowErrors: false }, undefined)
  : null;
function disableDangerousApis(): void {
  const hardened: ReadonlyArray<readonly [string, string]> = [
    ['kill', 'process.kill is disabled'],
    ['_kill', 'process.kill is disabled'],
    ['_debugProcess', 'process._debugProcess is disabled'],
    ['_debugEnd', 'process._debugEnd is disabled'],
  ];
  for (const [name, message] of hardened) {
    Object.defineProperty(process, name, {
      value: (): never => {
        throw new Error(message);
      },
      writable: false,
      configurable: false,
    });
  }
  if (rawSend) {
    for (const name of ['send', '_send']) {
      Object.defineProperty(process, name, {
        value: (): never => {
          throw new Error('process.send is disabled');
        },
        writable: false,
        configurable: false,
      });
    }
  }
  if ('channel' in process) {
    Object.defineProperty(process, 'channel', {
      value: process.channel,
      writable: false,
      configurable: false,
    });
  }
  for (const sym of Object.getOwnPropertySymbols(process)) {
    if (!String(sym).includes('kChannelHandle')) continue;
    Object.defineProperty(process, sym, { value: undefined, writable: false, configurable: false });
  }
}
disableDangerousApis();
function send(message: Dict): void {
  if (!rawSend) return;
  try {
    rawSend(message);
  } catch {
    /* 父进程通道已关闭 */
  }
}
function messageBytes(message: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(message), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !/^[A-Z_]+/.test(code)) return 'crash';
  return /DLOPEN|UNKNOWN_FILE_EXTENSION/.test(code) ? 'unsupported' : 'crash';
}
let nextCallId = 1;
let largeInflight = 0;
const pending = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
>();
const pendingChunks = new Map<string, { parts: string[]; total: number }>();
const FIELD_PATH_PATTERN = /^(?:input(?:\.[A-Za-z][A-Za-z0-9]*)?|id|expectedRevision|params)$/;
// eslint-disable-next-line no-control-regex -- 过滤控制字符
const FIELD_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
function sanitizeFieldErrors(raw: unknown): Array<{ path: string; message: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fields = raw.slice(0, 20).flatMap((item) => {
    const record = item as Dict;
    const path = typeof record?.path === 'string' ? record.path : '';
    const message = typeof record?.message === 'string' ? record.message.slice(0, 200) : '';
    const safe = FIELD_PATH_PATTERN.test(path) && message;
    return safe && !FIELD_CONTROL_PATTERN.test(message) && !message.includes('://')
      ? [{ path, message }]
      : [];
  });
  return fields.length ? fields : undefined;
}
function finishHostResponse(message: Dict): void {
  const id = String(message.id || '');
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (message.ok === true) {
    entry.resolve(message.value);
    return;
  }
  const err = message.error && typeof message.error === 'object' ? (message.error as Dict) : {};
  const fieldErrors = sanitizeFieldErrors(err.fieldErrors);
  const error = new Error(String(err.message || 'host call failed')) as Error & {
    code?: string;
    fieldErrors?: Array<{ path: string; message: string }>;
  };
  error.code = String(err.code || 'internal');
  if (fieldErrors) error.fieldErrors = fieldErrors;
  entry.reject(error);
}
function onHostMessage(message: unknown): void {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const data = message as Dict;
  if (data.type === 'host-response') {
    finishHostResponse(data);
    return;
  }
  if (data.type === 'host-response-chunk') {
    const id = String(data.id || '');
    const state = pendingChunks.get(id);
    if (!state) return;
    state.parts[Number(data.seq)] = typeof data.data === 'string' ? data.data : '';
    if (state.parts.filter((item) => item !== undefined).length >= state.total) {
      pendingChunks.delete(id);
      let value: unknown;
      try {
        value = JSON.parse(state.parts.join(''));
      } catch {
        finishHostResponse({ id, ok: false, error: { code: 'internal', message: '响应解析失败' } });
        return;
      }
      finishHostResponse({ id, ok: true, value });
    }
    return;
  }
  if (data.type === 'host-response-start') {
    pendingChunks.set(String(data.id || ''), {
      parts: [],
      total: Number(data.total) || 0,
    });
  }
}
function callHostError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}
function callHost(
  method: string,
  params: unknown,
  extra?: Dict,
  timeoutMs?: number,
): Promise<unknown> {
  if (!rawSend) return Promise.reject(new Error('IPC unavailable'));
  const id = `c${nextCallId}`;
  nextCallId += 1;
  const message = { type: 'host-call', id, method, params, ...(extra || {}) };
  const subscriptionWrite = method === 'subscriptions.create' || method === 'subscriptions.update';
  const maxBytes = subscriptionWrite ? SUBSCRIPTIONS_MAX_PAYLOAD_BYTES : MAX_IPC_BYTES;
  if (messageBytes(message) > maxBytes) {
    return Promise.reject(
      callHostError(
        'invalid_params',
        subscriptionWrite ? 'IPC 负载超过上限' : 'IPC 负载超过 1 MiB',
      ),
    );
  }
  const large = subscriptionWrite && messageBytes(message) > MAX_IPC_BYTES;
  if (large && largeInflight >= SUBSCRIPTIONS_LARGE_CONCURRENCY) {
    return Promise.reject(callHostError('rate_limited', '请求过于频繁'));
  }
  if (large) largeInflight += 1;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: (value: unknown) => void, value: unknown): void => {
      if (settled) return;
      settled = true;
      if (large) largeInflight = Math.max(0, largeInflight - 1);
      fn(value);
    };
    const timer = setTimeout(() => {
      pending.delete(id);
      const subscriptionCall = method.startsWith('subscriptions.');
      finish(
        reject,
        callHostError(
          subscriptionCall ? 'engine_unavailable' : 'internal',
          subscriptionCall ? '订阅引擎不可用' : '宿主 API 调用超时',
        ),
      );
    }, timeoutMs ?? 35_000);
    timer.unref?.();
    pending.set(id, {
      resolve: (value: unknown) => finish(resolve, value),
      reject: (error: Error) => finish(reject, error),
      timer,
    });
    send(message);
  });
}
let pluginModule: PluginModule | null = null;
let started = false;
const httpRuntime = createHttpStreamRuntime({
  send,
  getModule: () => (pluginModule ? { handleHttp: pluginModule.handleHttp } : null),
});
const outboundRuntime = createOutboundStreamRuntime({ send, callHost });
const hostOf = () => buildHost(callHost, (req) => httpStream(req));
async function invokeControl(action: string, request: unknown): Promise<Dict> {
  if (!pluginModule) return { ok: false, error: { code: 'not_ready', message: '插件未就绪' } };
  if (action === 'deactivate') {
    if (typeof pluginModule.deactivate === 'function') await pluginModule.deactivate();
    return { ok: true };
  }
  if (action === 'configChanged') {
    if (typeof pluginModule.configChanged === 'function') {
      await pluginModule.configChanged(hostOf());
    }
    return { ok: true };
  }
  if (action === 'api') {
    if (typeof pluginModule.handleApi !== 'function') {
      return { ok: false, error: { code: 'not_found', message: '插件未提供 API' } };
    }
    try {
      const response = await pluginModule.handleApi(request);
      return { ok: true, response };
    } catch {
      return { ok: false, error: { code: 'internal', message: '插件处理失败' } };
    }
  }
  return { ok: false, error: { code: 'unsupported', message: '未知控制操作' } };
}
function normalizeApiResponse(
  raw: unknown,
): { status: number; contentType: string; body: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Dict;
  const status = Number(record.status);
  if (!Number.isInteger(status) || status < 200 || status > 599) return null;
  const contentType = record.contentType;
  if (contentType !== 'application/json' && contentType !== 'text/plain') return null;
  let body: string;
  if (typeof record.body === 'string') body = record.body;
  else if (contentType === 'application/json' && record.body !== undefined) {
    try {
      body = JSON.stringify(record.body);
    } catch {
      return null;
    }
  } else return null;
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) return null;
  return { status, contentType, body };
}
function handleApiControl(id: string, request: unknown): void {
  void invokeControl('api', request).then((result) => {
    if (!result.ok) {
      send({ type: 'api-response', id, ok: false, error: result.error });
      return;
    }
    const response = normalizeApiResponse(result.response);
    if (!response) {
      send({
        type: 'api-response',
        id,
        ok: false,
        error: { code: 'invalid_params', message: '插件 API 响应格式无效' },
      });
      return;
    }
    send({ type: 'api-response', id, ok: true, response });
  });
}
function handleStart(message: Dict): void {
  const entry = typeof message.entry === 'string' ? message.entry : '';
  if (!entry.startsWith('/')) {
    send({ type: 'ready', ok: false, error: { code: 'internal', message: '入口无效' } });
    return;
  }
  setHttpStreamCallWaitMs(message.httpStreamCallWaitMs);
  const host = hostOf();
  void (async () => {
    try {
      const mod = (await import(pathToFileURL(entry).href)) as PluginModule;
      if (!mod || typeof mod.activate !== 'function') {
        send({ type: 'ready', ok: false, error: { code: 'crash', message: '缺少 activate 导出' } });
        return;
      }
      pluginModule = mod;
      if (typeof message.migrateFrom === 'number') {
        if (typeof mod.migrate !== 'function') {
          send({
            type: 'ready',
            ok: false,
            error: { code: 'data_migration_failed', message: '缺少 migrate 导出' },
          });
          return;
        }
        try {
          await mod.migrate(host, {
            from: Number(message.migrateFrom),
            to: Number(message.dataVersion || message.migrateFrom),
          });
        } catch {
          send({
            type: 'ready',
            ok: false,
            error: { code: 'data_migration_failed', message: '数据迁移失败' },
          });
          return;
        }
      }
      await mod.activate(host);
      send({ type: 'ready', ok: true, http: typeof mod.handleHttp === 'function' });
    } catch (err) {
      send({ type: 'ready', ok: false, error: { code: errorCode(err), message: '插件启动失败' } });
    }
  })();
}
function dispatchStreamFrame(data: Dict): boolean {
  const type = typeof data.type === 'string' ? data.type : '';
  if (type.startsWith('http-stream-')) {
    httpRuntime.onFrame(data);
    return true;
  }
  if (type.startsWith('outbound-stream-')) {
    outboundRuntime.onFrame(data);
    return true;
  }
  return false;
}
process.on('message', (message: unknown) => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const data = message as Dict;
  const type = typeof data.type === 'string' ? data.type : '';
  if (type === 'host-response' || type.startsWith('host-response-')) {
    onHostMessage(data);
    return;
  }
  if (dispatchStreamFrame(data)) return;
  if (type === 'start' && !started) {
    started = true;
    handleStart(data);
    return;
  }
  if (type === 'ping') {
    send({ type: 'pong', id: data.id });
    return;
  }
  if (type === 'api') {
    handleApiControl(String(data.id || ''), data.request);
    return;
  }
  if (type === 'control') {
    const id = String(data.id || '');
    void invokeControl(String(data.action || ''), data.request).then((result) => {
      send({ type: 'control-response', id, ...result });
    });
  }
});
