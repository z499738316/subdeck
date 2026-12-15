import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

/*
 * 真实 VictoriaMetrics 测试进程（不是 mock）；镜像版本取自 Dockerfile 固定行。
 * 解析顺序：VM_TEST_BINARY → /usr/local/bin/victoria-metrics → PATH → 本地 Docker
 * 官方镜像提取到临时目录。都不可用时返回 null，调用方必须 skip 并记环境阻塞。
 * 端口随机 loopback、storage 临时目录；结束时 SIGTERM 并删除目录。
 */
const dockerfile = fs.readFileSync(
  path.resolve(import.meta.dirname, '..', '..', 'Dockerfile'),
  'utf8',
);
const vmImageMatch =
  /^FROM (victoriametrics\/victoria-metrics:(v\d+\.\d+\.\d+))@sha256:[0-9a-f]{64} AS vm$/m.exec(
    dockerfile,
  );
if (!vmImageMatch) throw new Error('Dockerfile 缺少固定版本的 VictoriaMetrics 阶段');
export const VM_IMAGE = vmImageMatch[1];
export const VM_VERSION = vmImageMatch[2];

interface VmSeries {
  metric?: Record<string, string>;
  values?: Array<[number, string]>;
}

interface VmQueryPayload {
  status?: string;
  data?: { result: VmSeries[] };
}

interface VmSeriesPayload {
  status?: string;
  data?: unknown;
}

interface StartRealVmOptions {
  retention?: string;
  memory?: string;
  latencyOffset?: string;
}

interface RealVm {
  url: string;
  stop: () => Promise<void>;
  dataDir: string;
}

interface WaitForValueOptions {
  timeoutMs?: number;
  intervalMs?: number;
  label?: string;
}

interface VmRangeOptions {
  start?: number | string;
  end?: number | string;
  step?: number | string;
}

