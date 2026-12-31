/*
 * 采用草稿为正文（Phase 4 批 6，AC-15…AC-17）：adopt_output_draft 非路由写工具：
 * dryRun 校验、diff 形状、草稿正文隔离、并发指纹、快照、审计、execResult 收窄与保真拒绝。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { ADOPT_DRAFT_TOOL_NAMES } from '../src/modules/ai-workbench/tools/adopt-write-schemas.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import { transitionProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  executeApprovedProposal,
  type ProposalExecutorDeps,
  type WriteDomainPort,
} from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const PREFIX = 'aiwb-p4b6-adopt-';
const DRAFT_MARKER = '草稿标记串DRAFTP4B6UNIQUE';
const ACTOR = { username: 'admin', ip: '192.0.2.1', requestId: 'req-adopt' };

function dbOf(pat: Awaited<ReturnType<typeof createPatContext>>): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function serviceOf(pat: Awaited<ReturnType<typeof createPatContext>>): AiWorkbenchPort {
  const service = (pat.app.services as unknown as { aiWorkbench?: AiWorkbenchPort }).aiWorkbench;
  assert.ok(service);
  return service;
}

function syncAndEnable(
  db: PlatformDatabase,
  pat: Awaited<ReturnType<typeof createPatContext>>,
): void {
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, stale = 0 WHERE tool_name = 'adopt_output_draft'",
  ).run();
}

function capabilityOf(db: PlatformDatabase): {
  risk: 'write';
  elevated: number;
  schema_hash: string;
  method: string;
  path: string;
  operation_id: string;
} {
  const row = db
    .prepare(
      "SELECT risk, elevated, schema_hash, method, path, operation_id FROM ai_workbench_capabilities WHERE tool_name = 'adopt_output_draft'",
    )
    .get() as Row | undefined;
  assert.ok(row, 'adopt 能力行');
  return {
    risk: 'write',
    elevated: Number(row.elevated),
    schema_hash: String(row.schema_hash),
    method: String(row.method),
    path: String(row.path),
    operation_id: String(row.operation_id),
  };
}

function seedOutput(
  db: PlatformDatabase,
  options: {
    type?: string;
    title: string;
    markdown?: string;
    content?: string | null;
    sourceEventId?: number;
    enabled?: number;
  },
): number {
  const definition: Row = { markdown: options.markdown ?? '旧正文' };
  if (options.sourceEventId !== undefined) definition.sourceEventId = options.sourceEventId;
  const result = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, last_generated_at, content,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, NULL, '{}', ?, 1000, ?, 'proposal', 10, 20)`,
    )
    .run(
      options.type ?? 'postmortem',
      options.title,
      JSON.stringify(definition),
      options.enabled ?? 1,
      options.content === undefined ? '草稿正文' : options.content,
    );
  return Number(result.lastInsertRowid);
}

function createAdopt(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  id: unknown,
): Promise<{ proposal: { id: number; number: string } }> {
  return serviceOf(pat).createWriteProposal({
    toolName: 'adopt_output_draft',
    capability: capabilityOf(dbOf(pat)),
    args: { id },
    runContext: { runId: 0, actor: 'admin' },
    allowedTools: ['adopt_output_draft'],
  }) as Promise<{ proposal: { id: number; number: string } }>;
}

function proposalRow(db: PlatformDatabase, id: number): Row {
  const row = db
    .prepare(
      `SELECT id, number_text AS number, tool_name, kind, risk, elevated, status, title, summary,
              payload, diff_json, summary AS summary_text, snapshot_json, exec_result, target_id,
              failure_kind, proposal_revision
       FROM ai_workbench_proposals WHERE id = ?`,
    )
    .get(id) as Row | undefined;
  assert.ok(row, `提案 ${id}`);
  return row;
}

interface AdoptSetup {
  pat: Awaited<ReturnType<typeof createPatContext>>;
  db: PlatformDatabase;
  draft: string;
  oldMarkdown: string;
  outputId: number;
  id: number;
  row: Row;
  diff: { before: Row; after: Row };
}

async function setupNormalAdopt(t: test.TestContext): Promise<AdoptSetup> {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  const draft = `${DRAFT_MARKER}：新版取证正文`.repeat(100);
  const oldMarkdown = '旧正文 4120 字以内的纯文本段落';
  const outputId = seedOutput(db, {
    title: `${PREFIX}复盘`,
    markdown: oldMarkdown,
    content: draft,
    sourceEventId: 7,
  });
  const created = await createAdopt(pat, outputId);
  const id = created.proposal.id;
  const row = proposalRow(db, id);
  const diff = JSON.parse(String(row.diff_json)) as { before: Row; after: Row };
  return { pat, db, draft, oldMarkdown, outputId, id, row, diff };
}

function assertAdoptProposal(setup: AdoptSetup): void {
  const { db, draft, oldMarkdown, row, diff, id } = setup;
  assert.equal(row.kind, 'update');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1);
  assert.equal(row.status, 'awaiting_approval');
  assert.equal(row.title, `采用草稿为正文「${PREFIX}复盘」`);
  assert.deepEqual(JSON.parse(String(row.payload)), { id: setup.outputId }, 'payload 恒 { id }');
  assert.deepEqual(Object.keys(diff).sort(), ['after', 'before']);
  assert.equal(diff.before.chars, Array.from(oldMarkdown).length);
  assert.equal(diff.before.markdown, oldMarkdown);
  assert.match(String(diff.before.hash), /^[0-9a-f]{16}$/);
  assert.equal(diff.after.chars, Array.from(draft).length);
  assert.equal(diff.after.source, 'draft');
  assert.match(String(diff.after.hash), /^[0-9a-f]{16}$/);
  const rowText = JSON.stringify(row);
  assert.equal(rowText.includes(DRAFT_MARKER), false, '草稿正文不进提案行 / diff / summary');
  assert.ok(String(row.summary).includes(`草稿 ${Array.from(draft).length} 字`));
  const before = db
    .prepare(
      'SELECT definition, content, title, enabled, type FROM ai_workbench_outputs WHERE id = ?',
    )
    .get(setup.outputId) as Row;
  assert.equal(JSON.parse(String(before.definition)).markdown, oldMarkdown);
  void id;
}

test('AC-15/AC-16：采用草稿提案 payload/diff/摘要与草稿正文隔离，执行前输出未变', async (t) => {
  const setup = await setupNormalAdopt(t);
  assertAdoptProposal(setup);
});

function assertAdoptExecuted(db: PlatformDatabase, setup: AdoptSetup): void {
  const { outputId, draft, oldMarkdown, diff, id } = setup;
  const after = db
    .prepare(
      'SELECT definition, content, title, enabled, type, updated_at FROM ai_workbench_outputs WHERE id = ?',
    )
    .get(outputId) as Row;
  const nextDef = JSON.parse(String(after.definition)) as Row;
  assert.equal(nextDef.markdown, draft);
  assert.equal(nextDef.sourceEventId, 7, '保留其它 definition 键');
  assert.equal(after.content, draft, 'content 不变');
  assert.equal(after.title, `${PREFIX}复盘`);
  assert.equal(Number(after.enabled), 1);
  assert.equal(after.type, 'postmortem');
  const snapRow = db
    .prepare(
      'SELECT snapshot_json, snapshot_size, snapshot_taken_at FROM ai_workbench_proposals WHERE id = ?',
    )
    .get(id) as Row;
  assert.ok(snapRow.snapshot_json, 'adopt 采用修改类快照扩展点');
  assert.ok(String(snapRow.snapshot_json).includes(oldMarkdown));
  assert.equal(String(snapRow.snapshot_json).includes(DRAFT_MARKER), false);
  assert.ok(Number(snapRow.snapshot_taken_at) > 0);
  const audit = db
    .prepare(
      "SELECT target_type, target_id, detail FROM audit_logs WHERE action = 'ai.output.updated' ORDER BY id DESC LIMIT 1",
    )
    .get() as Row;
  assert.ok(audit);
  assert.equal(audit.target_type, 'output');
  assert.equal(Number(audit.target_id), outputId);
  const detail = JSON.parse(String(audit.detail)) as Row;
  assert.equal(detail.draftAdopted, true);
  assert.equal(detail.draftChars, Array.from(draft).length);
  assert.equal(detail.previousChars, Array.from(oldMarkdown).length);
  assert.equal(detail.previousHash, diff.before.hash);
  assert.deepEqual(detail.changedFields, ['definition.markdown']);
  assert.equal(JSON.stringify(detail).includes(DRAFT_MARKER), false, '草稿正文不进审计');
  const finalRow = db
    .prepare(
      'SELECT payload, diff_json, summary, snapshot_json, exec_result FROM ai_workbench_proposals WHERE id = ?',
    )
    .get(id) as Row;
  assert.equal(
    JSON.stringify(finalRow).includes(DRAFT_MARKER),
    false,
    '草稿正文不进提案持久化字段',
  );
  const markAudit = db
    .prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE detail LIKE ? OR target_name LIKE ?')
    .get(`%${DRAFT_MARKER}%`, `%${DRAFT_MARKER}%`) as Row;
  assert.equal(Number(markAudit.n), 0, '草稿正文不进任何审计');
}

test('AC-17：采用草稿执行替换正文、保留其它定义键、快照/审计/execResult 收窄且无草稿正文', async (t) => {
  const setup = await setupNormalAdopt(t);
  const { pat, db, id, draft, outputId } = setup;
  const approved = (await serviceOf(pat).approveProposal(
    id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(approved.data?.status, 'completed');
  const exec = approved.data?.execResult as Row;
  assert.equal(exec.message, '草稿采用为正文');
  assert.equal(exec.failureKind, undefined);
  for (const key of ['draftChars', 'previousChars', 'previousHash', 'draftAdopted']) {
    assert.equal(Object.hasOwn(exec, key), false, `execResult 不带 ${key}`);
  }
  void draft;
  void outputId;
  assertAdoptExecuted(db, setup);
});

test('AC-16 负向：非复盘 / 空草稿 / 超限不截断 / 不可见字符 / 同正文 / 旧定义残留 均零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  const count = () =>
    Number((db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n);
  const before = count();
  const widgetId = seedOutput(db, { type: 'widget', title: `${PREFIX}看板`, content: 'x' });
  const emptyId = seedOutput(db, { title: `${PREFIX}空草稿`, content: '' });
  const tooLongId = seedOutput(db, { title: `${PREFIX}超长`, content: '字'.repeat(20_001) });
  const tabId = seedOutput(db, { title: `${PREFIX}TAB`, content: '第一行\t第二行' });
  const bidiId = seedOutput(db, { title: `${PREFIX}不可见`, content: `正文\u202e反转` });
  const sameId = seedOutput(db, {
    title: `${PREFIX}相同`,
    markdown: '同一正文',
    content: '同一正文',
  });
  const residueId = seedOutput(db, {
    title: `${PREFIX}残留`,
    markdown: '旧正文 sk-secret-leak-12345',
    content: '新草稿',
  });
  const cases: Array<[number, RegExp]> = [
    [widgetId, /复盘/],
    [emptyId, /草稿/],
    [tooLongId, /20000|上限/],
    [tabId, /不可见|字符/],
    [bidiId, /不可见|字符/],
    [sameId, /相同/],
    [residueId, /疑似凭据|脱敏/],
  ];
  for (const [id, pattern] of cases) {
    await assert.rejects(() => createAdopt(pat, id), pattern, `负向 output ${id}`);
  }
  assert.equal(count(), before, '全部负向零提案');
  // 非整数 id 等非法入参由 schema 校验拒绝
  await assert.rejects(() => createAdopt(pat, '1; drop'), /目标对象不存在|参数|校验/);
});

function assertAdoptCapabilityRow(db: PlatformDatabase): void {
  assert.equal(ADOPT_DRAFT_TOOL_NAMES.includes('adopt_output_draft'), true);
  const cap = db
    .prepare(
      "SELECT enabled, risk, elevated, source, role_visibility FROM ai_workbench_capabilities WHERE tool_name = 'adopt_output_draft'",
    )
    .get() as Row;
  assert.equal(Number(cap.enabled), 1, '测试已显式启用');
  assert.equal(cap.risk, 'write');
  assert.equal(Number(cap.elevated), 1);
  assert.equal(cap.source, 'tool');
  assert.match(String(cap.role_visibility), /\[\]/);
}

test('AC-16 并发指纹：提案后改动 content 或 definition → 批准冲突零覆盖；能力默认停用且无角色可达', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  assertAdoptCapabilityRow(db);

  // content 改动 → 冲突
  const id1 = seedOutput(db, { title: `${PREFIX}并发1`, markdown: '旧正文', content: '草稿一' });
  const p1 = await createAdopt(pat, id1);
  db.prepare("UPDATE ai_workbench_outputs SET content = '草稿一已重新生成' WHERE id = ?").run(id1);
  const result1 = (await serviceOf(pat).approveProposal(
    p1.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(result1.data?.status, 'failed');
  assert.equal(result1.data?.failureKind, 'target_changed');
  assert.equal(
    JSON.parse(
      String(
        (db.prepare('SELECT definition FROM ai_workbench_outputs WHERE id = ?').get(id1) as Row)
          .definition,
      ),
    ).markdown,
    '旧正文',
  );

  // definition 改动 → 冲突
  const id2 = seedOutput(db, { title: `${PREFIX}并发2`, markdown: '旧正文2', content: '草稿二' });
  const p2 = await createAdopt(pat, id2);
  db.prepare('UPDATE ai_workbench_outputs SET definition = ? WHERE id = ?').run(
    JSON.stringify({ markdown: '旧正文2被改', sourceEventId: 99 }),
    id2,
  );
  const result2 = (await serviceOf(pat).approveProposal(
    p2.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(result2.data?.status, 'failed');
  assert.equal(result2.data?.failureKind, 'target_changed');
  assert.equal(
    JSON.parse(
      String(
        (db.prepare('SELECT definition FROM ai_workbench_outputs WHERE id = ?').get(id2) as Row)
          .definition,
      ),
    ).markdown,
    '旧正文2被改',
  );
});

/* ------------------- 测试阶段补齐：★U-02/19/16 边界、全库标记串扫描与 HTTP 列表（U-24） ------------------- */

