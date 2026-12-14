// 测试进程 fetch 桩：只拦截合成测试域名，其余请求立即失败，避免测试触网。
// 通过 NODE_OPTIONS=--import 注入到临时子进程，生产代码不感知。
// 生产默认出站已改为 undici 统一传输（不读全局 fetch），因此这里同时替换
// 统一传输的测试实现，保证合成实例仍零真实外呼。
import { createRequire } from 'node:module';

// 批次 10j：契约锁定 preload 必须引用 dist（allowJs:false 下 dist 无声明文件），
// 改为运行时 require；require(ESM) 与静态 import 共享同一 ESM 实例。
// 注入 seam 的结构视图：本桩只传入 fetch 同形实现，setter 运行期仅做函数判断。
type StubFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type OutboundDist = { setOutboundFetchImpl: (impl: StubFetch | null) => void };
const requireDist = createRequire(import.meta.url);
const outboundDist: OutboundDist = requireDist('../../dist/src/infra/outbound-http.js');
if (typeof outboundDist.setOutboundFetchImpl !== 'function') {
  throw new Error('dist/src/infra/outbound-http.js 缺少 setOutboundFetchImpl');
}
const { setOutboundFetchImpl } = outboundDist;

const STUB_ORIGIN = 'https://stub.example.com';
const nativeFetch = globalThis.fetch.bind(globalThis);
const allowOrigin = (() => {
  const raw = String(globalThis.process?.env?.SUBDECK_SYNTHETIC_ALLOW_ORIGIN || '').trim();
  if (!raw) return '';
  try {
    return new globalThis.URL(raw).origin;
  } catch {
    return '';
  }
})();

function respond(
  body: string,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'text/plain' },
): Response {
  return new globalThis.Response(body, { status, headers });
}

globalThis.fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
  let url: URL;
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    url = new globalThis.URL(raw);
  } catch {
    return respond('', 400);
  }
  // 测试显式指定的精确 origin（通常是 127.0.0.1 上的本地桩引擎）转发给原生 fetch。
  if (allowOrigin && url.origin === allowOrigin) return nativeFetch(input, init);
  if (url.origin !== STUB_ORIGIN) {
    return respond('', 599);
  }
  void init;
  if (url.pathname === '/feed/rules.txt') {
    return respond('DOMAIN,feed.example,REJECT\n');
  }
  if (url.pathname === '/feed/fail') {
    return respond('upstream failure', 500);
  }
  if (url.pathname === '/feed/empty') {
    return respond('');
  }
  return respond('', 404);
};

// 统一出站传输默认实现替换（与上面的全局 fetch 桩共用同一处理函数）。
setOutboundFetchImpl((input: string | URL | Request, init?: RequestInit) =>
  globalThis.fetch(input, init),
);
