// 真库副本子进程专用 preload（NODE_OPTIONS=--import 注入，仅测试使用）。
//
// 目的：真库副本实例会加载含真实来源链接/订阅/书源/通知渠道的临时 DB；
// 即使测试总时长超过调度器首轮延迟，也不得发生真实外呼、真实通知或外部连接：
//   1) fetch / node:http(s) 客户端 / net.Socket#connect 一律阻断并计数；
//   2) 延迟 ≥ 10s 的 setTimeout/setInterval 注册替换为不执行的假 timer，
//      覆盖资源同步（15s/60s）、family（30s）、订阅（60s）、书源（60s）、
//      MCP 后台刷新（30s/5min）、节假日刷新（60s）与 6h/24h 保留任务；
//      10s 以下的短定时器保持原样，避免破坏服务启动与请求超时。
// 本文件不输出任何值、不读取 secret.key；网络计数只追加 1 字节/次，
// 写入 SUBDECK_REALTEST_NET_LOG 指定文件，未设置时只阻断不落盘。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// 批次 10j：契约锁定 preload 必须引用 dist（allowJs:false 下 dist 无声明文件），
// 改为运行时 require；require(ESM) 与静态 import 共享同一 ESM 实例。
// 注入 seam 的结构视图：本 preload 只传入 fetch 同形实现，setter 运行期仅做函数判断。
type StubFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type OutboundDist = { setOutboundFetchImpl: (impl: StubFetch | null) => void };
const outboundDist: OutboundDist = require('../../dist/src/infra/outbound-http.js');
if (typeof outboundDist.setOutboundFetchImpl !== 'function') {
  throw new Error('dist/src/infra/outbound-http.js 缺少 setOutboundFetchImpl');
}
const { setOutboundFetchImpl } = outboundDist;
// 避免依赖 ESLint 未为 test/**/*.mjs 声明的 process 全局；运行期仍然存在。
const NET_LOG = String(globalThis.process?.env?.SUBDECK_REALTEST_NET_LOG || '');
const STUB_LOG = String(globalThis.process?.env?.SUBDECK_REALTEST_STUB_LOG || '');
const MIN_BLOCKED_DELAY_MS = 10_000;
const nativeFetch = globalThis.fetch.bind(globalThis);

// 只放行测试显式指定的「精确回环 origin」本机桩引擎（http://127.0.0.1:PORT、
// http://localhost:PORT 或 http://[::1]:PORT，端口必填）；公网/非 http/无端口配置
// 直接忽略放行（fail-closed，全部 fetch 仍阻断并计数），避免误配变成外网放行。
const LOOPBACK_ALLOW_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** dns / dns/promises 模块中被本 preload 替换的最小形状。 */
interface DnsPatchTarget {
  lookup: (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

interface ConnectTarget {
  path?: unknown;
  host?: unknown;
  hostname?: unknown;
}

function normalizeAllowOrigin(): string {
  const raw = String(globalThis.process?.env?.SUBDECK_REALTEST_ALLOW_ORIGIN || '').trim();
  if (!raw) return '';
  let parsed: URL;
  try {
    parsed = new globalThis.URL(raw);
  } catch {
    return '';
  }
  const valid =
    parsed.protocol === 'http:' &&
    LOOPBACK_ALLOW_HOSTS.has(parsed.hostname) &&
    Boolean(parsed.port) &&
    !parsed.username &&
    !parsed.password;
  return valid ? parsed.origin : '';
}

const ALLOW_ORIGIN = normalizeAllowOrigin();

function requestOrigin(input: string | URL | Request): string {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    return new globalThis.URL(raw).origin;
  } catch {
    return '';
  }
}

function appendByte(file: string): void {
  if (!file) return;
  try {
    fs.appendFileSync(file, 'x');
  } catch {
    /* 计数失败不改变放行/阻断行为 */
  }
}

function recordBlockedNetworkAttempt(): void {
  appendByte(NET_LOG);
}

function blockedNetworkError(what: string): Error {
  recordBlockedNetworkAttempt();
  return new Error(`${what} 已被真库测试隔离 preload 阻断`);
}

function installFetchBlock(): void {
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    if (ALLOW_ORIGIN && requestOrigin(input) === ALLOW_ORIGIN) {
      appendByte(STUB_LOG);
      return nativeFetch(input, init);
    }
    throw blockedNetworkError('fetch');
  };
  // 生产默认出站是 undici 统一传输（不读全局 fetch）：同样替换为阻断实现，
  // 确保真库副本实例零真实外呼；放行精确回环 origin 时走原生 fetch。
  setOutboundFetchImpl((input: string | URL | Request, init?: RequestInit) =>
    globalThis.fetch(input, init),
  );
}

