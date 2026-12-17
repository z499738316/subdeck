/*
 * 插件隔离执行器（父进程侧）：
 * - 独立 Node 子进程 + `--permission` 最小授权（无 net/write/child/worker/addons/ffi/inspector）；
 * - 每次执行独立空 cwd + 0600 物化 index.mjs；--allow-fs-read 仅精确 runner 与插件文件；
 * - 2s 墙钟超时（含启动/IPC）、64 MiB 堆 + 父进程 RSS 256 MiB 监控、输出 4 MiB 有界读取；
 * - 固定最小环境（不含宿主 env/NODE_OPTIONS）；stdout/stderr 有界丢弃；
 * - 协议经 fd 3：`SDP1 <nonce> ok <bytes>\n` 或 `SDP1 <nonce> fail <category>\n`（nonce 防插件伪造）。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_HEAP_LIMIT_MB,
  PLUGIN_RSS_LIMIT_BYTES,
  PLUGIN_RUNTIME_INPUT_MAX_BYTES,
  PLUGIN_TIMEOUT_MS,
} from './types.js';
import type { PluginErrorCategory, PluginInput } from './types.js';
import type { PluginRuntimeState } from './state.js';
import { PluginProtocolReader } from './runner-protocol.js';

const RUNNER_FILE = fileURLToPath(new URL('./runner-entry.js', import.meta.url));
const TEMP_PREFIX = 'subdeck-plugin-';
const CHILD_ENV = Object.freeze({ TZ: 'UTC' });

interface ChildStream {
  on(event: string, listener: (value: unknown) => void): unknown;
  end(data?: Buffer | string): unknown;
}

interface ChildProcessLike {
  pid?: number;
  stdin: ChildStream | null;
  stdout: ChildStream | null;
  stderr: ChildStream | null;
  stdio: Array<ChildStream | null>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(signal?: string): unknown;
}

interface SpawnOptions {
  cwd: string;
  env: Record<string, string>;
  stdio: ['pipe', 'pipe', 'pipe', 'pipe'];
  shell: false;
  detached: boolean;
  windowsHide: boolean;
}

type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcessLike;

export interface PluginRunnerOptions {
  state: PluginRuntimeState;
  spawnImpl?: unknown;
  tmpRoot?: string;
}

export interface RunPluginRequest {
  pluginId: string;
  source: string;
  input: PluginInput;
  maxInputBytes?: number;
}

export type RunPluginOutcome =
  | { ok: true; output: string; durationMs: number }
  | {
      ok: false;
      errorCategory: PluginErrorCategory;
      /** 应用关闭时内部取消（fail-open 且不计公开失败/熔断）。 */
      cancelled?: boolean;
      durationMs: number;
    };

export interface PluginRunner {
  run(request: RunPluginRequest): Promise<RunPluginOutcome>;
  dispose(): Promise<void>;
  runnerFile(): string;
}

interface RunnerRegistry {
  spawnFn: SpawnFn;
  tmpRoot: string | undefined;
  disposed: boolean;
  activeKills: Set<() => void>;
  pending: Set<Promise<unknown>>;
}

function permissionModelSupported(): boolean {
  const flags = process.allowedNodeEnvironmentFlags;
  return Boolean(flags?.has('--permission') && flags?.has('--allow-fs-read'));
}

