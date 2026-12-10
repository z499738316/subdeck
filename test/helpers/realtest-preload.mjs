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
import { setOutboundFetchImpl } from '../../dist/src/infra/outbound-http.js';

const require = createRequire(import.meta.url);
// 避免依赖 ESLint 未为 test/**/*.mjs 声明的 process 全局；运行期仍然存在。
const NET_LOG = String(globalThis.process?.env?.SUBDECK_REALTEST_NET_LOG || '');
const STUB_LOG = String(globalThis.process?.env?.SUBDECK_REALTEST_STUB_LOG || '');
const MIN_BLOCKED_DELAY_MS = 10_000;
const nativeFetch = globalThis.fetch.bind(globalThis);

// 只放行测试显式指定的「精确回环 origin」本机桩引擎（http://127.0.0.1:PORT、
// http://localhost:PORT 或 http://[::1]:PORT，端口必填）；公网/非 http/无端口配置
// 直接忽略放行（fail-closed，全部 fetch 仍阻断并计数），避免误配变成外网放行。
const LOOPBACK_ALLOW_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function normalizeAllowOrigin() {
  const raw = String(globalThis.process?.env?.SUBDECK_REALTEST_ALLOW_ORIGIN || '').trim();
  if (!raw) return '';
  let parsed;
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

function requestOrigin(input) {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    return new globalThis.URL(raw).origin;
  } catch {
    return '';
  }
}

function appendByte(file) {
  if (!file) return;
  try {
    fs.appendFileSync(file, 'x');
  } catch {
    /* 计数失败不改变放行/阻断行为 */
  }
}

function recordBlockedNetworkAttempt() {
  appendByte(NET_LOG);
}

function blockedNetworkError(what) {
  recordBlockedNetworkAttempt();
  return new Error(`${what} 已被真库测试隔离 preload 阻断`);
}

function installFetchBlock() {
  globalThis.fetch = (input, init) => {
    if (ALLOW_ORIGIN && requestOrigin(input) === ALLOW_ORIGIN) {
      appendByte(STUB_LOG);
      return nativeFetch(input, init);
    }
    throw blockedNetworkError('fetch');
  };
  // 生产默认出站是 undici 统一传输（不读全局 fetch）：同样替换为阻断实现，
  // 确保真库副本实例零真实外呼；放行精确回环 origin 时走原生 fetch。
  setOutboundFetchImpl((input, init) => globalThis.fetch(input, init));
}

function patchDnsLookup(dns, dnsPromises, guard) {
  const originalLookup = dns.lookup;
  dns.lookup = function guardedLookup(hostname, options, callback) {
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
    return originalLookup.apply(dns, arguments);
  };
  const originalPromiseLookup = dnsPromises.lookup;
  dnsPromises.lookup = function guardedPromiseLookup(hostname, options) {
    try {
      guard(hostname);
    } catch (err) {
      return Promise.reject(err);
    }
    return originalPromiseLookup.call(dnsPromises, hostname, options);
  };
}

function patchDnsResolvers(dns, dnsPromises) {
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
    dns[name] = function guardedResolve(_hostname, ...rest) {
      const callback = rest.find((item) => typeof item === 'function');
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

function installDnsBlock() {
  const dns = require('node:dns');
  const dnsPromises = require('node:dns/promises');
  const guard = (hostname) => {
    if (isLoopbackHost(hostname)) return;
    throw blockedNetworkError('DNS 解析');
  };
  patchDnsLookup(dns, dnsPromises, guard);
  patchDnsResolvers(dns, dnsPromises);
}

function installHttpClientBlock() {
  for (const specifier of ['node:http', 'node:https']) {
    const client = require(specifier);
    const blocked = () => {
      throw blockedNetworkError(`${specifier} 客户端请求`);
    };
    client.request = blocked;
    client.get = blocked;
  }
}

function isLoopbackHost(host) {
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

function connectTargetIsLoopback(args) {
  const first = args[0];
  // Unix domain socket（字符串路径或 { path }）属于本机 IPC，不算外呼。
  if (typeof first === 'string') return true;
  if (first && typeof first === 'object') {
    if (first.path) return true;
    return isLoopbackHost(first.host ?? first.hostname);
  }
  return isLoopbackHost(args[1]);
}

function installSocketConnectBlock() {
  const net = require('node:net');
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    if (!connectTargetIsLoopback(args)) throw blockedNetworkError('net 外部连接');
    return originalConnect.apply(this, args);
  };
}

function makeFakeTimer() {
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
  };
}

function shouldBlockDelay(delay) {
  const ms = Number(delay);
  return Number.isFinite(ms) && ms >= MIN_BLOCKED_DELAY_MS;
}

function installTimerBlock() {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  globalThis.setTimeout = function blockedSetTimeout(callback, delay, ...args) {
    if (shouldBlockDelay(delay)) return makeFakeTimer();
    return realSetTimeout(callback, delay, ...args);
  };
  globalThis.setInterval = function blockedSetInterval(callback, delay, ...args) {
    if (shouldBlockDelay(delay)) return makeFakeTimer();
    return realSetInterval(callback, delay, ...args);
  };
}

installFetchBlock();
installHttpClientBlock();
installSocketConnectBlock();
installDnsBlock();
installTimerBlock();
