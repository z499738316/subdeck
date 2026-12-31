/*
 * 会话导出（AC-18 / AC-19，Phase 4 批 5）：
 * - 正常路径：响应头、文档结构、围栏长度、两次一致、成功审计、零业务写入；
 * - 安全红线：清洗顺序（先删不可见字符）、零宽拆分还原、任意 scheme / data: / 受保护链接 /
 *   IPv4 / 路径 / 凭据样式、围栏外动态串中和、跨字段复扫失败关闭、1 MiB 413、404 同文案、
 *   PAT 403、失败不审计。
 * 临时 DATA_DIR（aiwb-p4b5- 前缀）用后清理；正文不输出真实凭据。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { VERSION } from '../src/infra/config.js';
import {
  CONVERSATION_EXPORT_AUDIT_ACTION,
  buildConversationExportDocument,
  exportConversation,
} from '../src/modules/ai-workbench/export/conversation-export.js';
import { createPatContext, patAuth } from './helpers/pat-app.ts';
import {
  cleanExportText,
  cleanFeedbackField,
  isExportInvisibleCodePoint,
} from '../src/modules/ai-workbench/export/export-clean.js';
import { isInvisibleCodePoint } from '../src/shared/version-redaction.js';
import type { PlatformDatabase } from '../src/types/db.js';

type AuditEntry = Record<string, unknown>;

function makeDb(t: { after(fn: () => unknown): unknown }): {
  db: PlatformDatabase;
  audit: AuditEntry[];
  warn: string[];
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b5-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const audit: AuditEntry[] = [];
  const warn: string[] = [];
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, audit, warn };
}

const NOW = Date.UTC(2026, 11, 30, 2, 0, 0);

function insertConversation(db: PlatformDatabase, title: string, createdAt = NOW - 60_000): number {
  const info = db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, status, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(title, 'active', createdAt, createdAt, createdAt);
  return Number(info.lastInsertRowid);
}

function insertRun(
  db: PlatformDatabase,
  input: {
    conversationId: number | null;
    agentId?: number | null;
    reason?: 'auto' | 'specified';
    status?: string;
    model?: string;
  },
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model, created_at)
       VALUES (?, 'conversation', ?, ?, ?, '输入', '标题', ?, ?)`,
    )
    .run(
      input.conversationId,
      input.agentId ?? null,
      input.reason ?? 'auto',
      input.status ?? 'completed',
      input.model ?? 'unit-model',
      NOW - 50_000,
    );
  return Number(info.lastInsertRowid);
}

function insertMessage(
  db: PlatformDatabase,
  conversationId: number,
  role: 'user' | 'assistant' | 'clarification' | 'system_note',
  content: string,
  options: { runId?: number | null; meta?: string | null; createdAt?: number } = {},
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_messages
         (conversation_id, run_id, role, content, meta, interrupted, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(
      conversationId,
      options.runId ?? null,
      role,
      content,
      options.meta ?? null,
      options.createdAt ?? NOW - 40_000,
    );
  return Number(info.lastInsertRowid);
}

function agentIdOf(db: PlatformDatabase, name: string): number {
  const row = db.prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get(name) as
    { id: number } | undefined;
  assert.ok(row, `角色 ${name} 存在`);
  return Number(row.id);
}

function snapshotTables(db: PlatformDatabase): string {
  const tables = [
    'ai_workbench_conversations',
    'ai_workbench_messages',
    'ai_workbench_runs',
    'ai_workbench_agents',
    'ai_workbench_capabilities',
  ];
  return JSON.stringify(
    tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()),
  );
}

function assertExportDocumentShape(doc: string, convId: number, runId: number): void {
  assert.ok(doc.startsWith(`# 对话 #${convId}：订阅 403 排查\n`));
  assert.ok(doc.includes(`- 创建时间：${new Date(NOW - 60_000).toISOString()}`));
  assert.ok(doc.includes(`- 导出时间：${new Date(NOW).toISOString()}`));
  assert.ok(doc.includes('- 消息数：4'));
  assert.ok(doc.includes(`- 文档版本：${VERSION}`));
  assert.ok(doc.includes('## 1. 用户 · '));
  assert.ok(doc.includes('## 2. 助手 · '));
  assert.ok(doc.includes('## 3. 澄清 · '));
  assert.ok(doc.includes('## 4. 系统提示 · '));
  assert.ok(
    doc.includes(`- 运行 #${runId} · 自动 · 值班诊断员 · 完成 · 模型：unit-model`),
    '助手运行摘要行',
  );
  assert.ok(doc.includes('- 候选：聚合 A'), '澄清候选名');
  assert.ok(
    doc.includes('`text\n结论：规则引用了不存在的来源。\n`'),
    '围栏长度 = 最长反引号串 0 + 1',
  );
  assert.equal(doc.includes('diagnosis'), false, '不导出诊断 meta');
  assert.equal(doc.includes('"feedback"'), false, '不导出反馈');
  assert.equal(doc.includes('反馈'), false, '不导出反馈');
}

test('AC-18：导出文档结构固定、围栏长度正确、两次一致、成功写审计且零业务写入', (t) => {
  const { db, audit, warn } = makeDb(t);
  const convId = insertConversation(db, '订阅 403 排查');
  const agentId = agentIdOf(db, '值班诊断员');
  const runId = insertRun(db, { conversationId: convId, agentId, status: 'completed' });
  insertMessage(db, convId, 'user', '昨晚起订阅返回 403，帮我查原因', { createdAt: NOW - 40_000 });
  insertMessage(db, convId, 'assistant', '结论：规则引用了不存在的来源。', {
    runId,
    meta: JSON.stringify({ diagnosis: { conclusion: 'x' }, feedback: { rating: 'up', at: 1 } }),
    createdAt: NOW - 30_000,
  });
  insertMessage(db, convId, 'clarification', '请选择对象', {
    meta: JSON.stringify({
      open: true,
      candidates: [{ type: 'aggregate', id: '1', name: '聚合 A' }],
    }),
    createdAt: NOW - 20_000,
  });
  insertMessage(db, convId, 'system_note', '系统提示内容', { createdAt: NOW - 10_000 });

  const before = snapshotTables(db);
  const first = buildConversationExportDocument(db, convId, NOW);
  assert.ok(first);
  const second = buildConversationExportDocument(db, convId, NOW);
  assert.equal(first?.body, second?.body, '同一导出时间两次逐字一致');
  const doc = first?.body ?? '';

  assertExportDocumentShape(doc, convId, runId);

  const result = exportConversation(
    db,
    convId,
    { username: 'admin' },
    {
      audit: { write: (entry) => audit.push(entry as AuditEntry) },
      warn: (message) => warn.push(message),
      now: () => NOW,
    },
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.filename, `subdeck-conversation-${convId}-20261230.md`);
    assert.equal(result.bytes, Buffer.byteLength(result.body, 'utf8'));
  }
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, CONVERSATION_EXPORT_AUDIT_ACTION);
  assert.equal(audit[0].targetType, 'ai_conversation');
  assert.equal(audit[0].targetName, `会话 #${convId}`);
  assert.deepEqual(audit[0].detail, { messageCount: 4, bytes: result.ok ? result.bytes : -1 });
  assert.equal(warn.length, 0);
  const after = snapshotTables(db);
  const stripAudit = (text: string) => text;
  assert.equal(stripAudit(after), before, '除审计外业务表零变化');
});

test('AC-18：围栏外动态串单行化并中和结构字符；围栏长度 = 正文最长反引号串 + 1', (t) => {
  const { db } = makeDb(t);
  const convId = insertConversation(db, '标题<b>带换行\n# 伪造标题', NOW - 60_000);
  const agentId = agentIdOf(db, '值班诊断员');
  const runId = insertRun(db, {
    conversationId: convId,
    agentId,
    status: 'completed',
    model: '<img onerror=x>',
  });
  insertMessage(db, convId, 'assistant', '正文含 ``` 三连与 ```` 四连', {
    runId,
    meta: JSON.stringify({
      open: true,
      candidates: [{ type: 'aggregate', id: '1', name: '不应导出的助手候选' }],
    }),
  });
  insertMessage(db, convId, 'clarification', '澄清', {
    meta: JSON.stringify({
      candidates: [
        { type: 'aggregate', id: '2', name: '候选`名<script>' },
        { type: 'aggregate', id: '3', name: '```' },
      ],
    }),
  });
  const built = buildConversationExportDocument(db, convId, NOW);
  assert.ok(built);
  const doc = built.body;
  const firstLine = doc.split('\n')[0];
  assert.equal(firstLine, `# 对话 #${convId}：标题＜b＞带换行 ＃ 伪造标题`);
  assert.ok(doc.includes('- 运行 #') && doc.includes('模型：＜img onerror=x＞'));
  assert.ok(
    doc.includes('- 候选：候选名＜script＞、（空）'),
    '候选名删除反引号 / 中和尖括号 / 空输出（空）',
  );
  assert.equal(doc.includes('不应导出的助手候选'), false, '助手消息的候选不导出');
  // 正文最长反引号串为 4 → 围栏长度 5。
  assert.ok(doc.includes('`````text\n正文含 ``` 三连与 ```` 四连\n`````'));
});

test('AC-19：清洗链先删不可见字符再替换（零宽拆分还原）；凭据 / 链接 / 路径 / 控制字符全部归零', (t) => {
  const { db } = makeDb(t);
  const convId = insertConversation(db, '安全红线');
  const samples: Array<[string, string]> = [
    ['sk-abcDefGhIjKlMnOpQrSt', '••••'],
    ['Bearer secret-token-123', '••••'],
    ['token=abc123def', '••••'],
    [
      [
        '-----BEGIN RSA',
        'PRIVATE KEY-----',
        'MIIEowIBAAKCAQEA',
        '-----END RSA',
        'PRIVATE KEY-----',
      ].join(' '),
      '••••',
    ],
    ['https://example.com/path?token=xyz', '[链接已脱敏]'],
    ['vmess://abc123', '[链接已脱敏]'],
    ['vless://abc', '[链接已脱敏]'],
    ['trojan://abc', '[链接已脱敏]'],
    ['ss://abc', '[链接已脱敏]'],
    ['hysteria2://abc', '[链接已脱敏]'],
    ['data:text/html;base64,PHNjcmlwdD4=', '[链接已脱敏]'],
    ['/s/xxxxxxxx', '/s/[已脱敏]'],
    ['/i/xxxx', '/i/[已脱敏]'],
    ['/ai/slug', '/ai/[已脱敏]'],
    ['pat_abc123', '[已脱敏]'],
    ['spt_abc123', '[已脱敏]'],
    ['hk_abc123', '[已脱敏]'],
    ['203.0.113.10', '[IP已脱敏]'],
    [['', 'srv', 'app', 'id_rsa'].join('/'), '[路径]'],
    [['C:', 'Users', 'admin', 'key.txt'].join(String.fromCharCode(92)), '[路径]'],
    ['ht\u200Btps://x', '[链接已脱敏]'],
    ['172.16.\u200B200.4', '[IP已脱敏]'],
    ['/ro\u200Bot/.ssh', '[路径]'],
    ['Bear\u200Ber abc', '••••'],
  ];
  const content = samples.map(([raw]) => raw).join('\n');
  insertMessage(db, convId, 'user', content);
  const built = buildConversationExportDocument(db, convId, NOW);
  assert.ok(built);
  const doc = built.body;
  for (const [raw, placeholder] of samples) {
    assert.equal(doc.includes(raw), false, `原值不得出现在导出文件中：${raw.slice(0, 12)}`);
    assert.ok(doc.includes(placeholder), `占位：${placeholder}`);
  }
  // 控制字符 / 不可见字符删除，CRLF → LF，U+2028 归一为换行，换行与制表保留。
  const conv2 = insertConversation(db, '控制字符');
  insertMessage(db, conv2, 'user', 'a\r\nb\u0000c\u202Ed\u0085e\u2060f\u2028g\th');
  const built2 = buildConversationExportDocument(db, conv2, NOW);
  const doc2 = built2?.body ?? '';
  assert.ok(doc2.includes('a\nbcd') || doc2.includes('a\nbc'), doc2);
  assert.equal(doc2.includes('\u0000'), false);
  assert.equal(/[\u202E\u0085\u2060]/.test(doc2), false);
  assert.ok(doc2.includes('g\th'), '制表保留');
  assert.ok(doc2.includes('f\ng'), 'U+2028 归一为换行');
});

test('AC-19：跨字段复扫失败关闭（422 export_blocked，不产出半截文件，不写审计）', (t) => {
  const { db, audit } = makeDb(t);
  // 标题字段以敏感键标签结尾，紧邻下一行元信息列表项 → 整份复扫判定残留（失败关闭）。
  const convId = insertConversation(db, 'secret:');
  insertMessage(db, convId, 'user', '你好');
  const result = exportConversation(
    db,
    convId,
    { username: 'admin' },
    {
      audit: { write: (entry) => audit.push(entry as AuditEntry) },
      now: () => NOW,
    },
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 422);
    assert.equal(result.code, 'export_blocked');
    assert.equal(result.message, '导出内容未通过安全检查');
  }
  assert.equal(audit.length, 0, '拒绝不写审计');
});

test('AC-19：>1 MiB → 413 export_too_large 不截断；已删 / 不存在 → 404 同文案', (t) => {
  const { db, audit } = makeDb(t);
  const convId = insertConversation(db, '超大');
  insertMessage(db, convId, 'user', 'a'.repeat(1_100_000));
  const result = exportConversation(
    db,
    convId,
    { username: 'admin' },
    {
      audit: { write: (entry) => audit.push(entry as AuditEntry) },
      now: () => NOW,
    },
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 413);
    assert.equal(result.code, 'export_too_large');
    assert.equal(result.message, '会话内容超过导出上限（1 MiB）');
  }
  assert.equal(audit.length, 0);

  const deleted = insertConversation(db, '已删');
  db.prepare('UPDATE ai_workbench_conversations SET deleted_at = ? WHERE id = ?').run(NOW, deleted);
  const missing = exportConversation(db, deleted, { username: 'admin' }, { now: () => NOW });
  const absent = exportConversation(db, 99999, { username: 'admin' }, { now: () => NOW });
  assert.equal(missing.ok, false);
  assert.equal(absent.ok, false);
  if (!missing.ok && !absent.ok) {
    assert.equal(missing.status, 404);
    assert.equal(absent.status, 404);
    assert.equal(missing.message, '会话不存在');
    assert.equal(absent.message, '会话不存在');
  }
});

test('AC-18/AC-19 HTTP：响应头、附件文件名、no-store、PAT 403', async (t) => {
  const pat = await createPatContext(t);
  const insert = pat.db.prepare(
    'INSERT INTO ai_workbench_conversations (title, status, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?)',
  );
  const convId = Number(insert.run('HTTP 导出', 'active', NOW, NOW, NOW).lastInsertRowid);
  pat.db
    .prepare(
      "INSERT INTO ai_workbench_messages (conversation_id, role, content, created_at) VALUES (?, 'user', ?, ?)",
    )
    .run(convId, '你好 https://example.com/x 203.0.113.10', NOW);
  const res = await pat.request('GET', `/api/v1/ai-workbench/conversations/${convId}/export`);
  assert.equal(res.statusCode, 200, res.body);
  assert.match(String(res.headers['content-type']), /^text\/markdown; charset=utf-8/i);
  assert.match(
    String(res.headers['content-disposition']),
    new RegExp(`^attachment; filename="subdeck-conversation-${convId}-[0-9]{8}\\.md"$`),
  );
  assert.match(String(res.headers['cache-control']), /no-store/);
  assert.ok(res.body.startsWith(`# 对话 #${convId}：HTTP 导出`));
  assert.equal(res.body.includes('https://example.com/x'), false);
  assert.equal(res.body.includes('203.0.113.10'), false);
  assert.ok(res.body.includes('[链接已脱敏]'));
  assert.ok(res.body.includes('[IP已脱敏]'));

  const audit = pat.db
    .prepare("SELECT * FROM audit_logs WHERE action = 'ai.conversation.exported'")
    .all() as AuditEntry[];
  assert.equal(audit.length, 1);
  assert.equal(audit[0].target_name, `会话 #${convId}`);

  const token = await pat.createToken({ permission: 'readwrite' });
  const denied = await pat.inject('GET', `/api/v1/ai-workbench/conversations/${convId}/export`, {
    headers: patAuth(String(token.token)),
  });
  assert.equal(denied.statusCode, 403, denied.body);
  const missing = await pat.request('GET', '/api/v1/ai-workbench/conversations/99999/export');
  assert.equal(missing.statusCode, 404);
  const json = missing.json() as { error: { code: string; message: string } };
  assert.equal(json.error.code, 'not_found');
  assert.equal(json.error.message, '会话不存在');
});

const EXPORT_BYPASS_SAMPLES: Array<[string, string]> = [
  [`sk\uFE00-abcDefGhIjKlMnOpQrSt`, '••••'],
  [`sk\u{E0100}-xyzAbCdEfGhIjKlMnOp`, '••••'],
  [`ht\u2800tps://example.com/a`, '[链接已脱敏]'],
  [`https://ex\u034Fample.com/b`, '[链接已脱敏]'],
  [`https://ex\uFE0Fample.com/c`, '[链接已脱敏]'],
  [`https://ex\u{E01EF}ample.com/d`, '[链接已脱敏]'],
];

function assertExportInvisibleUnits(): void {
  for (const code of [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x2800, 0x034f]) {
    assert.equal(isExportInvisibleCodePoint(code), true, `导出集合含 U+${code.toString(16)}`);
  }
  for (const code of [0xfe00, 0xfe0f, 0xe0100, 0x2800, 0x034f]) {
    assert.equal(isInvisibleCodePoint(code), false, `共享集合不含 U+${code.toString(16)}`);
  }
  for (const [raw, placeholder] of EXPORT_BYPASS_SAMPLES) {
    assert.equal(cleanExportText(raw), placeholder, `清洗占位：${placeholder}`);
  }
  const credRaw = EXPORT_BYPASS_SAMPLES[0][0];
  const urlBraille = EXPORT_BYPASS_SAMPLES[2][0];
  assert.equal(cleanFeedbackField(credRaw), '••••');
  assert.equal(cleanFeedbackField(urlBraille), '[链接已脱敏]');
  assert.equal(cleanExportText('普通正文 123 😀'), '普通正文 123 😀');
  assert.equal(cleanExportText('a\tb\nc'), 'a\tb\nc');
}

function assertExportDocumentBypass(t: { after(fn: () => unknown): unknown }): void {
  const { db } = makeDb(t);
  const convId = insertConversation(db, '绕过变体');
  insertMessage(db, convId, 'user', EXPORT_BYPASS_SAMPLES.map(([raw]) => raw).join('\n'));
  const built = buildConversationExportDocument(db, convId, NOW);
  assert.ok(built);
  const doc = built.body;
  for (const [raw, placeholder] of EXPORT_BYPASS_SAMPLES) {
    assert.equal(doc.includes(raw), false, `原值不得出现：${raw.slice(0, 10)}`);
    assert.ok(doc.includes(placeholder), `占位：${placeholder}`);
  }
  const leaked = [...doc].some((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return (
      (code >= 0xfe00 && code <= 0xfe0f) ||
      (code >= 0xe0100 && code <= 0xe01ef) ||
      code === 0x2800 ||
      code === 0x034f
    );
  });
  assert.equal(leaked, false, '导出正文不得残留 variation selectors / U+2800 / U+034F');
}

async function assertExportHttpBypass(t: { after(fn: () => unknown): unknown }): Promise<void> {
  const pat = await createPatContext(t);
  const httpConv = Number(
    pat.db
      .prepare(
        'INSERT INTO ai_workbench_conversations (title, status, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run('HTTP 绕过变体', 'active', NOW, NOW, NOW).lastInsertRowid,
  );
  const credRaw = EXPORT_BYPASS_SAMPLES[0][0];
  const urlBraille = EXPORT_BYPASS_SAMPLES[2][0];
  pat.db
    .prepare(
      "INSERT INTO ai_workbench_messages (conversation_id, role, content, created_at) VALUES (?, 'user', ?, ?)",
    )
    .run(httpConv, [credRaw, urlBraille].join('\n'), NOW);
  const res = await pat.request('GET', `/api/v1/ai-workbench/conversations/${httpConv}/export`);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.body.includes(credRaw), false);
  assert.equal(res.body.includes(urlBraille), false);
  assert.equal(res.body.includes('sk-'), false);
  assert.equal(res.body.includes('https://example.com'), false);
  assert.ok(res.body.includes('••••'));
  assert.ok(res.body.includes('[链接已脱敏]'));
}

test('F10 #3：导出清洗剥除 variation selectors/U+2800/U+034F 等，不绕过凭据/URL 复扫', async (t) => {
  assertExportInvisibleUnits();
  assertExportDocumentBypass(t);
  await assertExportHttpBypass(t);
});
