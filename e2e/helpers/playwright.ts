/*
 * E2E Playwright 入口：所有 spec 从这里拿 `test`/`expect`/类型。
 *
 * 为什么要包装：3.0 限流器按「路由 + 客户端 IP」计数，且 GET 与写方法共享同一
 * 路由桶（见 03-dev 已知问题）。e2e 一个 shard 内会高频加载页面（GET）再创建夹具
 * （POST），共享 127.0.0.1 桶会误触发 429。这里给每个测试的浏览器上下文、以及
 * 每个独立 APIRequestContext 注入随机 X-Forwarded-For，配合 e2e webServer 的
 * PROXY_SECRET，使限流桶互相隔离；只影响测试环境，不改产品行为。
 */
import crypto from 'node:crypto';
import { test as base, expect, type Playwright } from '@playwright/test';

export { expect };
export type {
  APIRequestContext,
  APIResponse,
  Browser,
  Locator,
  Page,
  Request,
} from '@playwright/test';

function randomClientIp(): string {
  return `10.${crypto.randomInt(1, 255)}.${crypto.randomInt(1, 255)}.${crypto.randomInt(1, 254)}`;
}

/** e2e 限流隔离请求头；未配置 E2E_PROXY_SECRET 时只返回 XFF（服务器不信任则忽略）。 */
export function e2eRequestHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'x-forwarded-for': randomClientIp() };
  const secret = process.env.E2E_PROXY_SECRET || '';
  if (secret) headers['x-subdeck-proxy-token'] = secret;
  return headers;
}

/** 与测试同一服务器信任通道的 APIRequestContext（随机客户端 IP，避免跨用例限流污染）。 */
export function e2eApiContext(playwright: Playwright, baseURL: string | undefined) {
  return playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: e2eRequestHeaders(),
  });
}

/**
 * 每个测试的浏览器上下文使用独立客户端 IP；页面内 XHR 与 page.request 都走该上下文，
 * 因此浏览器 GET 与夹具写请求不会共用同一限流桶。
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.setExtraHTTPHeaders(e2eRequestHeaders());
    await use(context);
  },
});