function runnerFileUsable(): boolean {
  try {
    const stat = fs.lstatSync(RUNNER_FILE);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function killProcessGroup(child: ChildProcessLike): void {
  const pid = child.pid;
  if (process.platform !== 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* 进程组已退出或不可达 */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
}

function readChildRssBytes(pid: number | undefined): number {
  if (typeof pid !== 'number' || pid <= 0) return 0;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
    return match ? Number(match[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

interface TempBundle {
  root: string;
  workDir: string;
  pluginPath: string;
}

function createTempBundle(tmpRoot: string | undefined, source: string): TempBundle {
  const root = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), TEMP_PREFIX));
  fs.chmodSync(root, 0o700);
  const workDir = path.join(root, 'work');
  const pluginDir = path.join(root, 'plugin');
  fs.mkdirSync(workDir, { mode: 0o700 });
  fs.mkdirSync(pluginDir, { mode: 0o700 });
  const pluginPath = path.join(pluginDir, 'index.mjs');
  fs.writeFileSync(pluginPath, source, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  fs.chmodSync(pluginPath, 0o600);
  return { root, workDir, pluginPath };
}

function removeTempBundle(root: string): void {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* 清理失败不掩盖执行结果 */
  }
}

function buildSpawnArgs(pluginPath: string): string[] {
  return [
    '--permission',
    `--max-old-space-size=${PLUGIN_HEAP_LIMIT_MB}`,
    `--allow-fs-read=${RUNNER_FILE}`,
    `--allow-fs-read=${pluginPath}`,
    RUNNER_FILE,
  ];
}

function requestPayload(nonce: string, pluginPath: string, input: PluginInput): Buffer {
  const content = Buffer.from(input.content, 'utf8');
  const header = JSON.stringify({
    nonce,
    pluginPath,
    contentType: input.contentType,
    ruleType: input.ruleType,
    format: input.format,
    contentBytes: content.length,
  });
  return Buffer.concat([Buffer.from(`${header}\n`, 'utf8'), content]);
}

class ChildExecution {
  private readonly started = Date.now();
  private readonly nonce = crypto.randomBytes(16).toString('hex');
  private readonly reader: PluginProtocolReader;
  private bundle: TempBundle | null = null;
  private child: ChildProcessLike | null = null;
  private outcome: RunPluginOutcome | null = null;
  private finalized = false;
  private childExited = false;
  private timeout: NodeJS.Timeout | null = null;
  private rssTimer: NodeJS.Timeout | null = null;
  private graceTimer: NodeJS.Timeout | null = null;
  private unregisterKill: (() => void) | null = null;
  private cancelled = false;
  readonly promise: Promise<RunPluginOutcome>;

  constructor(
    private readonly request: RunPluginRequest,
    private readonly registry: RunnerRegistry,
  ) {
    this.reader = new PluginProtocolReader(this.nonce);
    this.promise = new Promise((resolve) => {
      this.resolve = resolve;
      this.start();
    });
  }

  private resolve!: (outcome: RunPluginOutcome) => void;

  private start(): void {
    try {
      this.bundle = createTempBundle(this.registry.tmpRoot, this.request.source);
      this.child = this.registry.spawnFn(process.execPath, buildSpawnArgs(this.bundle.pluginPath), {
        cwd: this.bundle.workDir,
        env: { ...CHILD_ENV },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
      this.wire(this.child);
    } catch {
      this.finish('runner_error');
      if (!this.child) this.finalize();
    }
  }

  private wire(proc: ChildProcessLike): void {
    this.unregisterKill = () => this.registry.activeKills.delete(kill);
    const kill = () => this.cancel();
    this.registry.activeKills.add(kill);
    proc.stdin?.on('error', () => {});
    proc.stdout?.on('data', () => {});
    proc.stderr?.on('data', () => {});
    proc.stdio[3]?.on('data', (chunk: unknown) => this.onProtocolData(chunk));
    proc.on('error', () => this.finish('runner_error'));
    proc.on('close', () => this.onClose());
    this.timeout = setTimeout(() => this.finish('timeout'), PLUGIN_TIMEOUT_MS);
    this.rssTimer = setInterval(() => {
      if (readChildRssBytes(proc.pid) > PLUGIN_RSS_LIMIT_BYTES) this.finish('crash');
    }, 20);
    this.rssTimer.unref?.();
    try {
      proc.stdin?.end(requestPayload(this.nonce, this.bundle!.pluginPath, this.request.input));
    } catch {
      this.finish('runner_error');
    }
  }

  private onProtocolData(chunk: unknown): void {
    if (!Buffer.isBuffer(chunk)) return;
    const parsed = this.reader.push(chunk);
    if (!parsed.outcome) return;
    if (typeof parsed.outcome === 'string') this.finish(parsed.outcome);
    else this.finish(null, parsed.outcome.output);
  }

  private onClose(): void {
    this.childExited = true;
    if (this.outcome) this.finalize();
    else this.finish('crash');
  }

  private cancel(): void {
    if (this.outcome) return;
    this.cancelled = true;
    this.finish('runner_error');
  }

  private finish(category: PluginErrorCategory | null, output?: string): void {
    if (this.outcome) return;
    this.outcome = category
      ? {
          ok: false,
          errorCategory: category,
          ...(this.cancelled ? { cancelled: true } : {}),
          durationMs: Date.now() - this.started,
        }
      : { ok: true, output: output ?? '', durationMs: Date.now() - this.started };
    if (this.child) killProcessGroup(this.child);
    if (this.childExited || !this.child) this.finalize();
    else this.graceTimer = setTimeout(() => this.finalize(), 250);
  }

  private cleanup(): void {
    if (this.timeout) clearTimeout(this.timeout);
    if (this.rssTimer) clearInterval(this.rssTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.timeout = null;
    this.rssTimer = null;
    this.graceTimer = null;
    this.unregisterKill?.();
    if (this.bundle) removeTempBundle(this.bundle.root);
  }

  private finalize(): void {
    if (this.finalized) return;
    this.finalized = true;
    this.cleanup();
    this.resolve(
      this.outcome ?? {
        ok: false,
        errorCategory: 'crash',
        durationMs: Date.now() - this.started,
      },
    );
  }
}

function precheckRun(
  registry: RunnerRegistry,
  state: PluginRuntimeState,
  request: RunPluginRequest,
  inputBytes: number,
): RunPluginOutcome | null {
  const maxInput = request.maxInputBytes ?? PLUGIN_RUNTIME_INPUT_MAX_BYTES;
  if (inputBytes > maxInput) {
    return { ok: false, errorCategory: 'input_too_large', durationMs: 0 };
  }
  if (registry.disposed) {
    return { ok: false, errorCategory: 'runner_error', cancelled: true, durationMs: 0 };
  }
  if (!permissionModelSupported() || !runnerFileUsable()) {
    return { ok: false, errorCategory: 'runner_error', durationMs: 0 };
  }
  if (!state.tryAcquire(request.pluginId)) {
    return { ok: false, errorCategory: 'busy', durationMs: 0 };
  }
  return null;
}

export function createPluginRunner({
  state,
  spawnImpl,
  tmpRoot,
}: PluginRunnerOptions): PluginRunner {
  const registry: RunnerRegistry = {
    spawnFn: (typeof spawnImpl === 'function' ? spawnImpl : spawn) as SpawnFn,
    tmpRoot,
    disposed: false,
    activeKills: new Set(),
    pending: new Set(),
  };

  function run(request: RunPluginRequest): Promise<RunPluginOutcome> {
    const inputBytes = Buffer.byteLength(request.input.content, 'utf8');
    const early = precheckRun(registry, state, request, inputBytes);
    if (early) return Promise.resolve(early);
    const execution = new ChildExecution(request, registry);
    const promise = execution.promise
      .catch((): RunPluginOutcome => ({
        ok: false,
        errorCategory: 'runner_error',
        durationMs: 0,
      }))
      .finally(() => state.release(request.pluginId));
    registry.pending.add(promise);
    void promise.finally(() => registry.pending.delete(promise));
    return promise;
  }

  async function dispose(): Promise<void> {
    registry.disposed = true;
    for (const kill of [...registry.activeKills]) kill();
    await Promise.race([
      Promise.allSettled([...registry.pending]),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        timer.unref?.();
      }),
    ]);
  }

  return { run, dispose, runnerFile: () => RUNNER_FILE };
}
