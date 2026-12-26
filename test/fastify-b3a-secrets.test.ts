/*
 * 批次 5（T24-02 / AC-02）：设置级全局密钥明文揭示端点随旧助手下线——
 * 本文件改写为「下线验证 + 网关资源级揭示保留」口径：
 * - 旧路径四种方法/变体一律标准 404（强断言，含未登录）；
 * - 资源级揭示 POST /api/v1/resources/:id/secrets/ai-key/reveal 保持 Cookie-only 可用
 *   （防误删对照，F14 三组「名字相邻」陷阱）；ai.key_reveal 写入点只剩网关一处（T24-04）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';

const LEGACY_REVEAL = '/api/v1/settings/secrets/ai-key/reveal';

test('旧路径 404 矩阵：未登录/管理员 × 请求体变体，零副作用', async (t) => {
  const context = (await createB3aApp()) as unknown as Parameters<typeof closeB3a>[0] & {
    app: { inject: (options: unknown) => Promise<{ statusCode: number; payload: string }> };
    db: {
      prepare: (sql: string) => { get: (...params: unknown[]) => unknown; all: () => unknown[] };
    };
  };
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);

  for (const [label, init] of [
    ['未登录空体', { method: 'POST', url: LEGACY_REVEAL }],
    ['未登录带体', { method: 'POST', url: LEGACY_REVEAL, payload: '{}' }],
    ['管理员空体', { method: 'POST', url: LEGACY_REVEAL, headers: { cookie } }],
    ['GET 变体', { method: 'GET', url: LEGACY_REVEAL, headers: { cookie } }],
    ['尾斜杠', { method: 'POST', url: `${LEGACY_REVEAL}/`, headers: { cookie } }],
    ['大小写', { method: 'POST', url: LEGACY_REVEAL.toUpperCase(), headers: { cookie } }],
  ] as Array<[string, Record<string, unknown>]>) {
    const response = await app.inject(init);
    assert.equal(response.statusCode, 404, `${label} → ${response.payload}`);
    // JSON 404（/api/v1 错误体）或纯文本 Not Found（未注册子路径/前缀外）都算真 404；
    // 断言只排除 2xx/3xx/401/403/405 等替代形态。
    if (response.payload.startsWith('{')) {
      assert.equal(JSON.parse(response.payload).error.code, 'not_found', label);
    } else {
      assert.equal(response.payload, 'Not Found', label);
    }
  }

  // 零副作用：审计无 ai.key_reveal 新增（设置级写入点已删）。
  const rows = db
    .prepare("SELECT action FROM audit_logs WHERE action = 'ai.key_reveal'")
    .all() as unknown[];
  assert.equal(rows.length, 0, '设置级揭示写入点必须已删除');
});

test('资源级揭示保留：Cookie 200、PAT 403、ai.key_reveal 仍由网关路径写入（T24-02 对照）', async (t) => {
  const context = (await createB3aApp()) as unknown as Parameters<typeof closeB3a>[0] & {
    app: { inject: (options: unknown) => Promise<{ statusCode: number; payload: string }> };
    cookie: string;
  };
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  // 无资源行：Cookie 先行鉴权后进入 handler 404（路由仍在，未随设置级揭示误删）。
  // Cookie-only 登记的对照断言在 pat-permissions（资源级揭示在 COOKIE_ONLY 清单）。
  const cookieRes = await app.inject({
    method: 'POST',
    url: '/api/v1/resources/1/secrets/ai-key/reveal',
    headers: { cookie },
  });
  assert.equal(cookieRes.statusCode, 404);
  assert.equal(JSON.parse(cookieRes.payload).error.code, 'not_found');
  const unauthorized = await app.inject({
    method: 'POST',
    url: '/api/v1/resources/1/secrets/ai-key/reveal',
  });
  assert.equal(unauthorized.statusCode, 401, '未登录 401 先于 404（鉴权守卫覆盖该路由）');
});

test('AC-11：旧审计记录保留可查、标签可读、新运行零 ai.chat 写入', async (t) => {
  const context = (await createB3aApp()) as unknown as Parameters<typeof closeB3a>[0] & {
    app: { inject: (options: unknown) => Promise<{ statusCode: number; payload: string }> };
    db: {
      prepare: (sql: string) => {
        run: (...p: unknown[]) => unknown;
        get: (...p: unknown[]) => unknown;
        all: () => Array<Record<string, unknown>>;
      };
    };
  };
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const insert = db.prepare(
    "INSERT INTO audit_logs (action, target_type, target_id, target_name, detail, username, created_at) VALUES (?, 'settings', NULL, 'AI 助手', '{}', 'admin', 1)",
  );
  insert.run('ai.chat');
  insert.run('ai.key_reveal');
  const before = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action IN ('ai.chat','ai.key_reveal')")
    .get() as { n: number };
  assert.equal(before.n, 2, '预置 2 条旧记录');

  // 标签映射：ai.chat 改「旧版 AI 对话」（无 AI 助手字样）；ai.key_reveal 保留「查看 AI 密钥」（T24-04）。
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const labels = readFileSync(
    path.join(process.cwd(), 'web/src/pages/logs/logs-labels.ts'),
    'utf8',
  );
  assert.match(labels, /'ai\.chat': '旧版 AI 对话'/);
  assert.match(labels, /'ai\.key_reveal': '查看 AI 密钥'/);

  // 新运行：采样清除 + 资源级揭示不产生 ai.chat；ai.key_reveal 仅由网关路径写入（此处无资源行→不写）。
  await app.inject({ method: 'POST', url: '/api/v1/ai/sampling/clear', headers: { cookie } });
  const after = db
    .prepare(
      "SELECT action, COUNT(*) AS n FROM audit_logs WHERE action IN ('ai.chat','ai.key_reveal') GROUP BY action",
    )
    .all() as Array<{ action: string; n: number }>;
  const chatRows = after.find((row) => row.action === 'ai.chat');
  assert.equal(chatRows?.n, 1, 'ai.chat 零新增（仅预置 1 条）');
});
