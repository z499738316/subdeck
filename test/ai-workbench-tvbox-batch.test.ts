/*
 * TVBox 批量提案域集成测试（Phase 4 批 6，AC-01…AC-04）：
 * 真实 app + 真实写提案服务（临时 DATA_DIR，前缀 aiwb-p4b6-）；
 * 覆盖合并 / 删除 dryRun、保真整单拒绝、去重回退链、上限 / 删空 / 多仓、
 * diff 拍平与 HTTP 序列化、模型侧 toolFields、版本记录与警告、快照与 CAS。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import {
  buildVersionPayload,
  VERSION_PAYLOAD_VERSION,
  versionPayloadHash,
} from '../src/modules/b3b/resources/versions-service.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import { defaultNormalizeDeps } from '../src/modules/b3b/resources/import-preview.js';
import {
  tvboxMergeDomain,
  tvboxRemoveDomain,
} from '../src/modules/ai-workbench/proposals/domain-tvbox.js';
import { transitionProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  executeApprovedProposal,
  type ProposalExecutorDeps,
  type WriteDomainPort,
} from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const PREFIX = 'aiwb-p4b6-tvbox-';
const ACTOR = { username: 'admin', ip: '192.0.2.1', requestId: 'req-p4b6' };

function dbOf(pat: Awaited<ReturnType<typeof createPatContext>>): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function syncAndEnable(
  db: PlatformDatabase,
  pat: Awaited<ReturnType<typeof createPatContext>>,
  tools: string[],
): void {
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  const stmt = db.prepare(
    'UPDATE ai_workbench_capabilities SET enabled = 1, stale = 0 WHERE tool_name = ?',
  );
  for (const tool of tools) stmt.run(tool);
}

function seedTvboxResource(
  db: PlatformDatabase,
  options: { content: Record<string, unknown>; withVersion?: boolean; name?: string },
): number {
  const now = new Date().toISOString();
  const content = `${JSON.stringify(options.content, null, 2)}\n`;
  const result = db
    .prepare(
      `INSERT INTO resources
         (slug, name, kind, rule_type, description, content, enabled, revision,
          created_at, updated_at, source_url, ai_protocol, ai_base_url, ai_model,
          ai_model_type, ai_endpoints, ai_models, ai_type_config, ai_limits)
       VALUES (?, ?, 'tvbox_json', 'proxy', '', ?, 1, 3, ?, ?, '', '', '', '', '', '[]', '[]', '{}', '{}')`,
    )
    .run(
      `${PREFIX}${Math.random().toString(36).slice(2, 8)}`,
      options.name ?? `${PREFIX}单仓`,
      content,
      now,
      now,
    );
  const id = Number(result.lastInsertRowid);
  if (options.withVersion) {
    const payload = buildVersionPayload({ id, kind: 'tvbox_json', content });
    db.prepare(
      `INSERT INTO resource_versions
         (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
          summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, 1, ?, 'admin', 'manual', ?, ?, '{}', NULL, ?, NULL, 'cipher')`,
    ).run(id, now, content.length, versionPayloadHash(payload), VERSION_PAYLOAD_VERSION);
  }
  return id;
}

function capabilityOf(
  db: PlatformDatabase,
  tool: string,
): {
  risk: 'write' | 'delete';
  elevated: number;
  schema_hash: string;
  method: string;
  path: string;
  operation_id: string;
} {
  const row = db
    .prepare(
      'SELECT risk, elevated, schema_hash, method, path, operation_id FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get(tool) as Row | undefined;
  assert.ok(row, `能力行 ${tool}`);
  return {
    risk: row.risk === 'delete' ? 'delete' : 'write',
    elevated: Number(row.elevated),
    schema_hash: String(row.schema_hash),
    method: String(row.method),
    path: String(row.path),
    operation_id: String(row.operation_id),
  };
}

function serviceOf(pat: Awaited<ReturnType<typeof createPatContext>>): AiWorkbenchPort {
  const services = pat.app.services as unknown as { aiWorkbench: AiWorkbenchPort };
  assert.ok(services.aiWorkbench);
  return services.aiWorkbench;
}

function proposalRow(db: PlatformDatabase, id: number): Row {
  const row = db
    .prepare(
      `SELECT id, number_text AS number, tool_name, kind, risk, elevated, status, title, summary, payload,
              diff_json, origin, target_id, target_fingerprint, snapshot_json, exec_result,
              decided_by, failure_kind
       FROM ai_workbench_proposals WHERE id = ?`,
    )
    .get(id) as Row | undefined;
  assert.ok(row, `提案 ${id}`);
  return row;
}

function createTvboxProposal(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  tool: 'merge_tvbox_sites' | 'remove_tvbox_sites',
  args: Record<string, unknown>,
): Promise<{ proposal: { id: number; number: string } }> {
  return serviceOf(pat).createWriteProposal({
    toolName: tool,
    capability: capabilityOf(dbOf(pat), tool),
    args,
    runContext: { runId: 0, actor: 'admin' },
    allowedTools: [tool],
  }) as Promise<{ proposal: { id: number; number: string } }>;
}

async function approve(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  id: number,
): Promise<Row> {
  const row = proposalRow(dbOf(pat), id);
  const result = (await serviceOf(pat).approveProposal(
    id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.ok(result.data);
  assert.equal(Number(row.id), id);
  return result.data;
}

function mergeBody(ext: string): Record<string, unknown> {
  return {
    summary: '批量合并三个站点与一个直播源',
    sites: [
      {
        name: '新增星星影视',
        api: 'https://new.example.test/api',
        siteType: 3,
        alias: 'csp_new',
        ext,
        searchable: 1,
      },
      {
        alias: 'alias_a',
        name: '重复现有',
        api: 'https://a.example.test/api',
      },
      {
        alias: 'csp_new',
        name: '本次重复',
        api: 'https://new.example.test/api',
      },
    ],
    lives: [
      { name: '新增直播', link: 'https://live.example.test/new.m3u' },
      { name: '台1', link: 'https://live.example.test/1.m3u' },
    ],
  };
}

async function setupMergeScenario(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites', 'remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, {
    withVersion: true,
    content: {
      sites: [
        { key: 'alias_a', name: '已有甲', type: 1, api: 'https://a.example.test/api' },
        { key: 'alias_b', name: '已有乙', type: 3, api: 'https://b.example.test/api' },
      ],
      lives: [{ name: '台1', url: 'https://live.example.test/1.m3u' }],
    },
  });
  const ext = '{"a":"b","desc":"c".repeat(10)}';
  const created = await createTvboxProposal(pat, 'merge_tvbox_sites', {
    id: resourceId,
    expectedRevision: 3,
    body: mergeBody(ext),
  });
  return { pat, db, resourceId, ext, id: created.proposal.id };
}

function assertMergeProposal(row: Row, ext: string): void {
  assert.equal(row.kind, 'merge');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1);
  assert.equal(row.status, 'awaiting_approval');
  assert.match(String(row.title), /^合并站点到「/);
  const payload = JSON.parse(String(row.payload)) as Row;
  assert.deepEqual(Object.keys(payload).sort(), ['body', 'expectedRevision', 'id']);
  const diff = JSON.parse(String(row.diff_json)) as Row;
  assert.deepEqual(
    Object.keys(diff).sort(),
    ['addedLives', 'addedSites', 'after', 'before', 'skippedItems', 'skippedLives', 'skippedSites'],
    '合并 diff 恰 7 键',
  );
  assert.deepEqual(diff.before, { sites: 2, lives: 1 });
  assert.deepEqual(diff.after, { sites: 3, lives: 2 });
  const addedSites = diff.addedSites as Array<Row>;
  assert.equal(addedSites.length, 1);
  assert.deepEqual(Object.keys(addedSites[0]).sort(), [
    'alias',
    'api',
    'extChars',
    'extPreview',
    'name',
    'siteType',
  ]);
  assert.equal(addedSites[0].siteType, 3);
  assert.equal(addedSites[0].api, 'https://new.example.test/api');
  assert.equal(addedSites[0].extChars, Array.from(ext).length);
  assert.equal(
    Array.from(String(addedSites[0].extPreview)).length,
    Math.min(120, Array.from(ext).length),
  );
  assert.equal(diff.skippedSites, 2);
  assert.equal(diff.skippedLives, 1);
  const skipped = diff.skippedItems as Array<Row>;
  assert.deepEqual(
    skipped.map((item) => item.reason),
    ['与现有重复', '与本次重复', '与现有重复'],
  );
  assert.ok(String(row.summary).includes('合并到'));
  assert.equal(
    String(row.summary).includes('当前内容没有版本记录'),
    false,
    '有版本行不追加无版本提示',
  );
}

test('AC-01/AC-02/AC-03：合并正常路径、去重回退链、ext 预览与 diff 7 键', async (t) => {
  const { db, ext, id } = await setupMergeScenario(t);
  assertMergeProposal(proposalRow(db, id), ext);
});

test('AC-01/AC-03：合并提案 HTTP 详情与执行写入（revision/内容/审计/execResult）', async (t) => {
  const { pat, db, resourceId, id } = await setupMergeScenario(t);
  const http = await pat.request('GET', `/api/v1/ai-workbench/proposals/${id}`);
  assert.equal(http.statusCode, 200, http.body);
  const httpDiff = (http.json() as { data: { diff: Row } }).data.diff;
  assert.equal(Object.keys(httpDiff).length, 7);
  const approved = await approve(pat, id);
  assert.equal(approved.status, 'completed');
  const resource = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  assert.equal(Number(resource.revision), 4);
  const next = JSON.parse(String(resource.content)) as { sites: Array<Row>; lives: Array<Row> };
  assert.equal(next.sites.length, 3);
  assert.equal(next.sites[2].key, 'csp_new');
  assert.equal(next.lives.length, 2);
  const merged = db
    .prepare(
      "SELECT action, detail FROM audit_logs WHERE action = 'resource.tvbox_merge' ORDER BY id DESC LIMIT 1",
    )
    .get() as Row;
  assert.ok(merged);
  const detail = JSON.parse(String(merged.detail)) as Row;
  assert.equal(detail.versionRecorded, true);
  assert.equal(detail.addedSites, 1);
  assert.equal(detail.kind, 'tvbox_json');
  const exec = approved.execResult as Row;
  assert.equal(JSON.stringify(exec).includes('无法经版本历史回滚'), false);
});

test('AC-03 版本未生成警告：无匹配版本行时 summary 追加提示、执行 warnings 与审计 versionRecorded=false', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites']);
  const resourceId = seedTvboxResource(db, {
    withVersion: false,
    content: {
      sites: [{ key: 'a', name: '甲', type: 1, api: 'https://a.example.test/api' }],
      lives: [],
    },
  });
  const created = await createTvboxProposal(pat, 'merge_tvbox_sites', {
    id: resourceId,
    expectedRevision: 3,
    body: { sites: [{ name: '乙', api: 'https://b.example.test/api' }], summary: '无版本合并' },
  });
  const row = proposalRow(db, created.proposal.id);
  assert.ok(String(row.summary).includes('当前内容没有版本记录，修改后无法回到当前内容'));
  // 真实写服务总会生成版本；用域端口 + 版本未生成写服务注入验证 warnings 与 versionRecorded=false。
  const args = {
    id: resourceId,
    expectedRevision: 3,
    body: { sites: [{ name: '乙', api: 'https://b.example.test/api' }] },
  };
  const domain = tvboxMergeDomain(db, defaultNormalizeDeps(db), {
    update: (id: unknown, input: Record<string, unknown>) => {
      db.prepare('UPDATE resources SET content = ?, revision = revision + 1 WHERE id = ?').run(
        String(input.content),
        Number(id),
      );
      return {
        conflict: false,
        resource: { id: Number(id), revision: 4 },
        warnings: [],
        audit: { version: null },
      };
    },
  });
  const dry = domain.dryRun(args);
  assert.equal(dry.ok, true);
  if (!dry.ok) return;
  const outcome = await domain.execute(
    { ...args, __tvboxFingerprint: dry.targetFingerprint ?? '' },
    String(resourceId),
  );
  assert.equal(outcome.ok, true);
  const warnings = (outcome.ok ? outcome.warnings : undefined) ?? [];
  assert.ok(warnings.includes('本次保存未生成资源版本，无法经版本历史回滚'));
  assert.equal(outcome.auditAction, 'resource.tvbox_merge');
  assert.equal((outcome.auditDetail as Row).versionRecorded, false);
});

async function seedRetentionResource(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites', 'remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, {
    content: {
      sites: [
        { key: 'a', name: '采集', type: 1, api: 'https://a.example.test/api?token=secret' },
        { key: 'b', name: '采集', type: 1, api: 'https://b.example.test/api' },
      ],
      lives: [],
    },
  });
  const before = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  return { pat, db, resourceId, before };
}

test('AC-01 保真拒绝：凭据样式、ext 控制字符与超 100 个站点整单零提案', async (t) => {
  const { pat, db, resourceId } = await seedRetentionResource(t);
  const countProposals = () =>
    Number((db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n);
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'merge_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { sites: [{ name: '坏', api: 'https://x.example.test/api?token=abc' }] },
      }),
    /凭据|敏感|掩码/,
  );
  assert.equal(countProposals(), 0, '保真拒绝零提案');
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'merge_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { sites: [{ name: '坏扩展', api: 'https://x.example.test/api', ext: 'a\tb' }] },
      }),
    /扩展|字符/,
  );
  const many = Array.from({ length: 101 }, (_, i) => ({
    name: `站点${i}`,
    api: `https://s${i}.example.test/api`,
  }));
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'merge_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { sites: many },
      }),
    /100/,
  );
});

test('AC-01 删除拒绝：别名与名称混用、未匹配、只按名称删除会导致删空', async (t) => {
  const { pat, resourceId, before } = await seedRetentionResource(t);
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'remove_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { aliases: ['a'], names: ['采集'] },
      }),
    /删空|全部/,
  );
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'remove_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { names: ['不存在的名称'] },
      }),
    /未匹配|没有匹配|找不到/,
  );
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'remove_tvbox_sites', {
        id: resourceId,
        expectedRevision: 3,
        body: { names: ['采集'] },
      }),
    /不能删除全部站点/,
  );
  assert.equal(before.revision, 3);
});

test('AC-01 删除成功路径：nameOnly 与重名、diff 5 键、api 脱敏、HTTP 无内部标记、快照与剩余', async (t) => {
  const { pat, db } = await seedRetentionResource(t);
  const singleId = seedTvboxResource(db, {
    content: {
      sites: [
        { key: 'k1', name: '唯一甲', type: 1, api: 'https://u1.example.test/api?token=secret' },
        { key: 'k2', name: '唯一乙', type: 1, api: 'https://u2.example.test/api' },
        { key: 'k3', name: '唯一甲', type: 1, api: 'https://u3.example.test/api' },
      ],
      lives: [],
    },
  });
  const removed2 = await createTvboxProposal(pat, 'remove_tvbox_sites', {
    id: singleId,
    expectedRevision: 3,
    body: { names: ['唯一甲'] },
  });
  const row2 = proposalRow(db, removed2.proposal.id);
  assert.equal(row2.kind, 'batch');
  assert.equal(row2.risk, 'delete');
  assert.equal(row2.elevated, 0);
  const diff2 = JSON.parse(String(row2.diff_json)) as Row;
  assert.deepEqual(
    Object.keys(diff2).sort(),
    ['after', 'before', 'duplicateNames', 'nameOnly', 'removedSites'],
    '删除 diff 恰 5 键',
  );
  assert.ok(String(row2.summary).includes('本次只按站点名称匹配'));
  assert.equal(diff2.nameOnly, true);
  assert.equal((diff2.duplicateNames as Array<Row>).length, 2);
  const removedSites = diff2.removedSites as Array<Row>;
  assert.equal(removedSites.length, 2);
  assert.equal(JSON.stringify(removedSites).includes('secret'), false, 'removedSites api 脱敏');
  const http = await pat.request('GET', `/api/v1/ai-workbench/proposals/${removed2.proposal.id}`);
  assert.equal(http.statusCode, 200, http.body);
  const httpDiff = (http.json() as { data: { diff: Row } }).data.diff;
  assert.equal(JSON.stringify(httpDiff).includes('⟦'), false, 'HTTP 展示不出现内部脱敏标记');
  const approved = await approve(pat, removed2.proposal.id);
  assert.equal(approved.status, 'completed');
  const snapRow = db
    .prepare('SELECT snapshot_json FROM ai_workbench_proposals WHERE id = ?')
    .get(removed2.proposal.id) as Row;
  assert.ok(snapRow.snapshot_json, '删除类审批后保留快照');
  const left = JSON.parse(
    String((db.prepare('SELECT content FROM resources WHERE id = ?').get(singleId) as Row).content),
  ) as { sites: Array<Row> };
  assert.equal(left.sites.length, 1);
  assert.equal(left.sites[0].key, 'k2');
});

test('AC-01 多仓拒绝与创建提案 CAS：expectedRevision 过期在执行时冲突且不写资源', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites']);
  const multi = JSON.stringify({ urls: ['https://multi.example.test/a.json'] });
  const now = new Date().toISOString();
  const multiId = Number(
    (
      db
        .prepare(
          `INSERT INTO resources
           (slug, name, kind, rule_type, description, content, enabled, revision, created_at, updated_at)
         VALUES (?, ?, 'tvbox_json', 'proxy', '', ?, 1, 1, ?, ?)`,
        )
        .run(`${PREFIX}multi`, `${PREFIX}多仓`, multi, now, now) as { lastInsertRowid: number }
    ).lastInsertRowid,
  );
  await assert.rejects(
    () =>
      createTvboxProposal(pat, 'merge_tvbox_sites', {
        id: multiId,
        expectedRevision: 1,
        body: { sites: [{ name: '站点', api: 'https://x.example.test/api' }] },
      }),
    /多仓/,
  );
  const singleId = seedTvboxResource(db, {
    content: {
      sites: [{ key: 'a', name: '甲', type: 1, api: 'https://a.example.test/api' }],
      lives: [],
    },
  });
  const created = await createTvboxProposal(pat, 'merge_tvbox_sites', {
    id: singleId,
    expectedRevision: 3,
    body: { sites: [{ name: '乙', api: 'https://b.example.test/api' }] },
  });
  // 模拟外部修改 revision → 批准冲突（状态 failed target_changed，资源不回退）
  db.prepare('UPDATE resources SET revision = 5 WHERE id = ?').run(singleId);
  const approved = await approve(pat, created.proposal.id);
  assert.equal(approved.status, 'failed');
  assert.equal(approved.failureKind, 'target_changed');
  const row = db
    .prepare('SELECT revision, content FROM resources WHERE id = ?')
    .get(singleId) as Row;
  assert.equal(Number(row.revision), 5);
  assert.equal(JSON.parse(String(row.content)).sites.length, 1);
});

/* ------------------- 测试阶段补齐：★U-02/15/16/18 与真实 HTTP 列表（U-24） ------------------- */

