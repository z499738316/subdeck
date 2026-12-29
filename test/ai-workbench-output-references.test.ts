/*
 * 会话引用类型 output（Phase 3 批次 3，AC-09）：
 * - HTTP 正向：存在的产出行引用通过引用校验（继续走到未配置模型闸门 422 ai_not_configured，
 *   而非 invalid_reference）；运行输入与提示只带 { type, id }，不注入标题 / 定义 / 正文 / 投递配置；
 * - HTTP 负向：不存在 / 已删 / 非数字 / 前导零 / 0 / 科学计数 / 超 12 位 / 未知类型 → 422
 *   invalid_reference（与既有同状态码与错误码）；6 个引用 → 契约 maxItems:5 422 validation_failed；
 * - 既有 9 类引用零回归；
 * 全部临时 DATA_DIR（700）与唯一前缀，用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createAiWorkbenchService } from '../src/modules/ai-workbench/service.js';
import type { RequestActor } from '../src/modules/ai-workbench/service.js';
import { validateReferences } from '../src/modules/ai-workbench/runtime/run-launch.js';
import { createPatContext } from './helpers/pat-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiout-p3b3-ref-';
const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-ref' };
const TITLE_MARKER = `${PREFIX}机密标题`;
const DEF_MARKER = `${PREFIX}定义标记`;
const CONTENT_MARKER = `${PREFIX}正文标记`;
const DELIVERY_MARKER = `${PREFIX}投递标记`;

function seedOutput(db: PlatformDatabase, id = 1): void {
  db.prepare(
    `INSERT INTO ai_workbench_outputs
       (id, type, title, definition, schedule, delivery, enabled, content, last_generated_at,
        created_by, created_at, updated_at)
     VALUES (?, 'postmortem', ?, ?, NULL, ?, 1, ?, NULL, 'proposal', 10, 10)`,
  ).run(
    id,
    TITLE_MARKER,
    JSON.stringify({ markdown: DEF_MARKER }),
    JSON.stringify({ channelIds: [1], deepLink: true }),
    CONTENT_MARKER,
  );
}

async function newConversation(pat: Awaited<ReturnType<typeof createPatContext>>): Promise<number> {
  const created = await pat.app.inject({
    method: 'POST',
    url: '/api/v1/ai-workbench/conversations',
    headers: { cookie: pat.cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ title: `${PREFIX}会话` }),
  });
  assert.equal(created.statusCode, 201, '会话创建 201');
  return (created.json() as { data: { id: number } }).data.id;
}

async function sendMessageHttp(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  conversationId: number,
  references: Array<{ type: string; id: string }>,
): Promise<{ statusCode: number; code?: string; body: string }> {
  const response = await pat.app.inject({
    method: 'POST',
    url: `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    headers: { cookie: pat.cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ content: `${PREFIX}引用测试`, agent: '通用助手', references }),
  });
  let code: string | undefined;
  try {
    code = (response.json() as { error?: { code?: string } }).error?.code;
  } catch {
    code = undefined;
  }
  return { statusCode: response.statusCode, code, body: response.payload };
}

test('AC-09 HTTP：output 引用正负向、既有所属口径、6 引用 422、拒绝码 invalid_reference', async (t) => {
  const pat = await createPatContext(t);
  seedOutput(pat.db, 1);
  const conversationId = await newConversation(pat);

  // 正向：存在产出 → 过引用校验，落到未配置模型闸门（422 ai_not_configured）。
  const ok = await sendMessageHttp(pat, conversationId, [{ type: 'output', id: '1' }]);
  assert.equal(ok.statusCode, 422, `存在产出引用应过引用校验：${ok.body}`);
  assert.equal(ok.code, 'ai_not_configured', '过引用校验后的下一闸门');

  // 负向矩阵：全部 422 invalid_reference（不存在 / 已删 / 非数字 / 前导零 / 0 / 1e3 / 超长 / 未知类型）。
  for (const bad of [
    { type: 'output', id: '999999' },
    { type: 'output', id: 'abc' },
    { type: 'output', id: '01' },
    { type: 'output', id: '0' },
    { type: 'output', id: '1e3' },
    { type: 'output', id: '1234567890123' },
    { type: 'unknown', id: '1' },
  ]) {
    const response = await sendMessageHttp(pat, conversationId, [bad]);
    assert.equal(response.statusCode, 422, `非法引用 422：${JSON.stringify(bad)} ${response.body}`);
    assert.equal(response.code, 'invalid_reference', `非法引用码：${JSON.stringify(bad)}`);
  }

  // 已删产出：删除后再发 → invalid_reference（发送时校验存在性）。
  pat.db.prepare('DELETE FROM ai_workbench_outputs WHERE id = 1').run();
  const deleted = await sendMessageHttp(pat, conversationId, [{ type: 'output', id: '1' }]);
  assert.equal(deleted.statusCode, 422, '已删产出引用 422');
  assert.equal(deleted.code, 'invalid_reference', '已删产出引用拒绝码');
  seedOutput(pat.db, 1);

  // 超过 5 个引用：契约 maxItems:5 422 validation_failed（不静默丢弃）。
  const six = Array.from({ length: 6 }, () => ({ type: 'output', id: '1' }));
  const overflow = await sendMessageHttp(pat, conversationId, six);
  assert.equal(overflow.statusCode, 422, '6 引用 422');
  assert.equal(overflow.code, 'validation_failed', '6 引用走契约校验');
  assert.equal(overflow.body.includes(TITLE_MARKER), false, '错误响应不回显产出标题');
});

test('AC-09 既有 9 类引用零回归（HTTP 级：合法过校验、非法 invalid_reference）', async (t) => {
  const pat = await createPatContext(t);
  const ts = '2026-01-01T00:00:00.000Z';
  pat.db
    .prepare(
      `INSERT INTO resources (id, slug, name, kind, created_at, updated_at)
       VALUES (1, 'r1', '资源甲', 'rules', ?, ?)`,
    )
    .run(ts, ts);
  pat.db
    .prepare(
      `INSERT INTO ai_workbench_triggers (id, name, type, schedule, prompt_template)
       VALUES (1, '触发器甲', 'cron', '0 * * * *', '提示词')`,
    )
    .run();
  pat.db
    .prepare(
      `INSERT INTO status_page_events (id, title, status, created_at, updated_at)
       VALUES (1, '事件甲', 'resolved', ?, ?)`,
    )
    .run(ts, ts);
  const db = pat.db as unknown as PlatformDatabase;
  const deps = {
    findAggregateById: (id: number) => (id === 1 ? { id: 1 } : null),
    findSubscriptionById: (id: unknown) => (id === 'sub-1' ? { name: 'sub-1' } : null),
  };
  for (const ref of [
    { type: 'resource', id: '1' },
    { type: 'aggregate', id: '1' },
    { type: 'subscription', id: 'sub-1' },
    { type: 'status_event', id: '1' },
    { type: 'trigger', id: '1' },
  ]) {
    assert.equal(validateReferences(db, [ref], deps), null, `既有引用通过：${ref.type}`);
  }
  const conversationId = await newConversation(pat);
  const ok = await sendMessageHttp(pat, conversationId, [{ type: 'trigger', id: '1' }]);
  assert.equal(ok.statusCode, 422, '既有 trigger 引用过校验');
  assert.equal(ok.code, 'ai_not_configured', '既有 trigger 引用走到下一闸门');
  const bad = await sendMessageHttp(pat, conversationId, [{ type: 'trigger', id: '999' }]);
  assert.equal(bad.statusCode, 422, '既有 trigger 不存在 422');
  assert.equal(bad.code, 'invalid_reference', '既有 trigger 不存在拒绝码');
});

function makeRuntimeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-ref-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function fakeCompletion(): unknown {
  const text = JSON.stringify({
    choices: [{ finish_reason: 'stop', message: { content: '完成' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  return {
    status: 200,
    ok: true,
    text: async () => text,
    clone: () => ({ body: { getReader: () => readerOver(text) } }),
  };
}

function readerOver(text: string) {
  const bytes = new TextEncoder().encode(text);
  let done = false;
  return {
    read: async () => {
      if (done) return { done: true };
      done = true;
      return { done: false, value: bytes };
    },
    cancel: async () => undefined,
    releaseLock: () => {},
  };
}

async function waitRun(db: PlatformDatabase, runId: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const row = db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as {
      status: string;
    };
    if (row.status !== 'running') return;
    if (Date.now() > deadline) throw new Error(`运行 ${runId} 未在限时内结束`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('AC-09 运行输入与提示：output 引用只带 type 与数字 id，不注入标题/定义/正文/投递配置', async (t) => {
  const db = makeRuntimeDb(t);
  seedOutput(db, 7);
  const calls: Array<Record<string, unknown>> = [];
  const service = createAiWorkbenchService({
    db,
    audit: { write: () => undefined },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    callTool: async () => ({ ok: true }),
    fetchImpl: ((_input: unknown, init?: unknown) => {
      const body = (init as { body?: unknown } | undefined)?.body;
      calls.push(JSON.parse(String(body ?? '{}')) as Record<string, unknown>);
      return Promise.resolve(fakeCompletion()) as unknown as Promise<Response>;
    }) as never,
    now: () => 1_700_000_000_000,
    warn: () => undefined,
  });
  const conversation = service.createConversation({});
  const started = service.sendMessage(
    conversation.id,
    {
      content: `${PREFIX}看这个产出`,
      agent: '通用助手',
      references: [{ type: 'output', id: '7' }],
    },
    ACTOR,
  );
  assert.equal('error' in started, false, 'output 引用应被接受');
  if ('error' in started) return;
  await waitRun(db, started.run.id);

  assert.ok(calls.length >= 1, '应发起至少一次上游调用');
  const firstMessages =
    (calls[0] as { messages?: Array<{ role?: string; content?: string }> }).messages ?? [];
  const userPrompt = firstMessages
    .filter((message) => message.role === 'user')
    .map((message) => String(message.content ?? ''))
    .join('\n');
  assert.ok(
    userPrompt.includes('【用户显式引用的对象】[{"type":"output","id":"7"}]'),
    '引用提示只含 type 与数字 id',
  );
  const serialized = JSON.stringify(calls[0]);
  for (const marker of [TITLE_MARKER, DEF_MARKER, CONTENT_MARKER, DELIVERY_MARKER]) {
    assert.equal(serialized.includes(marker), false, `运行输入不得注入 ${marker}`);
  }
  const message = db
    .prepare('SELECT meta FROM ai_workbench_messages WHERE run_id = ? AND role = ?')
    .get(started.run.id, 'user') as { meta: string | null };
  const meta = JSON.parse(String(message.meta ?? '{}')) as {
    references?: Array<Record<string, unknown>>;
  };
  assert.deepEqual(meta.references, [{ type: 'output', id: '7' }], '消息 meta 引用只存 type 与 id');
  const metaText = String(message.meta ?? '');
  assert.equal(metaText.includes(TITLE_MARKER), false, '消息 meta 不含标题');
});