function patchDnsLookup(
  dns: DnsPatchTarget,
  dnsPromises: DnsPatchTarget,
  guard: (hostname: unknown) => void,
): void {
  const originalLookup = dns.lookup;
  // 用 rest 转发原始参数列表（等价于原 arguments.apply，保持任意实参个数不变）。
  dns.lookup = function guardedLookup(...args: unknown[]): unknown {
    const hostname = args[0];
    const options = args[1];
    const callback = args[2];
    const cb = typeof options === 'function' ? options : callback;
    try {
      guard(hostname);
    } catch (err) {
      if (typeof cb === 'function') {
        process.nextTick(cb, err);
        return {};
      }
      throw err;
    }
    return originalLookup.apply(dns, args);
  };
  const originalPromiseLookup = dnsPromises.lookup;
  dnsPromises.lookup = function guardedPromiseLookup(hostname: unknown, options: unknown) {
    try {
      guard(hostname);
    } catch (err) {
      return Promise.reject(err);
    }
    return originalPromiseLookup.call(dnsPromises, hostname, options);
  };
}

function patchDnsResolvers(dns: DnsPatchTarget, dnsPromises: DnsPatchTarget): void {
  const names = [
    'resolve',
    'resolve4',
    'resolve6',
    'resolveAny',
    'resolveCaa',
    'resolveCname',
    'resolveMx',
    'resolveNaptr',
    'resolveNs',
    'resolvePtr',
    'resolveSoa',
    'resolveSrv',
    'resolveTxt',
    'reverse',
  ];
  for (const name of names) {
    if (typeof dns[name] !== 'function') continue;
    dns[name] = function guardedResolve(_hostname: unknown, ...rest: unknown[]) {
      const callback = rest.find(
        (item): item is (...callbackArgs: unknown[]) => void => typeof item === 'function',
      );
      const error = blockedNetworkError('DNS 解析');
      if (callback) {
        process.nextTick(callback, error);
        return {};
      }
      throw error;
    };
    if (typeof dnsPromises[name] !== 'function') continue;
    dnsPromises[name] = function guardedPromiseResolve() {
      return Promise.reject(blockedNetworkError('DNS 解析'));
    };
  }
}

function installDnsBlock(): void {
  const dns = require('node:dns');
  const dnsPromises = require('node:dns/promises');
  const guard = (hostname: unknown): void => {
    if (isLoopbackHost(hostname)) return;
    throw blockedNetworkError('DNS 解析');
  };
  patchDnsLookup(dns, dnsPromises, guard);
  patchDnsResolvers(dns, dnsPromises);
}

function installHttpClientBlock(): void {
  for (const specifier of ['node:http', 'node:https']) {
    const client = require(specifier);
    const blocked = (): never => {
      throw blockedNetworkError(`${specifier} 客户端请求`);
    };
    client.request = blocked;
    client.get = blocked;
  }
}

function isLoopbackHost(host: unknown): boolean {
  if (!host) return true;
  const normalized = String(host)
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    normalized.startsWith('127.')
  );
}

function connectTargetIsLoopback(args: unknown[]): boolean {
  // net.Socket#connect 的 options 是动态形状；按实际读取的键收窄。
  const first = args[0] as ConnectTarget | string | undefined;
  // Unix domain socket（字符串路径或 { path }）属于本机 IPC，不算外呼。
  if (typeof first === 'string') return true;
  if (first && typeof first === 'object') {
    if (first.path) return true;
    return isLoopbackHost(first.host ?? first.hostname);
  }
  return isLoopbackHost(args[1]);
}

function installSocketConnectBlock(): void {
  const net = require('node:net');
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args: unknown[]) {
    if (!connectTargetIsLoopback(args)) throw blockedNetworkError('net 外部连接');
    return originalConnect.apply(this, args);
  };
}

function makeFakeTimer(): NodeJS.Timeout {
  // 假 timer 只实现被调度代码会触碰的最小接口；节点类型收敛到 NodeJS.Timeout。
  return {
    ref() {
      return this;
    },
    unref() {
      return this;
    },
    hasRef() {
      return false;
    },
    refresh() {
      return this;
    },
    close() {
      return this;
    },
    [Symbol.dispose]() {},
  } as NodeJS.Timeout;
}

function shouldBlockDelay(delay: unknown): boolean {
  const ms = Number(delay);
  return Number.isFinite(ms) && ms >= MIN_BLOCKED_DELAY_MS;
}

function installTimerBlock(): void {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  // 替换函数与内置 setTimeout/setInterval 的差别只在 __promisify__ 等类型成员，
  // 运行期仍是普通函数；赋值处用类型断言保留内置签名。
  globalThis.setTimeout = function blockedSetTimeout(
    callback: (...callbackArgs: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ): NodeJS.Timeout {
    if (shouldBlockDelay(delay)) return makeFakeTimer();
    return realSetTimeout(callback, delay, ...args);
  } as typeof globalThis.setTimeout;
  globalThis.setInterval = function blockedSetInterval(
    callback: (...callbackArgs: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ): NodeJS.Timeout {
    if (shouldBlockDelay(delay)) return makeFakeTimer();
    return realSetInterval(callback, delay, ...args);
  } as typeof globalThis.setInterval;
}

installFetchBlock();
installHttpClientBlock();
installSocketConnectBlock();
installDnsBlock();
installTimerBlock();