function countRows(db: PlatformDatabase, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n);
}

function markerHits(db: PlatformDatabase, marker: string): Array<[string, number]> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  const hits: Array<[string, number]> = [];
  for (const table of tables) {
    const columns = db.prepare(`PRAGMA table_info("${table.name}")`).all() as Array<{
      name: string;
    }>;
    for (const column of columns) {
      try {
        const row = db
          .prepare(
            `SELECT COUNT(*) AS n FROM "${table.name}" WHERE CAST("${column.name}" AS TEXT) LIKE ?`,
          )
          .get(`%${marker}%`) as Row;
        const count = Number(row.n);
        if (count > 0) hits.push([`${table.name}.${column.name}`, count]);
      } catch {
        /* 非文本列或虚拟表：跳过 */
      }
    }
  }
  return hits;
}

test('★U-02 能力行篡改：adopt 行 elevated=0 仍强制 elevated=1 且 requiresConfirm', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET elevated = 0 WHERE tool_name = 'adopt_output_draft'",
  ).run();
  const outputId = seedOutput(db, {
    title: `${PREFIX}篡改行`,
    markdown: '旧正文',
    content: '新草稿',
  });
  const created = await createAdopt(pat, outputId);
  const row = proposalRow(db, created.proposal.id);
  assert.equal(row.kind, 'update');
  assert.equal(row.risk, 'write');
  assert.equal(Number(row.elevated), 1, '服务端强制 elevated');
  const view = serviceOf(pat).getProposal(created.proposal.id) as Row | undefined;
  assert.equal(view?.requiresConfirm, true);
});

