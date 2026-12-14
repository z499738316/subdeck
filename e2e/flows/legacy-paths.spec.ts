import { e2eApiContext, expect, test } from '../helpers/playwright';

/*
 * AC-01/AC-06：4.1 起站点只挂根路径，旧 /deck 前缀统一 404。
 * 用真实后端 + 独立 APIRequestContext（随机客户端 IP，避免限流桶互相污染）；
 * 断言不跳转、不返回工作台 HTML、不设置会话 Cookie。
 */
const LEGACY_DECK_PATHS = ['/deck', '/deck/', '/deck/health', '/deck/api/v1/auth/me'] as const;

test('旧 /deck 前缀统一 404：不跳转、不返回工作台 HTML', async ({ playwright, baseURL }) => {
  const anon = await e2eApiContext(playwright, baseURL);
  try {
    for (const path of LEGACY_DECK_PATHS) {
      const response = await anon.get(path, { maxRedirects: 0 });
      expect(response.status(), `${path} 应 404`).toBe(404);
      expect(response.headers().location, `${path} 不得带 Location`).toBeUndefined();
      expect((await response.text()).trim(), `${path} 404 文案`).toBe('Not Found');
    }
    const root = await anon.get('/deck/');
    expect(await root.text(), '/deck/ 不得返回工作台 HTML').not.toContain('id="root"');
    // 对照：根路径 /health 仍可用。
    expect((await anon.get('/health')).status(), '/health 应 200').toBe(200);
  } finally {
    await anon.dispose();
  }
});

test('旧 /deck 登录入口 404 且不设置会话 Cookie', async ({ playwright, baseURL }) => {
  const anon = await e2eApiContext(playwright, baseURL);
  try {
    const response = await anon.post('/deck/api/v1/auth/login', {
      data: { username: 'admin', password: 'synthetic-password' },
    });
    expect(response.status(), '旧 /deck 登录入口应 404').toBe(404);
    expect(response.headers()['set-cookie'], '旧 /deck 登录入口不得设置 Cookie').toBeUndefined();
  } finally {
    await anon.dispose();
  }
});