function countRows(db: PlatformDatabase, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n);
}

const CLEAN_TVBOX_CONTENT = {
  sites: [
    { key: 'a', name: '甲', type: 1, api: 'https://a.example.test/api' },
    { key: 'b', name: '乙', type: 1, api: 'https://b.example.test/api' },
  ],
  lives: [],
};

test('★U-02 能力行篡改：remove 行改 risk=write/elevated=1 仍强制 delete + elevated=0 + requiresConfirm', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites', 'remove_tvbox_sites']);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET risk = 'write', elevated = 1 WHERE tool_name = 'remove_tvbox_sites'",
  ).run();
  const resourceId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT });
  const created = await createTvboxProposal(pat, 'remove_tvbox_sites', {
    id: resourceId,
    expectedRevision: 3,
    body: { aliases: ['a'] },
  });
  const row = proposalRow(db, created.proposal.id);
  assert.equal(row.kind, 'batch');
  assert.equal(row.risk, 'delete');
  assert.equal(Number(row.elevated), 0);
  const view = serviceOf(pat).getProposal(created.proposal.id) as Row | undefined;
  assert.equal(view?.requiresConfirm, true);
});

function tvboxRejectCases(
  resourceId: number,
  longNameId: number,
): Array<[string, 'merge_tvbox_sites' | 'remove_tvbox_sites', Record<string, unknown>, RegExp]> {
  const merge = (id: number, body: Record<string, unknown>) => ({ id, expectedRevision: 3, body });
  const site = (name: string, api: string) => ({ name, api });
  const lives51 = Array.from({ length: 51 }, (_, i) => ({
    name: `l${i}`,
    link: `https://l${i}.example.test/a.m3u`,
  }));
  const sites101 = Array.from({ length: 101 }, (_, i) => ({
    name: `s${i}`,
    api: `https://s${i}.example.test/api`,
  }));
  const aliases101 = Array.from({ length: 101 }, (_, i) => `x${i}`);
  return [
    [
      'not-found',
      'merge_tvbox_sites',
      merge(99999, { sites: [site('丙', 'https://c.example.test/api')] }),
      /不是 TVBox 源/,
    ],
    [
      '51-lives',
      'merge_tvbox_sites',
      merge(resourceId, { lives: lives51 }),
      /最多合并 50 个直播源/,
    ],
    [
      '101-sites',
      'merge_tvbox_sites',
      merge(resourceId, { sites: sites101 }),
      /最多合并 100 个站点/,
    ],
    [
      'all-dup',
      'merge_tvbox_sites',
      merge(resourceId, {
        sites: [
          site('重甲', 'https://a.example.test/api/'),
          site('重乙', 'https://b.example.test/api/'),
        ],
      }),
      /所有站点和直播源都已存在/,
    ],
    [
      'remove-101',
      'remove_tvbox_sites',
      { id: resourceId, expectedRevision: 3, body: { aliases: aliases101 } },
      /最多删除 100 个站点/,
    ],
    [
      'normalize',
      'merge_tvbox_sites',
      merge(longNameId, { sites: [site('丙', 'https://c.example.test/api')] }),
      /名称不能超过 80/,
    ],
  ];
}