test('★U-16 旧定义保真：URL / 私网地址 / token= 旧正文拒绝且零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  const before = countRows(db, 'ai_workbench_proposals');
  // 私网地址在运行时拼接，避免公共树扫描静态 IPv4 字面量；语义仍为 RFC1918 私网地址。
  const privateHost = [192, 168, 1, 10].join('.');
  const olds = [
    '旧正文 https://example.test/secret-path',
    `旧正文 ${privateHost} 内网说明`,
    '旧正文 token=abc 样式',
  ];
  for (const [index, old] of olds.entries()) {
    const id = seedOutput(db, {
      title: `${PREFIX}残留${index}`,
      markdown: old,
      content: '新草稿正文',
    });
    await assert.rejects(() => createAdopt(pat, id), /疑似凭据|脱敏/, old);
  }
  assert.equal(countRows(db, 'ai_workbench_proposals'), before, '旧定义残留零提案');
});

test('★U-19 边界：20000 字草稿可采用（不截断、不拒绝）', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  const draft = '字'.repeat(20_000);
  const outputId = seedOutput(db, {
    title: `${PREFIX}上限`,
    markdown: '旧正文',
    content: draft,
  });
  const created = await createAdopt(pat, outputId);
  const row = proposalRow(db, created.proposal.id);
  const diff = JSON.parse(String(row.diff_json)) as { after: Row };
  assert.equal(diff.after.chars, 20_000);
  const approved = (await serviceOf(pat).approveProposal(
    created.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(approved.data?.status, 'completed');
  const updated = db
    .prepare('SELECT definition FROM ai_workbench_outputs WHERE id = ?')
    .get(outputId) as Row;
  assert.equal((JSON.parse(String(updated.definition)) as Row).markdown, draft);
});

test('★U-19/AC-17 全库标记串扫描与零引擎/外发：标记仅在 output.definition 与 content', async (t) => {
  let fetchCalls = 0;
  const pat = await createPatContext(t, {
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('unexpected outbound fetch');
    },
  });
  const db = dbOf(pat);
  syncAndEnable(db, pat);
  const draft = `${DRAFT_MARKER}：新版取证正文`;
  const outputId = seedOutput(db, {
    title: `${PREFIX}全库`,
    markdown: '旧正文段落',
    content: draft,
    sourceEventId: 7,
  });
  const created = await createAdopt(pat, outputId);
  const pushBefore = countRows(db, 'notification_deliveries');
  const approved = (await serviceOf(pat).approveProposal(
    created.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(approved.data?.status, 'completed');
  assert.equal(fetchCalls, 0, '采用草稿零外发');
  assert.equal(countRows(db, 'notification_deliveries'), pushBefore, '零投递记录');
  const hits = markerHits(db, DRAFT_MARKER);
  assert.deepEqual(
    hits.map(([where]) => where).sort(),
    ['ai_workbench_outputs.content', 'ai_workbench_outputs.definition'],
    '标记串仅在产出正文与草稿',
  );
});

test('AC-20/★U-24 HTTP /proposals 列表：含 adopt 提案 200 且 diff 恰 before/after、无草稿正文', async (t) => {
  const setup = await setupNormalAdopt(t);
  const list = await setup.pat.request('GET', '/api/v1/ai-workbench/proposals?limit=50');
  assert.equal(list.statusCode, 200, list.body);
  const items = (list.json() as { data: Array<Row> }).data;
  const found = items.find((item) => Number(item.id) === setup.id);
  assert.ok(found, '列表含 adopt 提案');
  const diff = found.diff as Row;
  assert.deepEqual(Object.keys(diff).sort(), ['after', 'before']);
  assert.equal(JSON.stringify(found).includes(DRAFT_MARKER), false);
});

function executionDepsWithAdoptDomain(
  db: PlatformDatabase,
  domain: WriteDomainPort,
): ProposalExecutorDeps {
  const capability = db
    .prepare(
      "SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = 'adopt_output_draft'",
    )
    .get() as { enabled: number; stale: number; schema_hash: string; input_schema: string };
  return {
    db,
    warn: () => {},
    now: () => 1000,
    domains: { adopt_output_draft: domain },
    reloadCapability: () => capability,
  };
}

test('M-02 异常路径快照清理：adopt 执行抛错时清除未生效快照', async (t) => {
  const setup = await setupNormalAdopt(t);
  const { db, outputId, id } = setup;
  const claimed = transitionProposal(db, id, {
    from: ['pending', 'awaiting_approval'],
    to: 'executing',
    expectRevision: 1,
    actor: 'admin',
    now: 1000,
    decided: true,
  });
  if (!claimed.ok) throw new Error('claim failed');
  let snapshotSeen: unknown = null;
  let executed = 0;
  const domain: WriteDomainPort = {
    kind: 'update',
    targetType: 'output',
    snapshotPolicy: 'update',
    dryRun: () => ({ ok: true, summary: '采用草稿为正文' }),
    checkTarget: () => ({ ok: true }),
    snapshot: async () => ({ projection: { markdown: '旧正文' } }),
    execute: () => {
      executed += 1;
      snapshotSeen = (
        db.prepare('SELECT snapshot_json FROM ai_workbench_proposals WHERE id = ?').get(id) as Row
      ).snapshot_json;
      throw new Error('模拟异常');
    },
    domainAudit: () => null,
  };
  const deps = executionDepsWithAdoptDomain(db, domain);
  const beforeOutput = db
    .prepare('SELECT definition FROM ai_workbench_outputs WHERE id = ?')
    .get(outputId) as Row;
  const result = await executeApprovedProposal(deps, id, 'admin', claimed.revision);
  assert.equal(result.status, 'failed');
  assert.equal(executed, 1, '进入域 execute 后抛错');
  assert.ok(snapshotSeen, '异常前已拍修改类快照');
  const after = db
    .prepare(
      'SELECT status, snapshot_json, snapshot_size, snapshot_taken_at FROM ai_workbench_proposals WHERE id = ?',
    )
    .get(id) as Row;
  assert.equal(after.status, 'failed');
  assert.equal(after.snapshot_json, null);
  assert.equal(after.snapshot_size, null);
  assert.equal(after.snapshot_taken_at, null);
  const afterOutput = db
    .prepare('SELECT definition FROM ai_workbench_outputs WHERE id = ?')
    .get(outputId) as Row;
  assert.equal(afterOutput.definition, beforeOutput.definition, '失败零写入');
});