function isExecutable(file: string): boolean {
  try {
    return fs.statSync(file).isFile() && (fs.statSync(file).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function whichBinary(): string | null {
  const result = spawnSync('sh', ['-c', 'command -v victoria-metrics'], { encoding: 'utf8' });
  const file = String(result.stdout || '').trim();
  return result.status === 0 && file && isExecutable(file) ? file : null;
}

let extractedDir: string | null = null;
process.once('exit', () => {
  if (extractedDir) fs.rmSync(extractedDir, { recursive: true, force: true });
});

function extractFromDocker(): string | null {
  const inspect = spawnSync('docker', ['image', 'inspect', VM_IMAGE], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (inspect.status !== 0) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-bin-'));
  const target = path.join(dir, 'victoria-metrics');
  extractedDir = dir;
  const created = spawnSync('docker', ['create', VM_IMAGE], { encoding: 'utf8', timeout: 30_000 });
  if (created.status !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const container = String(created.stdout || '').trim();
  try {
    const copied = spawnSync('docker', ['cp', `${container}:/victoria-metrics-prod`, target], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (copied.status !== 0) return null;
    fs.chmodSync(target, 0o755);
    return target;
  } finally {
    spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8', timeout: 30_000 });
    if (!fs.existsSync(target)) fs.rmSync(dir, { recursive: true, force: true });
  }
}

let cachedBinary: string | null | undefined;

/** 返回可执行文件路径；找不到返回 null。结果按进程缓存。 */
export function resolveVmBinary(): string | null {
  if (cachedBinary !== undefined) return cachedBinary;
  const candidates = [process.env.VM_TEST_BINARY, '/usr/local/bin/victoria-metrics', whichBinary()];
  cachedBinary = candidates.find((file) => file && isExecutable(file)) || extractFromDocker();
  return cachedBinary;
}

function binaryVersionOk(binary: string): boolean {
  const result = spawnSync(binary, ['-version'], { encoding: 'utf8', timeout: 15_000 });
  const text = `${result.stdout || ''}${result.stderr || ''}`;
  return result.status === 0 && text.includes(VM_VERSION);
}

function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      // node:net server.address() 的联合收窄（TCP server 必为 AddressInfo）。
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitHealth(
  url: string,
  child: ChildProcess,
  getLog: () => string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`VictoriaMetrics 提前退出（${child.exitCode}）：${getLog()}`);
    }
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`VictoriaMetrics 未就绪：${getLog()}`);
}

/**
 * 启动临时 VM。二进制缺失或版本不符返回 null（调用方 skip，不得把未验证写成通过）。
 * 返回值 { url, stop, dataDir }。
 */
export async function startRealVm({
  retention = '1d',
  memory = '128MB',
  latencyOffset = '30s',
}: StartRealVmOptions = {}): Promise<RealVm | null> {
  const binary = resolveVmBinary();
  if (!binary) return null;
  if (!binaryVersionOk(binary)) return null;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-data-'));
  const port = await freePort();
  const logs: string[] = [];
  const child = spawn(
    binary,
    [
      `-storageDataPath=${dataDir}`,
      `-httpListenAddr=127.0.0.1:${port}`,
      `-retentionPeriod=${retention}`,
      `-memory.allowedBytes=${memory}`,
      `-search.latencyOffset=${latencyOffset}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const append = (chunk: Buffer | string): void => {
    logs.push(String(chunk));
    if (logs.join('').length > 4000) logs.splice(0, logs.length - 4);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  const getLog = () => logs.join('').slice(-1500);
  const url = `http://127.0.0.1:${port}`;
  async function stop(): Promise<void> {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      const exited = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (!exited) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  try {
    await waitHealth(url, child, getLog);
  } catch (error) {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
  return { url, stop, dataDir };
}

/** query_range 原始调用（测试用）；返回 data.result。 */
export async function vmQueryRange(
  url: string,
  promql: string,
  { start, end, step }: { start: number | string; end: number | string; step: number | string },
): Promise<VmSeries[]> {
  const query = new URLSearchParams({
    query: promql,
    start: String(start),
    end: String(end),
    step: String(step),
  });
  const response = await fetch(`${url}/api/v1/query_range?${query}`);
  // HTTP JSON 边界的类型收窄（undici Response.json() 返回 unknown）。
  const payload = (await response.json()) as VmQueryPayload;
  if (payload.status !== 'success') throw new Error(`VM 查询失败：${JSON.stringify(payload)}`);
  if (payload.data === undefined) throw new Error('VM 查询失败：响应缺少 data');
  return payload.data.result;
}

/** 等待条件成立（真实 VM 写入可见性有延迟），默认 30s。 */
export async function waitForValue<T>(
  fn: () => T | Promise<T>,
  { timeoutMs = 30_000, intervalMs = 200, label = 'VM' }: WaitForValueOptions = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`等待 ${label} 超时`);
}

/** 在 [start,end] 内查找某指标是否出现指定标签值（用于 AC-01/02 断言）。 */
export async function vmHasMetric(
  url: string,
  promql: string,
  { start, end, step = 60 }: VmRangeOptions = {},
): Promise<boolean> {
  if (start === undefined || end === undefined) throw new Error('vmHasMetric 需要 start/end');
  const result = await vmQueryRange(url, promql, { start, end, step });
  return result.some((series) => (series.values || []).length > 0);
}

/** /api/v1/series：返回标签集合（用于断言标签白名单与改名变体）。 */
export async function vmSeries(
  url: string,
  match: string,
  { start, end }: VmRangeOptions = {},
): Promise<unknown> {
  const query = new URLSearchParams({ 'match[]': match });
  if (start !== undefined) query.set('start', String(start));
  if (end !== undefined) query.set('end', String(end));
  const response = await fetch(`${url}/api/v1/series?${query}`);
  // HTTP JSON 边界的类型收窄（undici Response.json() 返回 unknown）。
  const payload = (await response.json()) as VmSeriesPayload;
  if (payload.status !== 'success') throw new Error(`VM series 失败：${JSON.stringify(payload)}`);
  return payload.data;
}