test('★U-15 拒绝矩阵：不存在/51 直播/101 站点/全重复/删 101/normalizeInput 失败 → 固定文案零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites', 'remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT });
  const longNameId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT, name: '名'.repeat(81) });
  const before = countRows(db, 'ai_workbench_proposals');
  for (const [label, tool, args, pattern] of tvboxRejectCases(resourceId, longNameId)) {
    await assert.rejects(() => createTvboxProposal(pat, tool, args), pattern, label);
  }
  assert.equal(countRows(db, 'ai_workbench_proposals'), before, '全部拒绝零提案');
});

function tvboxFidelityCases(): Array<[string, Record<string, unknown>, RegExp]> {
  return [
    [
      'api-token',
      { sites: [{ name: 'x', api: 'https://x.example.test/api?token=abc' }] },
      /疑似凭据或敏感参数/,
    ],
    [
      'api-key',
      { sites: [{ name: 'x', api: 'https://x.example.test/api?key=abc' }] },
      /疑似凭据或敏感参数/,
    ],
    [
      'api-userinfo',
      { sites: [{ name: 'x', api: 'https://user:pass@x.example.test/api' }] },
      /疑似凭据或敏感参数/,
    ],
    [
      'ext-json-key',
      { sites: [{ name: 'x', api: 'https://x.example.test/api', ext: '{"key":"abc"}' }] },
      /疑似凭据或敏感参数/,
    ],
    [
      'name-sk',
      { sites: [{ name: 'sk-abcdef', api: 'https://x.example.test/api' }] },
      /疑似凭据或敏感参数/,
    ],
    [
      'name-bidi',
      { sites: [{ name: '名字\u202e反转', api: 'https://x.example.test/api' }] },
      /不支持|疑似凭据/,
    ],
    [
      'summary-bearer',
      { summary: 'Bearer abcdef', sites: [{ name: 'x', api: 'https://x.example.test/api' }] },
      /疑似凭据或敏感参数/,
    ],
  ];
}

