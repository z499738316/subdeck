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
// 避免依赖 ESLint 未为 test/**/*.mjs 声明的 process 全局；运行期仍然存在。
const NET_LOG = String(globalThis.process?.env?.SUBDECK_REALTEST_NET_LOG || '');
const MIN_BLOCKED_DELAY_MS = 10_000;

function recordBlockedNetworkAttempt() {
  if (!NET_LOG) return;
  try {
    fs.appendFileSync(NET_LOG, 'x');
  } catch {
    /* 计数失败不改变阻断行为 */
  }
}

function blockedNetworkError(what) {
  recordBlockedNetworkAttempt();
  return new Error(`${what} 已被真库测试隔离 preload 阻断`);
}

function installFetchBlock() {
  globalThis.fetch = () => {
    throw blockedNetworkError('fetch');
  };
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
installTimerBlock();
