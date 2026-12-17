import fs from 'node:fs';
import path from 'node:path';
import { createStageBudget, raceBudget, sanitizeMessage, UpstreamError } from './upstream-http.js';
import type {
  DeadlineBudget,
  ResolvedUpstreamDeps,
  SessionRequestOptions,
} from './upstream-http.js';
import { jsonRpcRequest, parseJsonMessage } from './messages.js';
import type { RpcMessage } from './messages.js';
import type { McpConfig } from '../config.js';

/** stdio 输出块（Buffer.toString('utf8')）。 */
interface StdioChunk {
  toString(encoding: string): string;
}

/** 子进程输出流（只订阅 data 事件）。 */
export interface StdioDataStream {
  on(event: string, listener: (chunk: StdioChunk) => void): unknown;
}

/** 子进程标准输入（写 JSON-RPC 行 + error 监听）。 */
export interface StdioInputStream {
  write(chunk: string): unknown;
  on(event: string, listener: () => void): unknown;
}

/** 子进程 seam（spawnImpl 返回值；只声明 stdio 会话用到的成员）。 */
export interface StdioChild {
  pid?: number;
  exitCode: number | null;
  stdin: StdioInputStream;
  stdout: StdioDataStream;
  stderr: StdioDataStream;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(signal?: string): unknown;
}

/** stdio 连续失败计数与冷却时间。 */
export interface StdioRestartEntry {
  failures: number;
  cooldownUntil: number;
}

/** 每实例 stdio 状态（并发槽、串行锁、重启计数）。 */
export interface StdioState {
  active: number;
  locks: Map<string, Promise<void>>;
  restarts: Map<string, StdioRestartEntry>;
}

/** 在途 stdio 请求等待者（按 JSON-RPC id 派发）。 */
export interface StdioPendingWaiter {
  resolve: (message: RpcMessage) => void;
  reject: (error: unknown) => void;
}

export function stdioUpstreamKey(config: McpConfig | { [key: string]: unknown } = {}) {
  const env = (Array.isArray(config.env) ? config.env : [])
    .map((item): [string, string] => [String(item?.key || ''), String(item?.value ?? '')])
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return JSON.stringify({
    command: String(config.command || ''),
    args: Array.isArray(config.args) ? config.args.map(String) : [],
    cwd: String(config.cwd || ''),
    env,
  });
}

function lockTimeoutError() {
  return new UpstreamError('upstream_timeout', '上游调用超时');
}

/** 等待前序串行任务结束；受同一 deadline/budget 约束，超时不进入任务。 */
function waitForLockTurn(
  previous: Promise<void>,
  budget: DeadlineBudget | undefined,
  now: () => number,
): Promise<void> {
  const prev = previous.catch((): null => null).then(() => undefined);
  if (!budget) return prev;
  if (budget.signal.aborted || budget.deadline - now() <= 0) {
    return Promise.reject(lockTimeoutError());
  }
  return raceBudget(budget.signal, prev, lockTimeoutError);
}

/** 串行锁按实例持有：state.locks 只属于一个 createMcpUpstream 实例。 */
export function withStdioLock<T>(
  state: StdioState,
  key: string,
  task: () => Promise<T>,
  budget?: DeadlineBudget,
  now: () => number = Date.now,
): Promise<T> {
  const previousTail = state.locks.get(key);
  const previous = previousTail || Promise.resolve();
  // Promise 执行器同步赋值；初始 no-op 仅为类型层收窄，调用前必被替换。
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => hold);
  state.locks.set(key, tail);
  const run = (async () => {
    let acquired = false;
    try {
      await waitForLockTurn(previous, budget, now);
      acquired = true;
      if (budget && (budget.signal.aborted || budget.deadline - now() <= 0)) {
        throw lockTimeoutError();
      }
      return await task();
    } finally {
      release();
      if (state.locks.get(key) === tail) {
        // 等待超时退出时恢复前序持有者的 tail，避免后续任务越过仍在运行的前序任务。
        if (!acquired && previousTail) state.locks.set(key, previousTail);
        else state.locks.delete(key);
      }
    }
  })();
  return run;
}

function getStdioRestartState(state: StdioState, key: string) {
  let entry = state.restarts.get(key);
  if (!entry) {
    entry = { failures: 0, cooldownUntil: 0 };
    state.restarts.set(key, entry);
  }
  return entry;
}