function executionDepsWithDomain(
  db: PlatformDatabase,
  toolName: string,
  domain: WriteDomainPort,
): ProposalExecutorDeps {
  const capability = db
    .prepare(
      'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get(toolName) as { enabled: number; stale: number; schema_hash: string; input_schema: string };
  return {
    db,
    warn: () => {},
    now: () => 1000,
    domains: { [toolName]: domain },
    reloadCapability: () => capability,
  };
}

test('★U-16 域内显式保真：凭据/userinfo/ext 敏感键/name 凭据与 U+202E/Bearer 整单拒绝且库无占位', async (t) => {
  const { pat, db, resourceId } = await seedRetentionResource(t);
  const before = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  const countBefore = countRows(db, 'ai_workbench_proposals');
  for (const [label, body, pattern] of tvboxFidelityCases()) {
    await assert.rejects(
      () =>
        createTvboxProposal(pat, 'merge_tvbox_sites', {
          id: resourceId,
          expectedRevision: 3,
          body,
        }),
      pattern,
      label,
    );
  }
  assert.equal(countRows(db, 'ai_workbench_proposals'), countBefore, '保真拒绝零提案');
  const after = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  assert.equal(after.revision, before.revision);
  assert.equal(after.content, before.content, '库内内容未被改写');
  assert.equal(String(after.content).includes('⟦'), false, '库中无脱敏占位符');
  assert.equal(String(after.content).includes('••••'), false, '库中无脱敏占位符');
});

test('★U-18 执行前同步改写内容：指纹冲突 target_changed，资源零变化', async (t) => {
  const { pat, db, resourceId, id } = await setupMergeScenario(t);
  const rewritten = `${JSON.stringify(
    {
      sites: [{ key: 'z', name: '外部改写', type: 1, api: 'https://z.example.test/api' }],
      lives: [],
    },
    null,
    2,
  )}\n`;
  db.prepare('UPDATE resources SET content = ? WHERE id = ?').run(rewritten, resourceId);
  const approved = await approve(pat, id);
  assert.equal(approved.status, 'failed');
  assert.equal(approved.failureKind, 'target_changed');
  const after = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  assert.equal(after.content, rewritten);
  assert.equal(Number(after.revision), 3);
});

test('AC-20/★U-24 真实 HTTP /proposals 列表：含合并与删除提案 200 且 diff 符合契约值层', async (t) => {
  const { pat, resourceId, id: mergeId } = await setupMergeScenario(t);
  const removed = await createTvboxProposal(pat, 'remove_tvbox_sites', {
    id: resourceId,
    expectedRevision: 3,
    body: { aliases: ['alias_b'] },
  });
  const list = await pat.request('GET', '/api/v1/ai-workbench/proposals?limit=50');
  assert.equal(list.statusCode, 200, list.body);
  const items = (list.json() as { data: Array<Row> }).data;
  const mergeItem = items.find((item) => Number(item.id) === mergeId);
  const removeItem = items.find((item) => Number(item.id) === removed.proposal.id);
  assert.ok(mergeItem, '列表含合并提案');
  assert.ok(removeItem, '列表含删除提案');
  const mergeDiff = mergeItem.diff as Row;
  assert.equal(Object.keys(mergeDiff).length, 7);
  assert.deepEqual(Object.keys((mergeDiff.addedSites as Array<Row>)[0]).sort(), [
    'alias',
    'api',
    'extChars',
    'extPreview',
    'name',
    'siteType',
  ]);
  const removeDiff = removeItem.diff as Row;
  assert.equal(Object.keys(removeDiff).length, 5);
  assert.deepEqual(Object.keys((removeDiff.removedSites as Array<Row>)[0]).sort(), [
    'alias',
    'api',
    'name',
    'siteType',
  ]);
  assert.equal(JSON.stringify(removeItem).includes('⟦'), false, 'HTTP 列表无内部标记');
});

test('M-03 expectedRevision 不一致：模型入参期望版本与库内 revision 不符 → target_changed 零写入', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['merge_tvbox_sites', 'remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT });
  const created = await createTvboxProposal(pat, 'merge_tvbox_sites', {
    id: resourceId,
    expectedRevision: 5,
    body: { sites: [{ name: '新站', api: 'https://new.example.test/api' }] },
  });
  const before = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  const approved = await approve(pat, created.proposal.id);
  assert.equal(approved.status, 'failed');
  assert.equal(approved.failureKind, 'target_changed');
  const after = db
    .prepare('SELECT content, revision FROM resources WHERE id = ?')
    .get(resourceId) as Row;
  assert.equal(Number(after.revision), 3);
  assert.equal(after.content, before.content, '数据零变化');
});

test('M-03 checkTarget 显式版本比对：外部 revision 变更 → target_changed', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT });
  const domain = tvboxRemoveDomain(db, defaultNormalizeDeps(db), { update: () => ({}) });
  const dry = domain.dryRun({
    id: resourceId,
    expectedRevision: 3,
    body: { aliases: ['a'] },
  });
  assert.equal(dry.ok, true);
  if (!dry.ok) return;
  assert.deepEqual(
    domain.checkTarget(
      String(resourceId),
      dry.targetRevision ?? null,
      dry.targetFingerprint ?? null,
    ),
    { ok: true },
  );
  db.prepare('UPDATE resources SET revision = 9 WHERE id = ?').run(resourceId);
  assert.deepEqual(
    domain.checkTarget(
      String(resourceId),
      dry.targetRevision ?? null,
      dry.targetFingerprint ?? null,
    ),
    { ok: false, code: 'target_changed' },
  );
});

