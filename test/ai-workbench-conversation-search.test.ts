/*
 * 会话历史搜索（AC-15 / AC-16，Phase 4 批 5）：
 * - q 匹配标题 ∪ 任意角色消息正文；ASCII 不区分大小写、中文精确子串；LIKE 通配符转义；
 * - 仅未删除会话、id DESC 游标分页、响应结构不变（无片段 / 命中数）；
 * - 参数校验固定文案、路由限流 60/分钟、单条语句 EXISTS、EXPLAIN 走会话消息索引。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
type Row = Record<string, unknown>;

const BASE = '/api/v1/ai-workbench';
const NOW = 1_700_000_000_000;

function addConversation(
  db: PlatformDatabase,
  title: string,
  options: { deleted?: boolean } = {},
): number {
  const info = db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, status, deleted_at, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(title, 'active', options.deleted ? NOW : null, NOW, NOW, NOW);
  return Number(info.lastInsertRowid);
}

function addMessage(
  db: PlatformDatabase,
  conversationId: number,
  role: string,
  content: string,
): number {
  const info = db
    .prepare(
      'INSERT INTO ai_workbench_messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(conversationId, role, content, NOW);
  return Number(info.lastInsertRowid);
}

function seedSearchData(db: PlatformDatabase): {
  c1: number;
  c2: number;
  c3: number;
  c4: number;
  c5: number;
  c6: number;
} {
  const c1 = addConversation(db, '订阅 403 排查');
  addMessage(db, c1, 'user', '帮我看看');
  const c2 = addConversation(db, '普通对话');
  addMessage(db, c2, 'user', '昨晚起返回 403，帮我查原因');
  const c3 = addConversation(db, '助手命中');
  addMessage(db, c3, 'assistant', '结论：出现 403 是因为来源失败');
  const c4 = addConversation(db, '无关会话');
  addMessage(db, c4, 'user', '今天天气怎么样');
  const c5 = addConversation(db, '已删 403');
  addMessage(db, c5, 'user', '403 但会话已删');
  db.prepare('UPDATE ai_workbench_conversations SET deleted_at = ? WHERE id = ?').run(NOW, c5);
  const c6 = addConversation(db, 'mihomo 配置');
  addMessage(db, c6, 'user', 'mihomo 规则怎么写');
  return { c1, c2, c3, c4, c5, c6 };
}

function idsOf(res: { payload?: string; body: string }): number[] {
  const parsed = JSON.parse(res.payload ?? res.body) as { data: Array<{ id: number }> };
  return parsed.data.map((row) => row.id);
}

async function list(
  pat: PatCtx,
  query: string,
): Promise<{
  statusCode: number;
  payload: string;
  body: string;
  headers: Record<string, string>;
  json(): unknown;
}> {
  return pat.request('GET', `${BASE}/conversations${query}`);
}

async function collectConfigSearchPages(pat: PatCtx, db: PlatformDatabase): Promise<number[]> {
  // 25 条含「配置」的会话分页（limit=10 沿 nextCursor 翻页，翻尽 nextCursor=null）。
  for (let index = 0; index < 26; index += 1) {
    const id = addConversation(db, `配置会话 ${index}`);
    addMessage(db, id, 'user', `第 ${index} 条配置说明`);
  }
  const collected: number[] = [];
  let cursor: number | null = null;
  let pages = 0;
  for (;;) {
    const query = cursor === null ? '?q=配置&limit=10' : `?q=配置&limit=10&cursor=${cursor}`;
    const page = await list(pat, query);
    assert.equal(page.statusCode, 200, page.body);
    const parsed = JSON.parse(page.payload) as {
      data: Array<{ id: number; title: string }>;
      nextCursor: number | null;
    };
    assert.ok(parsed.data.length <= 10);
    collected.push(...parsed.data.map((row) => row.id));
    pages += 1;
    if (parsed.nextCursor === null) break;
    cursor = parsed.nextCursor;
    assert.ok(pages < 10, '分页收敛');
  }
  return collected;
}

test('AC-15：标题 / 用户 / 助手正文命中、已删排除、分页不变量与结构不变', async (t) => {
  const pat = await createPatContext(t);
  const db = pat.db as unknown as PlatformDatabase;
  const { c1, c2, c3, c5, c6 } = seedSearchData(db);

  const q403 = await list(pat, '?q=403');
  assert.equal(q403.statusCode, 200, q403.body);
  assert.deepEqual(idsOf(q403), [c3, c2, c1], '命中集合为标题 ∪ 正文，按 id 倒序，不含已删');
  assert.equal(idsOf(q403).includes(c5), false);

  const payload = JSON.parse(q403.payload) as { data: Row[]; nextCursor: unknown };
  assert.deepEqual(Object.keys(payload).sort(), ['data', 'nextCursor']);
  for (const item of payload.data) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['createdAt', 'id', 'lastMessageAt', 'status', 'title', 'updatedAt'],
      '会话视图字段封闭（无片段 / 命中数）',
    );
  }

  const qMihomo = await list(pat, '?q=MiHoMo');
  assert.deepEqual(idsOf(qMihomo), [c6], 'ASCII 不区分大小写');
  const qFav = await list(pat, '?q=备');
  assert.equal(qFav.statusCode, 200);

  // 空 q 与不带 q 结果逐字段一致。
  const noQ = await list(pat, '?limit=100');
  const emptyQ = await list(pat, '?limit=100&q=');
  const spaceQ = await list(pat, '?limit=100&q=%20%20');
  assert.equal(emptyQ.payload, noQ.payload);
  assert.equal(spaceQ.payload, noQ.payload);

  const collected = await collectConfigSearchPages(pat, db);
  assert.equal(collected.length, 27, '26 条新增 + 标题含「配置」的 mihomo 会话');
  assert.deepEqual(
    collected,
    [...collected].sort((a, b) => b - a),
    '按 id 倒序',
  );
});

test('AC-16：LIKE 转义（% _ \\）与注入串按字面、非法参数 422 固定文案', async (t) => {
  const pat = await createPatContext(t);
  const db = pat.db as unknown as PlatformDatabase;
  const percent = addConversation(db, '百分号');
  addMessage(db, percent, 'user', '进度 100% 完成');
  const under = addConversation(db, '下划线');
  addMessage(db, under, 'user', 'snake_case');
  const slash = addConversation(db, '反斜杠');
  addMessage(db, slash, 'user', ['C:', 'path', 'file'].join(String.fromCharCode(92)));
  const plain = addConversation(db, '普通');
  addMessage(db, plain, 'user', '没有特殊字符');
  const injected = addConversation(db, '注入');
  addMessage(db, injected, 'user', "abc' OR 1=1 --");

  const qPercent = await list(pat, '?q=%25');
  assert.deepEqual(idsOf(qPercent), [percent], '% 按字面匹配');
  const qUnder = await list(pat, '?q=_');
  assert.deepEqual(idsOf(qUnder), [under], '_ 按字面匹配');
  const qSlash = await list(pat, `?q=${encodeURIComponent('\\')}`);
  assert.deepEqual(idsOf(qSlash), [slash], '\\ 按字面匹配');
  const qInject = await list(pat, `?q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.equal(qInject.statusCode, 200);
  assert.deepEqual(idsOf(qInject), [injected], '注入串按字面匹配且不扩大结果');

  const tooLong = await list(pat, `?q=${'a'.repeat(101)}`);
  assert.equal(tooLong.statusCode, 422);
  const tooLongJson = JSON.parse(tooLong.payload) as { error: { message: string } };
  assert.equal(tooLongJson.error.message, '搜索关键词长度需在 1–100 个字符之间');
  const control = await list(pat, `?q=${encodeURIComponent('a\u0001b')}`);
  assert.equal(control.statusCode, 422);
  assert.equal(
    (JSON.parse(control.payload) as { error: { message: string } }).error.message,
    '搜索关键词包含不支持的字符',
  );
  const bidi = await list(pat, `?q=${encodeURIComponent('a\u202Eb')}`);
  assert.equal(bidi.statusCode, 422);
  assert.equal(
    (JSON.parse(bidi.payload) as { error: { message: string } }).error.message,
    '搜索关键词包含不支持的字符',
  );
  assert.equal((await list(pat, '?limit=0')).statusCode, 422);
  assert.equal((await list(pat, '?cursor=-1')).statusCode, 422);
  assert.equal((await list(pat, '?foo=bar')).statusCode, 422);
});

test('AC-16：单条 EXISTS 语句、参数化与 EXPLAIN 走会话消息索引', async (t) => {
  const pat = await createPatContext(t);
  const db = pat.db as unknown as PlatformDatabase;
  seedSearchData(db);
  const captured: Array<{ sql: string; args: Array<string | number | null> }> = [];
  const originalPrepare = db.prepare.bind(db);
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    const statement = originalPrepare(sql);
    return new Proxy(statement as object, {
      get(target, key) {
        if (key === 'all') {
          return (...args: unknown[]) => {
            if (/ai_workbench_conversations/.test(sql)) {
              captured.push({ sql, args: args as Array<string | number | null> });
            }
            return (target as { all: (...values: unknown[]) => unknown }).all(...args);
          };
        }
        const value = (target as Record<PropertyKey, unknown>)[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
  let res;
  try {
    res = await list(pat, `?q=${encodeURIComponent("' OR 1=1 --")}`);
  } finally {
    (db as unknown as { prepare: typeof originalPrepare }).prepare = originalPrepare;
  }
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(captured.length, 1, '列表查询恰 1 条语句（无 N+1）');
  const { sql, args } = captured[0];
  assert.ok(sql.includes('EXISTS'), '使用 EXISTS 子查询');
  assert.ok(sql.includes('deleted_at IS NULL'));
  assert.ok(sql.includes("LIKE ? ESCAPE '\\'"));
  assert.equal(sql.includes("' OR 1=1 --"), false, 'q 不拼进 SQL 文本');
  assert.ok(
    args.some((arg) => String(arg).includes("' OR 1=1 --")),
    'q 仅作为绑定参数',
  );
  const plan = originalPrepare(`EXPLAIN QUERY PLAN ${sql}`).all(
    ...(args as Array<string | number | null>),
  ) as Array<{
    detail?: string;
  }>;
  const detail = plan.map((row) => String(row.detail ?? '')).join('\n');
  assert.ok(
    detail.includes('idx_ai_workbench_messages_conversation'),
    `消息定位应走 (conversation_id, id) 索引：\n${detail}`,
  );
});

test('AC-15/AC-16：会话列表限流每 subject 每分钟 60 次（第 61 次 429）', async (t) => {
  const pat = await createPatContext(t);
  for (let index = 0; index < 60; index += 1) {
    const res = await list(pat, '');
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次应放行`);
  }
  const sixtyFirst = await list(pat, '');
  assert.equal(sixtyFirst.statusCode, 429, sixtyFirst.body);
});