export function assertStdioRestartAllowed(
  deps: ResolvedUpstreamDeps,
  state: StdioState,
  key: string,
) {
  const entry = state.restarts.get(key);
  if (!entry) return;
  const current = deps.now();
  if (entry.cooldownUntil && entry.cooldownUntil > current) {
    throw new UpstreamError(
      'upstream_unavailable',
      '该 stdio 上游连续启动失败，已暂停，请稍后重试',
    );
  }
  if (entry.cooldownUntil) {
    entry.failures = 0;
    entry.cooldownUntil = 0;
  }
}

export function recordStdioFailure(deps: ResolvedUpstreamDeps, state: StdioState, key: string) {
  const entry = getStdioRestartState(state, key);
  entry.failures += 1;
  if (entry.failures >= deps.MCP_STDIO_MAX_RESTARTS) {
    entry.cooldownUntil = deps.now() + deps.MCP_STDIO_RESTART_COOLDOWN_MS;
  }
}

export function recordStdioSuccess(state: StdioState, key: string) {
  const entry = state.restarts.get(key);
  if (!entry) return;
  entry.failures = 0;
  entry.cooldownUntil = 0;
}

function resolveDataDir(deps: ResolvedUpstreamDeps) {
  const dataDir = String(deps.dataDir || '');
  if (!dataDir) throw new UpstreamError('upstream_unavailable', '缺少数据目录');
  return dataDir;
}