test('M-02 异常路径快照清理：TVBox 批量删除执行抛错时清除未生效快照', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, ['remove_tvbox_sites']);
  const resourceId = seedTvboxResource(db, { content: CLEAN_TVBOX_CONTENT });
  const created = await createTvboxProposal(pat, 'remove_tvbox_sites', {
    id: resourceId,
    expectedRevision: 3,
    body: { aliases: ['a'] },
  });
  const id = created.proposal.id;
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
    kind: 'batch',
    targetType: 'resource',
    snapshotPolicy: 'delete',
    dryRun: () => ({ ok: true, summary: '删除站点', targetRevision: 3 }),
    checkTarget: () => ({ ok: true }),
    snapshot: async () => ({ projection: { id: resourceId, revision: 3 } }),
    execute: () => {
      executed += 1;
      snapshotSeen = (
        db.prepare('SELECT snapshot_json FROM ai_workbench_proposals WHERE id = ?').get(id) as Row
      ).snapshot_json;
      throw new Error('模拟执行异常');
    },
    domainAudit: () => null,
  };
  const deps = executionDepsWithDomain(db, 'remove_tvbox_sites', domain);
  const result = await executeApprovedProposal(deps, id, 'admin', claimed.revision);
  assert.equal(result.status, 'failed');
  assert.equal(executed, 1, '进入域 execute 后抛错');
  assert.ok(snapshotSeen, '异常前已拍快照');
  const after = db
    .prepare(
      'SELECT status, snapshot_json, snapshot_size, snapshot_taken_at FROM ai_workbench_proposals WHERE id = ?',
    )
    .get(id) as Row;
  assert.equal(after.status, 'failed');
  assert.equal(after.snapshot_json, null);
  assert.equal(after.snapshot_size, null);
  assert.equal(after.snapshot_taken_at, null);
});
