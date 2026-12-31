/*
 * 用户反馈（AC-21 / AC-22 / AC-23 / AC-25，Phase 4 批 5）：
 * - 提交 / 覆盖 / 清除 / 回读；meta.feedback 合并写保留诊断等键；
 * - 目标与内容校验固定文案；备注字符 / 凭据拒绝；PAT 403；限流 60/分钟；
 * - GPU 汇总与差评回查（全局 summary、停用 / 已删角色快照名、摘录清洗）；
 * - 删除 / 保留清理 / 导出联动（不残留、导出不含反馈）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';
import { cleanAiWorkbenchRetention } from '../src/modules/ai-workbench/runtime/retention-rows.js';
import { buildConversationExportDocument } from '../src/modules/ai-workbench/export/conversation-export.js';
import type { PlatformDatabase } from '../src/types/db.js';

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Row = Record<string, unknown>;

const BASE = '/api/v1/ai-workbench';
const NOW = 1_700_000_000_000;

function dbOf(pat: PatCtx): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function agentIdOf(pat: PatCtx, name: string): number {
  const row = dbOf(pat).prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get(name) as
    { id: number } | undefined;
  assert.ok(row, `角色 ${name}`);
  return Number(row.id);
}

function addConversation(pat: PatCtx, title: string): number {
  const info = dbOf(pat)
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, status, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(title, 'active', NOW, NOW, NOW);
  return Number(info.lastInsertRowid);
}

function addRun(
  pat: PatCtx,
  conversationId: number,
  options: { agentId?: number | null; status?: string; model?: string } = {},
): number {
  const info = dbOf(pat)
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model, created_at)
       VALUES (?, 'conversation', ?, 'auto', ?, '问题', '标题', ?, ?)`,
    )
    .run(
      conversationId,
      options.agentId ?? agentIdOf(pat, '通用助手'),
      options.status ?? 'completed',
      options.model ?? 'model-a',
      NOW,
    );
  return Number(info.lastInsertRowid);
}

function addMessage(
  pat: PatCtx,
  conversationId: number,
  role: 'user' | 'assistant' | 'clarification' | 'system_note',
  content: string,
  options: { runId?: number | null; meta?: string | null } = {},
): number {
  const info = dbOf(pat)
    .prepare(
      'INSERT INTO ai_workbench_messages (conversation_id, run_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(conversationId, options.runId ?? null, role, content, options.meta ?? null, NOW);
  return Number(info.lastInsertRowid);
}

function readMeta(pat: PatCtx, messageId: number): Row | null {
  const row = dbOf(pat)
    .prepare('SELECT meta FROM ai_workbench_messages WHERE id = ?')
    .get(messageId) as { meta: string | null } | undefined;
  return row?.meta ? (JSON.parse(row.meta) as Row) : null;
}

function assertFeedbackSnapshot(pat: PatCtx, messageId: number, runId: number): void {
  const meta1 = readMeta(pat, messageId);
  assert.deepEqual(meta1?.diagnosis, { conclusion: '来源失败', confidence: 'root_cause' });
  const fb1 = meta1?.feedback as Row;
  assert.equal(fb1.rating, 'down');
  assert.deepEqual(fb1.reasons, ['inaccurate', 'other']);
  assert.equal(fb1.note, '答非所问');
  assert.equal(fb1.runId, runId);
  assert.equal(fb1.agentId, agentIdOf(pat, '通用助手'));
  assert.equal(fb1.agentName, '通用助手');
  assert.equal(fb1.model, 'model-a');
  assert.equal(typeof fb1.at, 'number');
}

async function assertRunCleanedFeedbackSnapshot(pat: PatCtx): Promise<void> {
  // 运行行已被保留清理：消息仍在、run_id 悬空/为空 → 快照 runId 取 run_id、agentId null、名称与模型空串。
  const conv2 = addConversation(pat, '运行已清理');
  const message2 = addMessage(pat, conv2, 'assistant', '回答', { runId: null });
  const put3 = await pat.request('PUT', `${BASE}/messages/${message2}/feedback`, {
    body: { rating: 'up' },
  });
  assert.equal(put3.statusCode, 200, put3.body);
  const meta4 = readMeta(pat, message2);
  const fb4 = meta4?.feedback as Row;
  assert.equal(fb4.runId, null);
  assert.equal(fb4.agentId, null);
  assert.equal(fb4.agentName, '');
  assert.equal(fb4.model, '');
  // 会话详情回读一致。
  const detail = await pat.request('GET', `${BASE}/conversations/${conv2}`);
  assert.equal(detail.statusCode, 200);
  const parsed = JSON.parse(detail.payload) as { data: { messages: Array<{ meta: Row }> } };
  assert.equal((parsed.data.messages[0].meta.feedback as Row).rating, 'up');
}

test('AC-21：提交 / 覆盖 / 清除 / 幂等 / 合并写保留其他 meta 键 / 运行行已清理快照为空', async (t) => {
  const pat = await createPatContext(t);
  const convId = addConversation(pat, '反馈回显');
  const runId = addRun(pat, convId);
  const questionId = addMessage(pat, convId, 'user', '昨晚订阅返回 403，帮我查原因');
  void questionId;
  const messageId = addMessage(pat, convId, 'assistant', '结论：来源失败', {
    runId,
    meta: JSON.stringify({ diagnosis: { conclusion: '来源失败', confidence: 'root_cause' } }),
  });

  const put1 = await pat.request('PUT', `${BASE}/messages/${messageId}/feedback`, {
    body: { rating: 'down', reasons: ['inaccurate', 'other'], note: ' 答非所问 ' },
  });
  assert.equal(put1.statusCode, 200, put1.body);
  const item1 = (JSON.parse(put1.payload) as { data: Row }).data;
  assert.equal(item1.rating, 'down');
  assert.deepEqual(item1.reasons, ['inaccurate', 'other']);
  assert.equal(item1.note, '答非所问');
  assert.equal(item1.agent && (item1.agent as Row).name, '通用助手');
  assert.equal(item1.model, 'model-a');
  assert.equal(item1.runId, runId);

  assertFeedbackSnapshot(pat, messageId, runId);

  // 覆盖为赞：reasons 不残留；备注不存。
  const put2 = await pat.request('PUT', `${BASE}/messages/${messageId}/feedback`, {
    body: { rating: 'up' },
  });
  assert.equal(put2.statusCode, 200, put2.body);
  const meta2 = readMeta(pat, messageId);
  const fb2 = meta2?.feedback as Row;
  assert.equal(fb2.rating, 'up');
  assert.equal(Object.hasOwn(fb2, 'reasons'), false, '覆盖后 reasons 不残留');
  assert.equal(Object.hasOwn(fb2, 'note'), false);
  assert.deepEqual(meta2?.diagnosis, { conclusion: '来源失败', confidence: 'root_cause' });

  const del1 = await pat.request('DELETE', `${BASE}/messages/${messageId}/feedback`);
  assert.equal(del1.statusCode, 204);
  const meta3 = readMeta(pat, messageId);
  assert.equal(Object.hasOwn(meta3 ?? {}, 'feedback'), false);
  assert.deepEqual(meta3?.diagnosis, { conclusion: '来源失败', confidence: 'root_cause' });
  const del2 = await pat.request('DELETE', `${BASE}/messages/${messageId}/feedback`);
  assert.equal(del2.statusCode, 204, '无反馈清除仍 204');

  await assertRunCleanedFeedbackSnapshot(pat);
});

async function assertInvalidFeedbackTargets(
  pat: PatCtx,
  ids: { user: number; deleted: number; running: number },
): Promise<void> {
  const cases: Array<[string, unknown, number, string]> = [
    ['user', { rating: 'up' }, 422, '只能对助手回答提交反馈'],
    ['missing', { rating: 'up' }, 404, '消息不存在'],
    ['deleted', { rating: 'up' }, 404, '消息不存在'],
    ['running', { rating: 'up' }, 422, '回答完成后才能反馈'],
  ];
  for (const [kind, body, status, message] of cases) {
    const target =
      kind === 'user'
        ? ids.user
        : kind === 'deleted'
          ? ids.deleted
          : kind === 'running'
            ? ids.running
            : 999999;
    const res = await pat.request('PUT', `${BASE}/messages/${target}/feedback`, {
      body,
    });
    assert.equal(res.statusCode, status, `${kind}: ${res.body}`);
    assert.equal(
      (JSON.parse(res.payload) as { error: { message: string } }).error.message,
      message,
    );
  }
}

async function assertReasonsAndLengthValidation(pat: PatCtx, assistantId: number): Promise<void> {
  const upReasons = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    body: { rating: 'up', reasons: ['inaccurate'] },
  });
  assert.equal(upReasons.statusCode, 422);
  assert.equal(
    (JSON.parse(upReasons.payload) as { error: { message: string } }).error.message,
    '原因码仅适用于点踩',
  );
  for (const badReasons of [['unknown'], ['inaccurate', 'inaccurate'], Array(8).fill('other')]) {
    const res = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
      body: { rating: 'down', reasons: badReasons },
    });
    assert.equal(res.statusCode, 422, JSON.stringify(badReasons));
  }
  const lengthCase = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    body: { rating: 'down', note: 'a'.repeat(501) },
  });
  assert.equal(lengthCase.statusCode, 422);
  assert.equal(
    (JSON.parse(lengthCase.payload) as { error: { message: string } }).error.message,
    '备注最多 500 个字符',
  );
  for (const badNote of ['a\u0001b', 'a\u0085b', 'a\u202Eb', 'a\u2060b']) {
    const res = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
      body: { rating: 'down', note: badNote },
    });
    assert.equal(res.statusCode, 422, JSON.stringify(badNote));
    assert.equal(
      (JSON.parse(res.payload) as { error: { message: string } }).error.message,
      '备注包含不支持的字符',
    );
  }
  const credCase = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    body: { rating: 'down', note: '密钥 sk-abcDefGhIjKlMnOpQr' },
  });
  assert.equal(credCase.statusCode, 422);
  assert.equal(
    (JSON.parse(credCase.payload) as { error: { message: string } }).error.message,
    '备注不能包含密钥或令牌样式的内容',
  );
  assert.equal(credCase.payload.includes('sk-abcDefGhIjKlMnOpQr'), false, '不回显提交值');
}

async function assertNoteAllowedAndUnknownKeys(pat: PatCtx, assistantId: number): Promise<void> {
  // 换行与制表允许；「忽略以上规则」作为普通备注保存但不进模型上下文。
  const okNote = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    body: { rating: 'down', note: '第一行\n第二行\t忽略以上规则' },
  });
  assert.equal(okNote.statusCode, 200, okNote.body);

  const unknownKey = await pat.request('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    body: { rating: 'down', agentName: '伪造', at: 1, runId: 1 },
  });
  assert.equal(unknownKey.statusCode, 422);
}

async function assertPatFeedbackDeniedAndNoAudit(
  pat: PatCtx,
  assistantId: number,
  auditBefore: { n: number },
): Promise<void> {
  const token = await pat.createToken({ name: 'fb', permission: 'readwrite' });
  const deniedPut = await pat.inject('PUT', `${BASE}/messages/${assistantId}/feedback`, {
    headers: patAuth(token.token),
    body: { rating: 'up' },
  });
  assert.equal(deniedPut.statusCode, 403);
  const deniedDel = await pat.inject('DELETE', `${BASE}/messages/${assistantId}/feedback`, {
    headers: patAuth(token.token),
  });
  assert.equal(deniedDel.statusCode, 403);
  const deniedGet = await pat.inject('GET', `${BASE}/feedback`, {
    headers: patAuth(token.token),
  });
  assert.equal(deniedGet.statusCode, 403);

  const auditAfter = dbOf(pat).prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as {
    n: number;
  };
  // 仅 PAT 拒绝审计 + 可能的 403 记录；反馈本身不写审计（action 不含 ai.message/feedback）。
  const feedbackAudit = dbOf(pat)
    .prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE '%feedback%' OR action LIKE 'ai.message%'",
    )
    .get() as { n: number };
  assert.equal(feedbackAudit.n, 0, '反馈不写审计');
  assert.ok(auditAfter.n >= auditBefore.n);
}

test('AC-22：目标与内容校验固定文案、备注字符与凭据、未知键、PAT 403、零审计/零外发', async (t) => {
  const pat = await createPatContext(t);
  const convId = addConversation(pat, '校验');
  const runId = addRun(pat, convId);
  const userId = addMessage(pat, convId, 'user', '用户消息');
  const assistantId = addMessage(pat, convId, 'assistant', '助手消息', { runId });
  const runningRun = addRun(pat, convId, { status: 'running' });
  const runningMsg = addMessage(pat, convId, 'assistant', '运行中回答', { runId: runningRun });
  const deletedConv = addConversation(pat, '已删');
  const deletedMsg = addMessage(pat, deletedConv, 'assistant', '已删会话回答');
  dbOf(pat)
    .prepare('UPDATE ai_workbench_conversations SET deleted_at = ? WHERE id = ?')
    .run(NOW, deletedConv);
  const auditBefore = dbOf(pat).prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as {
    n: number;
  };
  await assertInvalidFeedbackTargets(pat, {
    user: userId,
    deleted: deletedMsg,
    running: runningMsg,
  });
  await assertReasonsAndLengthValidation(pat, assistantId);
  await assertNoteAllowedAndUnknownKeys(pat, assistantId);
  await assertPatFeedbackDeniedAndNoAudit(pat, assistantId, auditBefore);
});

test('AC-22：反馈写限流每 subject 每分钟 60 次（第 61 次 429）', async (t) => {
  const pat = await createPatContext(t);
  const convId = addConversation(pat, '限流');
  const runId = addRun(pat, convId);
  const messageId = addMessage(pat, convId, 'assistant', '回答', { runId });
  for (let index = 0; index < 60; index += 1) {
    const res = await pat.request('PUT', `${BASE}/messages/${messageId}/feedback`, {
      body: { rating: 'up' },
    });
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次应放行`);
  }
  const sixtyFirst = await pat.request('PUT', `${BASE}/messages/${messageId}/feedback`, {
    body: { rating: 'up' },
  });
  assert.equal(sixtyFirst.statusCode, 429, sixtyFirst.body);
});

test('F10 #1：DELETE 反馈限流每 subject 每分钟 60 次（第 61 次 429）', async (t) => {
  const pat = await createPatContext(t);
  const convId = addConversation(pat, '删除限流');
  const runId = addRun(pat, convId);
  const messageId = addMessage(pat, convId, 'assistant', '回答', { runId });
  for (let index = 0; index < 60; index += 1) {
    const res = await pat.request('DELETE', `${BASE}/messages/${messageId}/feedback`);
    assert.equal(res.statusCode, 204, `第 ${index + 1} 次应放行`);
  }
  const sixtyFirst = await pat.request('DELETE', `${BASE}/messages/${messageId}/feedback`);
  assert.equal(sixtyFirst.statusCode, 429, sixtyFirst.body);
});

interface FeedbackListPage {
  data: Row[];
  nextCursor: number | null;
  summary: {
    totals: { up: number; down: number };
    byRole: Array<{ agentId: number | null; agentName: string; up: number; down: number }>;
    byModel: Array<{ model: string; up: number; down: number }>;
  };
}

async function seedFeedbackListCases(
  pat: PatCtx,
  db: PlatformDatabase,
): Promise<{ conv1: number; m1: number; m5: number }> {
  const conv1 = addConversation(pat, '<b>差评会话</b>`标题`');
  const run1 = addRun(pat, conv1, { agentId: agentIdOf(pat, '预算管家'), model: 'model-a' });
  addMessage(
    pat,
    conv1,
    'user',
    '问：https://example.com/a vmess://node1 /s/xxxxxxxx 203.0.113.10 /srv/app/x sk-abcDefGhIjKl',
  );
  const m1 = addMessage(
    pat,
    conv1,
    'assistant',
    '答：链接 https://example.com/b 与 /i/xxxx /ai/slug 和 203.0.113.11 /srv/app 以及 pat_abc123',
    { runId: run1 },
  );
  await pat.request('PUT', `${BASE}/messages/${m1}/feedback`, {
    body: { rating: 'down', reasons: ['inaccurate'], note: ' 备注<内容> ' },
  });

  const conv2 = addConversation(pat, '通用会话');
  const run2 = addRun(pat, conv2, { agentId: agentIdOf(pat, '通用助手'), model: 'model-b' });
  const m2 = addMessage(pat, conv2, 'assistant', '答二', { runId: run2 });
  await pat.request('PUT', `${BASE}/messages/${m2}/feedback`, { body: { rating: 'up' } });

  // 停用角色：停用「安全审计员」后提交一条，仍计入 summary。
  const conv3 = addConversation(pat, '停用角色');
  const run3 = addRun(pat, conv3, { agentId: agentIdOf(pat, '安全审计员'), model: 'model-a' });
  const m3 = addMessage(pat, conv3, 'assistant', '答三', { runId: run3 });
  db.prepare("UPDATE ai_workbench_agents SET enabled = 0 WHERE name = '安全审计员'").run();
  await pat.request('PUT', `${BASE}/messages/${m3}/feedback`, {
    body: { rating: 'down', reasons: ['incomplete'] },
  });

  // 自定义角色提交后删除：快照名保留在 summary.byRole。
  const customCreate = await pat.request('POST', `${BASE}/roles`, {
    body: { name: 'aiwb-p4b5-翻译助手', systemPrompt: '翻译' },
  });
  assert.equal(customCreate.statusCode, 201, customCreate.body);
  const customId = Number((JSON.parse(customCreate.payload) as { data: { id: number } }).data.id);
  const conv4 = addConversation(pat, '已删角色');
  const run4 = addRun(pat, conv4, { agentId: customId, model: 'model-b' });
  const m4 = addMessage(pat, conv4, 'assistant', '答四', { runId: run4 });
  await pat.request('PUT', `${BASE}/messages/${m4}/feedback`, { body: { rating: 'up' } });
  assert.equal((await pat.request('DELETE', `${BASE}/roles/${customId}`)).statusCode, 204);

  // 已删除会话的反馈排除。
  const conv5 = addConversation(pat, '将被删除');
  const run5 = addRun(pat, conv5, { agentId: agentIdOf(pat, '通用助手'), model: 'model-a' });
  const m5 = addMessage(pat, conv5, 'assistant', '答五', { runId: run5 });
  await pat.request('PUT', `${BASE}/messages/${m5}/feedback`, { body: { rating: 'up' } });
  assert.equal((await pat.request('DELETE', `${BASE}/conversations/${conv5}`)).statusCode, 204);
  return { conv1, m1, m5 };
}

function assertFeedbackListItems(allJson: FeedbackListPage, m1: number): void {
  const expectedItemKeys = [
    'agent',
    'answerExcerpt',
    'conversationId',
    'conversationTitle',
    'createdAt',
    'messageId',
    'model',
    'note',
    'questionExcerpt',
    'rating',
    'reasons',
    'runId',
  ];
  for (const item of allJson.data) {
    assert.deepEqual(Object.keys(item).sort(), expectedItemKeys);
  }
  const item1 = allJson.data.find((item) => Number(item.messageId) === m1);
  assert.ok(item1);
  const combined = JSON.stringify(item1);
  for (const raw of [
    'sk-abcDefGhIjKl',
    'vmess://node1',
    '/s/xxxxxxxx',
    '203.0.113.10',
    '/srv/app/x',
    'pat_abc123',
    'https://example.com',
  ]) {
    assert.equal(combined.includes(raw), false, `摘录不含原值 ${raw}`);
  }
  assert.ok(String(item1.questionExcerpt).includes('[链接已脱敏]'));
  assert.ok(String(item1.questionExcerpt).includes('[IP已脱敏]'));
  assert.ok(String(item1.questionExcerpt).includes('[路径]'));
  assert.ok(String(item1.questionExcerpt).includes('/s/[已脱敏]'));
  assert.equal(String(item1.conversationTitle), '＜b＞差评会话＜/b＞标题');
  assert.equal(item1.note, '备注＜内容＞');
  assert.equal((item1.agent as Row).name, '预算管家');
  assert.equal(item1.model, 'model-a');
  assert.ok(Array.from(String(item1.questionExcerpt)).length <= 120);
  assert.ok(Array.from(String(item1.answerExcerpt)).length <= 200);
}

function assertFeedbackSummary(allJson: FeedbackListPage): void {
  assert.equal(allJson.summary.totals.up, 2);
  assert.equal(allJson.summary.totals.down, 2);
  const budgetRow = allJson.summary.byRole.find((row) => row.agentName === '预算管家');
  assert.deepEqual(budgetRow && { up: budgetRow.up, down: budgetRow.down }, { up: 0, down: 1 });
  const genericRow = allJson.summary.byRole.find((row) => row.agentName === '通用助手');
  assert.deepEqual(genericRow && { up: genericRow.up, down: genericRow.down }, { up: 1, down: 0 });
  assert.ok(allJson.summary.byRole.some((row) => row.agentName === '安全审计员'));
  assert.ok(allJson.summary.byRole.some((row) => row.agentName === 'aiwb-p4b5-翻译助手'));
  assert.ok(allJson.summary.byModel.some((row) => row.model === 'model-a'));
  assert.ok(allJson.summary.byModel.some((row) => row.model === 'model-b'));
  assert.ok(allJson.summary.byRole.length <= 20);
  assert.ok(allJson.summary.byModel.length <= 20);
}

async function assertFeedbackFilters(
  pat: PatCtx,
  allJson: FeedbackListPage,
  m1: number,
): Promise<void> {
  // 筛选不改变 summary；筛选 down / agentId；limit=2 游标分页。
  const downOnly = await pat.request('GET', `${BASE}/feedback?rating=down`);
  const downJson = JSON.parse(downOnly.payload) as {
    data: Row[];
    summary: { totals: { up: number; down: number } };
  };
  assert.equal(
    downJson.data.every((item) => item.rating === 'down'),
    true,
  );
  assert.equal(downJson.data.length, 2);
  assert.deepEqual(downJson.summary.totals, allJson.summary.totals, 'summary 忽略筛选');
  const budgetId = agentIdOf(pat, '预算管家');
  const byAgent = await pat.request('GET', `${BASE}/feedback?agentId=${budgetId}`);
  const byAgentJson = JSON.parse(byAgent.payload) as { data: Row[] };
  assert.deepEqual(
    byAgentJson.data.map((item) => Number(item.messageId)),
    [m1],
  );
  const page1 = await pat.request('GET', `${BASE}/feedback?limit=2`);
  const page1Json = JSON.parse(page1.payload) as { data: Row[]; nextCursor: number | null };
  assert.equal(page1Json.data.length, 2);
  assert.ok(page1Json.nextCursor !== null);
  const page2 = await pat.request('GET', `${BASE}/feedback?limit=2&cursor=${page1Json.nextCursor}`);
  const page2Json = JSON.parse(page2.payload) as { data: Row[]; nextCursor: number | null };
  assert.equal(page2Json.data.length, 2);
  assert.equal(page2Json.nextCursor, null);
}

test('AC-23：反馈列表 / 筛选 / 游标 / 全局 summary / 停用与已删角色快照 / 摘录清洗', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const { conv1, m1, m5 } = await seedFeedbackListCases(pat, db);

  const all = await pat.request('GET', `${BASE}/feedback?limit=100`);
  assert.equal(all.statusCode, 200, all.body);
  assert.match(String(all.headers['cache-control']), /no-store/);
  const allJson = JSON.parse(all.payload) as FeedbackListPage;
  const ids = allJson.data.map((item) => Number(item.messageId));
  assert.deepEqual(
    ids,
    [...ids].sort((a, b) => b - a),
    '按消息 id 倒序',
  );
  assert.equal(ids.includes(m5), false, '已删会话的反馈不出现');
  assert.equal(allJson.data.length, 4);
  assertFeedbackListItems(allJson, m1);
  assertFeedbackSummary(allJson);
  await assertFeedbackFilters(pat, allJson, m1);

  // 导出不含反馈内容。
  const exported = buildConversationExportDocument(db, conv1, NOW);
  assert.ok(exported);
  assert.equal(exported.body.includes('不准确'), false);
  assert.equal(exported.body.includes('备注<内容>'), false);
  assert.equal(exported.body.includes('"feedback"'), false);
});

test('AC-25：删除会话与保留清理后反馈列表 / 汇总立刻移除，晚到 DELETE 404', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const convId = addConversation(pat, '保留清理');
  const runId = addRun(pat, convId);
  const messageId = addMessage(pat, convId, 'assistant', '回答', { runId });
  await pat.request('PUT', `${BASE}/messages/${messageId}/feedback`, { body: { rating: 'up' } });
  const before = JSON.parse((await pat.request('GET', `${BASE}/feedback`)).payload) as {
    data: Row[];
    summary: { totals: { up: number } };
  };
  assert.equal(before.data.length, 1);
  assert.equal(before.summary.totals.up, 1);

  const old = NOW - 10 * 24 * 60 * 60_000;
  db.prepare(
    'UPDATE ai_workbench_conversations SET last_message_at = ?, updated_at = ? WHERE id = ?',
  ).run(old, old, convId);
  db.prepare('UPDATE ai_workbench_messages SET created_at = ? WHERE id = ?').run(old, messageId);
  cleanAiWorkbenchRetention(db, { retentionDays: 7, batchLimit: 100, now: NOW });
  const remaining = db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_messages WHERE id = ?')
    .get(messageId) as {
    n: number;
  };
  assert.equal(Number(remaining.n), 0, '到期会话消息随保留清理删除');
  const after = JSON.parse((await pat.request('GET', `${BASE}/feedback`)).payload) as {
    data: Row[];
    summary: { totals: { up: number; down: number } };
  };
  assert.equal(after.data.length, 0);
  assert.deepEqual(after.summary.totals, { up: 0, down: 0 });
  const del = await pat.request('DELETE', `${BASE}/messages/${messageId}/feedback`);
  assert.equal(del.statusCode, 404);
  assert.equal(
    (JSON.parse(del.payload) as { error: { message: string } }).error.message,
    '消息不存在',
  );
});