function stdioEnvironment(deps: ResolvedUpstreamDeps, config: McpConfig) {
  const env: { [key: string]: string } = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: path.join(resolveDataDir(deps), 'mcp-home'),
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

function resolveStdioCwd(deps: ResolvedUpstreamDeps, config: McpConfig) {
  const dataDir = resolveDataDir(deps);
  const defaultDir = path.join(dataDir, 'mcp-work');
  const requested = String(config.cwd || '').trim();
  try {
    fs.mkdirSync(defaultDir, { recursive: true });
  } catch {
    /* ignore */
  }
  if (!requested) return defaultDir;
  let real: string;
  try {
    real = fs.realpathSync(requested);
  } catch {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 不存在');
  }
  const dataReal = fs.realpathSync(dataDir);
  if (real !== dataReal && !real.startsWith(`${dataReal}${path.sep}`)) {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 超出数据目录');
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new UpstreamError('upstream_unavailable', 'stdio cwd 不是目录');
  }
  return real;
}

/** 按调用创建；调用结束立即 kill，不保留空闲子进程。 */
export class StdioSession {
  declare deps: ResolvedUpstreamDeps;
  declare config: McpConfig;
  declare timeoutMs: number;
  declare child: StdioChild | null;
  declare nextId: number;
  declare pending: Map<unknown, StdioPendingWaiter>;
  declare buffer: string;
  declare stderr: string;
  declare initialized: boolean;
  declare failed: UpstreamError | null;
  declare closing: boolean;
  declare crashReported: boolean;
  declare slotHeld: boolean;
  declare onCrash: (() => void) | null;
  declare state: StdioState;

  constructor(
    deps: ResolvedUpstreamDeps,
    config: McpConfig,
    timeoutMs: number,
    { onCrash, state }: { onCrash?: () => void; state?: StdioState } = {},
  ) {
    this.deps = deps;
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
    this.state = state || { active: 0, locks: new Map(), restarts: new Map() };
  }

  releaseSlot() {
    if (!this.slotHeld) return;
    this.slotHeld = false;
    this.state.active = Math.max(0, this.state.active - 1);
  }

  async start() {
    const spawnImpl = this.deps.spawnImpl;
    if (typeof spawnImpl !== 'function') {
      throw new UpstreamError('upstream_unavailable', '缺少 stdio spawn 实现');
    }
    if (this.state.active >= this.deps.MCP_STDIO_MAX_CONCURRENCY) {
      throw new UpstreamError('upstream_unavailable', 'stdio 并发已达上限');
    }
    const cwd = resolveStdioCwd(this.deps, this.config);
    this.state.active += 1;
    this.slotHeld = true;
    try {
      this.child = spawnImpl(this.config.command, this.config.args || [], {
        cwd,
        env: stdioEnvironment(this.deps, this.config),
        shell: false,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      this.releaseSlot();
      throw new UpstreamError('upstream_unavailable', 'stdio 进程启动失败');
    }
    const reportCrash = () => {
      if (this.closing || !this.initialized || this.crashReported) return;
      this.crashReported = true;
      try {
        this.onCrash?.();
      } catch {
        /* ignore */
      }
    };
    this.wireFailureListeners(reportCrash);
    this.wireOutputListeners();
  }

  wireFailureListeners(reportCrash: () => void) {
    const child = this.child;
    // start() 在 spawn 成功后立即接线；child 为空属编程错误。
    if (!child) throw new UpstreamError('upstream_unavailable', 'stdio 进程未启动');
    child.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程启动失败'));
      reportCrash();
    });
    child.on('exit', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程已退出'));
      reportCrash();
    });
    // EPIPE 未监听会变成 uncaught error 并拖垮服务。
    child.stdin.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程写入失败'));
    });
  }

  wireOutputListeners() {
    const child = this.child;
    // start() 在 spawn 成功后立即接线；child 为空属编程错误。
    if (!child) throw new UpstreamError('upstream_unavailable', 'stdio 进程未启动');
    child.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
      if (this.stderr.length > this.deps.MCP_STDIO_OUTPUT_LIMIT) {
        this.stderr = this.stderr.slice(-this.deps.MCP_STDIO_OUTPUT_LIMIT);
      }
    });
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      if (this.buffer.length > this.deps.MCP_STDIO_OUTPUT_LIMIT) {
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

  fail(err: UpstreamError) {
    if (!this.failed) this.failed = err;
    for (const waiter of this.pending.values()) waiter.reject(err);
    this.pending.clear();
  }

  async request(
    method: string,
    params: unknown,
    { timeoutMs = this.timeoutMs, budget }: SessionRequestOptions = {},
  ): Promise<RpcMessage> {
    const stage = createStageBudget(this.deps, timeoutMs, budget);
    try {
      if (stage.signal.aborted) throw new UpstreamError('upstream_timeout', 'stdio 调用超时');
      if (!this.child) await this.start();
      if (this.failed) throw this.failed;
      if (stage.signal.aborted) throw new UpstreamError('upstream_timeout', 'stdio 调用超时');
      const id = this.nextId++;
      const message = jsonRpcRequest(id, method, params);
      const response = new Promise<RpcMessage>((resolve, reject) => {
        const onAbort = () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new UpstreamError('upstream_timeout', 'stdio 调用超时'));
        };
        stage.signal.addEventListener('abort', onAbort, { once: true });
        const cleanup = () => stage.signal.removeEventListener('abort', onAbort);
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
        const child = this.child;
        // request 开头已确保 start()（child 为空属编程错误，base 在此抛 TypeError）。
        if (!child) throw new UpstreamError('upstream_unavailable', 'stdio 进程未启动');
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch {
        this.pending.delete(id);
        throw new UpstreamError('upstream_unavailable', 'stdio 进程写入失败');
      }
      return await response;
    } finally {
      stage.done();
    }
  }

  async initialize(timeoutMs = this.deps.MCP_INIT_TIMEOUT_MS, budget?: DeadlineBudget) {
    const response = await this.request(
      'initialize',
      {
        protocolVersion: this.deps.MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'subdeck-gateway', version: this.deps.MCP_SERVER_VERSION },
      },
      { timeoutMs, budget },
    );
    if (budget?.signal.aborted) throw new UpstreamError('upstream_timeout', 'stdio 调用超时');
    if (response?.error) {
      throw new UpstreamError(
        'upstream_protocol_error',
        sanitizeMessage(response.error.message || '上游 initialize 失败'),
      );
    }
    this.initialized = true;
    const child = this.child;
    if (child) {
      try {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
        );
      } catch {
        /* ignore */
      }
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
          const pid = child.pid;
          // pid 缺失时 base 的 process.kill(NaN) 必抛 TypeError 并回退 child.kill；这里直接回退。
          if (pid === undefined) {
            child.kill('SIGTERM');
          } else {
            try {
              process.kill(-pid, 'SIGTERM');
            } catch {
              child.kill('SIGTERM');
            }
          }
          const timer = setTimeout(() => {
            try {
              if (child.exitCode === null) {
                if (pid === undefined) child.kill('SIGKILL');
                else process.kill(-pid, 'SIGKILL');
              }
            } catch {
              try {
                child.kill('SIGKILL');
              } catch {
                /* ignore */
              }
            }
          }, 2000);
          if (typeof timer.unref === 'function') timer.unref();
          child.once('exit', () => clearTimeout(timer));
        }
      } catch {
        /* ignore */
      }
    }
    this.releaseSlot();
  }

  async shutdown() {
    const child = this.child;
    this.kill();
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const onExit = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        (child as { off?: (event: string, listener: () => void) => unknown }).off?.('exit', onExit);
        resolve();
      }, 1500);
      if (typeof timer.unref === 'function') timer.unref();
      child.once('exit', onExit);
    });
  }
}
