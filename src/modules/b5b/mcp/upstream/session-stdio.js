import fs from 'node:fs';
import path from 'node:path';
import { sanitizeMessage, UpstreamError } from './upstream-http.js';
import { jsonRpcRequest, parseJsonMessage } from './messages.js';

export function stdioUpstreamKey(config = {}) {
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

/** 串行锁按实例持有：state.locks 只属于一个 createMcpUpstream 实例。 */
export function withStdioLock(state, key, task) {
  const previous = state.locks.get(key) || Promise.resolve();
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => hold);
  state.locks.set(key, tail);
  const run = (async () => {
    await previous.catch(() => null);
    try {
      return await task();
    } finally {
      release();
      if (state.locks.get(key) === tail) state.locks.delete(key);
    }
  })();
  return run;
}

function getStdioRestartState(state, key) {
  let entry = state.restarts.get(key);
  if (!entry) {
    entry = { failures: 0, cooldownUntil: 0 };
    state.restarts.set(key, entry);
  }
  return entry;
}

export function assertStdioRestartAllowed(deps, state, key) {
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

export function recordStdioFailure(deps, state, key) {
  const entry = getStdioRestartState(state, key);
  entry.failures += 1;
  if (entry.failures >= deps.MCP_STDIO_MAX_RESTARTS) {
    entry.cooldownUntil = deps.now() + deps.MCP_STDIO_RESTART_COOLDOWN_MS;
  }
}

export function recordStdioSuccess(state, key) {
  const entry = state.restarts.get(key);
  if (!entry) return;
  entry.failures = 0;
  entry.cooldownUntil = 0;
}

function resolveDataDir(deps) {
  const dataDir = String(deps.dataDir || '');
  if (!dataDir) throw new UpstreamError('upstream_unavailable', '缺少数据目录');
  return dataDir;
}

function stdioEnvironment(deps, config) {
  const env = {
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

function resolveStdioCwd(deps, config) {
  const dataDir = resolveDataDir(deps);
  const defaultDir = path.join(dataDir, 'mcp-work');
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
  constructor(deps, config, timeoutMs, { onCrash, state } = {}) {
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

  wireFailureListeners(reportCrash) {
    this.child.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程启动失败'));
      reportCrash();
    });
    this.child.on('exit', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程已退出'));
      reportCrash();
    });
    // EPIPE 未监听会变成 uncaught error 并拖垮服务。
    this.child.stdin.on('error', () => {
      this.fail(new UpstreamError('upstream_unavailable', 'stdio 进程写入失败'));
    });
  }

  wireOutputListeners() {
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
      if (this.stderr.length > this.deps.MCP_STDIO_OUTPUT_LIMIT) {
        this.stderr = this.stderr.slice(-this.deps.MCP_STDIO_OUTPUT_LIMIT);
      }
    });
    this.child.stdout.on('data', (chunk) => {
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
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      );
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
