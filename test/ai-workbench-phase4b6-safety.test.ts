/*
 * Phase 4 批 6 安全 / 契约 / 计数 / 文档守卫：
 * - 计数 43/33/23/21/71、OpenAPI 229/286、迁移 023 / 表 72 不变；
 * - 新写工具默认停用且无角色可达；通知渠道仅预置配置师；
 * - 6 个新错误码固定文案、3 个审计动作标签/tone/detail、PAT +3 Cookie-only；
 * - 新文件静态负面断言（无 env/请求头/query/出站/子进程/解密/SELECT *）；
 * - 文档同步（用法/架构/设计/MCP）与旧口径清理；
 * - 工具结果模板与真实信封保留键边界。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { ERROR_MESSAGES } from '../src/http/fastify/errors.js';
import {
  AI_WORKBENCH_ERROR_MESSAGES,
  normalizeDetails,
} from '../src/http/fastify/error-details.js';
import { TOOL_NAMES } from '../src/modules/ai-workbench/tools/schemas.js';
import { WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { nonRouteDeclaredCapabilities } from '../src/modules/ai-workbench/declaration-non-route.js';
import { WRITE_RESULT_TEMPLATES } from '../src/modules/ai-workbench/tools/write-result-templates.js';
import { TVBOX_AUDIT_ACTIONS } from '../src/modules/ai-workbench/tvbox/messages.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { projectWhitelist } from '../src/modules/ai-workbench/tools/projection.js';
import { finishNotificationChannelsResult } from '../src/modules/ai-workbench/forensics/notification-channels.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import {
  MIGRATION_LATEST,
  FULL_CHAIN_TABLE_COUNT,
  OPENAPI_OPERATIONS,
  OPENAPI_PATHS,
  tablesAt,
} from './helpers/structure-baseline.ts';
import type { PlatformDatabase } from '../src/types/db.js';

const ROOT = process.cwd();
type Row = Record<string, unknown>;

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function dbOf(pat: Awaited<ReturnType<typeof createPatContext>>): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

test('AC-20/AC-21 计数与契约：43/33/23/21/71、229 路径/286 操作、迁移 023/表 72 不变', () => {
  assert.equal(TOOL_NAMES.length, 43);
  assert.equal(WRITE_TOOL_NAMES.length, 33);
  assert.equal(AI_WORKBENCH_CAPABILITY_EXCEPTIONS.length, 23);
  assert.equal(nonRouteDeclaredCapabilities().length, 21);
  assert.equal(OPENAPI_PATHS, 229);
  assert.equal(OPENAPI_OPERATIONS, 286);
  assert.equal(MIGRATION_LATEST, '023');
  assert.equal(FULL_CHAIN_TABLE_COUNT, 72);
  assert.equal(tablesAt('022'), 71);
  assert.equal(tablesAt('023'), 72);
  const openapi = JSON.parse(read('contracts/openapi.json')) as { paths: Record<string, unknown> };
  assert.equal(Object.keys(openapi.paths).length, 229);
  for (const p of [
    '/api/v1/ai-workbench/runs/{id}/plan',
    '/api/v1/ai-workbench/runs/{id}/plan/approve',
    '/api/v1/ai-workbench/forensics/notification-channels',
  ]) {
    assert.ok(Object.hasOwn(openapi.paths, p), `OpenAPI 含 ${p}`);
  }
  assert.equal(isCookieOnlyRoute('/api/v1/ai-workbench/runs/:id/plan', 'GET'), true);
  assert.equal(isCookieOnlyRoute('/api/v1/ai-workbench/runs/:id/plan/approve', 'POST'), true);
  assert.equal(
    isCookieOnlyRoute('/api/v1/ai-workbench/forensics/notification-channels', 'GET'),
    true,
  );
  const policy = read('src/modules/auth/pat/policy.ts');
  for (const literal of [
    "'/api/v1/ai-workbench/runs/:id/plan'",
    "'/api/v1/ai-workbench/runs/:id/plan/approve'",
    "'/api/v1/ai-workbench/forensics/notification-channels'",
  ]) {
    assert.ok(policy.includes(literal), `PAT 登记 ${literal}`);
  }
  for (const tool of [
    'merge_tvbox_sites',
    'remove_tvbox_sites',
    'adopt_output_draft',
    'propose_plan',
  ]) {
    assert.equal(WRITE_TOOL_NAMES.includes(tool as never), true, `写工具 ${tool}`);
    assert.equal(
      nonRouteDeclaredCapabilities().some((row) => row.toolName === tool),
      true,
    );
  }
});

test('AC-05/AC-07/AC-15 新写工具默认停用无角色可达；通知渠道仅预置配置师且首落库启用、例外第 23 条', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  for (const tool of [
    'merge_tvbox_sites',
    'remove_tvbox_sites',
    'adopt_output_draft',
    'propose_plan',
  ]) {
    const row = db
      .prepare(
        'SELECT enabled, risk, elevated, source, role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Row;
    assert.equal(Number(row.enabled), 0, `${tool} 默认停用`);
    assert.equal(row.source, 'tool');
    assert.deepEqual(JSON.parse(String(row.role_visibility)), [], `${tool} 无角色可达`);
    if (tool === 'remove_tvbox_sites') {
      assert.equal(row.risk, 'delete');
      assert.equal(Number(row.elevated), 0);
    } else {
      assert.equal(row.risk, 'write');
      assert.equal(Number(row.elevated), 1);
    }
  }
  const channel = db
    .prepare(
      "SELECT enabled, risk, source, path, method FROM ai_workbench_capabilities WHERE tool_name = 'list_notification_channels'",
    )
    .get() as Row;
  assert.equal(Number(channel.enabled), 1);
  assert.equal(channel.risk, 'read');
  assert.equal(channel.source, 'route');
  assert.equal(channel.method, 'GET');
  assert.equal(channel.path, '/api/v1/ai-workbench/forensics/notification-channels');
  const exception = AI_WORKBENCH_CAPABILITY_EXCEPTIONS.find(
    (item) => item.tool === 'list_notification_channels',
  );
  assert.ok(exception);
  assertBuiltinRolePolicies(db);
});

function assertBuiltinRolePolicies(db: PlatformDatabase): void {
  const roles = db
    .prepare('SELECT name, tool_policy FROM ai_workbench_agents WHERE builtin = 1')
    .all() as Array<Row>;
  for (const role of roles) {
    const tools = JSON.parse(String(role.tool_policy)) as string[];
    if (role.name === '配置师') {
      assert.ok(tools.includes('list_notification_channels'), '配置师预置通知渠道清单');
      assert.equal(tools.length, 14);
    } else {
      assert.equal(
        tools.includes('list_notification_channels'),
        false,
        `${role.name} 不含通知渠道清单`,
      );
    }
    for (const writeTool of [
      'merge_tvbox_sites',
      'remove_tvbox_sites',
      'adopt_output_draft',
      'propose_plan',
    ]) {
      assert.equal(tools.includes(writeTool), false, `${role.name} 不含 ${writeTool}`);
    }
  }
}

test('M-01 TVBOX_AUDIT_ACTIONS 导出冻结常量（merge / remove）', () => {
  assert.equal(Object.isFrozen(TVBOX_AUDIT_ACTIONS), true);
  assert.deepEqual(TVBOX_AUDIT_ACTIONS, {
    merge: 'resource.tvbox_merge',
    remove: 'resource.tvbox_sites_remove',
  });
});

test('AC-12 错误码与审计标签：6 个新错误码固定文案无 details；3 动作标签/tone/detail 中文标签', () => {
  const fixed: Array<[string, string]> = [
    ['plan_not_found', '该运行没有计划'],
    ['plan_run_active', '运行结束后才能整体确认'],
    ['plan_not_pending', '计划没有待执行的步骤'],
    ['plan_stopped', '计划停在某个步骤，请先处理该步骤或取消剩余步骤'],
    ['plan_step_blocked', '前序步骤尚未执行完成，请按顺序确认'],
    ['plan_executing', '计划正在执行中，请稍后再试'],
  ];
  for (const [code, message] of fixed) {
    assert.equal(AI_WORKBENCH_ERROR_MESSAGES[code], message, code);
    assert.equal(ERROR_MESSAGES[code], message, code);
    assert.equal(normalizeDetails(code, { anything: 'x' }), null, `${code} 不带 details`);
  }
  const labels = read('web/src/pages/logs/logs-labels.ts');
  for (const [action, label] of [
    [TVBOX_AUDIT_ACTIONS.merge, '合并 TVBox 站点'],
    [TVBOX_AUDIT_ACTIONS.remove, '删除 TVBox 站点'],
    ['ai.plan.approved', '整体确认计划'],
  ]) {
    assert.ok(labels.includes(`'${action}': '${label}'`), `${action} 标签`);
    assert.equal(label.includes('已'), false, '标签不含已');
  }
  const workbench = read('web/src/pages/logs/logs-workbench-labels.ts');
  assert.ok(workbench.includes("'ai.plan.approved': 'warn'"));
  for (const [key, label] of [
    ['stepCount', '步骤数'],
    ['executedCount', '执行数'],
    ['stoppedAtStep', '停于步骤'],
    ['stoppedReason', '停止原因'],
  ]) {
    assert.ok(workbench.includes(`${key}: '${label}'`), `工作台 detail 标签 ${key}`);
  }
  const tvbox = read('web/src/pages/logs/logs-labels.ts');
  for (const [key, label] of [
    ['kind', '资源类型'],
    ['revision', '资源版本'],
    ['versionRecorded', '版本记录'],
    ['addedSites', '新增站点'],
    ['addedLives', '新增直播源'],
    ['skippedSites', '跳过站点'],
    ['skippedLives', '跳过直播源'],
    ['removedSites', '删除站点'],
    ['remainingSites', '剩余站点'],
    ['nameOnly', '仅按名称'],
  ]) {
    assert.ok(tvbox.includes(`${key}: '${label}'`), `TVBox detail 标签 ${key}`);
  }
  for (const [key, label] of [
    ['draftAdopted', '采用草稿'],
    ['draftChars', '草稿字数'],
    ['previousChars', '原正文字数'],
    ['previousHash', '原正文指纹'],
  ]) {
    assert.ok(tvbox.includes(`${key}: '${label}'`), `产出 detail 标签 ${key}`);
  }
});

test('AC-24 静态负面断言：新后端文件无 env/请求头/出站/子进程/文件读写/解密/SELECT *', () => {
  const files = [
    'src/modules/ai-workbench/tvbox/messages.ts',
    'src/modules/ai-workbench/tvbox/merge.ts',
    'src/modules/ai-workbench/tvbox/merge-plan.ts',
    'src/modules/ai-workbench/tvbox/merge-validate.ts',
    'src/modules/ai-workbench/tvbox/remove.ts',
    'src/modules/ai-workbench/plans/constants.ts',
    'src/modules/ai-workbench/plans/plan-model.ts',
    'src/modules/ai-workbench/plans/plan-input.ts',
    'src/modules/ai-workbench/plans/plan-preview.ts',
    'src/modules/ai-workbench/plans/plan-create.ts',
    'src/modules/ai-workbench/plans/plan-step-exec.ts',
    'src/modules/ai-workbench/plans/plan-service.ts',
    'src/modules/ai-workbench/proposals/domain-adopt.ts',
    'src/modules/ai-workbench/proposals/domain-tvbox.ts',
    'src/modules/ai-workbench/proposals/tool-meta.ts',
    'src/modules/ai-workbench/tools/tvbox-write-schemas.ts',
    'src/modules/ai-workbench/tools/adopt-write-schemas.ts',
    'src/modules/ai-workbench/tools/plan-write-schemas.ts',
    'src/modules/ai-workbench/tools/write-result-templates.ts',
    'src/modules/ai-workbench/tools/notification-tool-schema.ts',
    'src/modules/ai-workbench/forensics/notification-channels.ts',
    'src/modules/ai-workbench/declaration-non-route-groups.ts',
    'src/http/fastify/routes/ai-workbench-plan-routes.ts',
    'src/http/fastify/contracts/ai-workbench-plan-contracts.ts',
  ];
  const forbidden: Array<[RegExp, string]> = [
    [/process\.env|\.headers\b/, 'env/headers'],
    [/\bfetch\s*\(|node:https?(?:'|")|https?\.request|https?\.get\b|undici|axios/, '出站 HTTP'],
    [/child_process|spawnSync|execSync|execFile/, '子进程'],
    [/\bwriteFileSync|\breadFileSync|node:fs/, '文件读写'],
    [/SELECT\s+\*/i, 'SELECT *'],
    [/decryptSecret|encryptSecret|config_encrypted|publicChannel/, '解密/公开投影'],
  ];
  for (const rel of files) {
    const source = read(rel);
    for (const [pattern, label] of forbidden) {
      assert.equal(pattern.test(source), false, `${rel} 不得包含 ${label}`);
    }
  }
  // 通知渠道端口仅在工作台组合根注入；工作台不直接引用解密函数
  for (const rel of [
    'src/modules/ai-workbench/forensics/notification-channels.ts',
    'src/modules/ai-workbench/forensics/executors.ts',
    'src/modules/ai-workbench/tools/dispatcher.ts',
  ]) {
    const source = read(rel);
    assert.equal(
      /decryptSecret|config_encrypted|publicChannel/.test(source),
      false,
      `${rel} 零解密/公开投影`,
    );
  }
});

function assertWriteResultTemplates(): void {
  const mergeTemplate = WRITE_RESULT_TEMPLATES.merge_tvbox_sites;
  const removeTemplate = WRITE_RESULT_TEMPLATES.remove_tvbox_sites;
  const planTemplate = WRITE_RESULT_TEMPLATES.propose_plan;
  for (const template of [
    mergeTemplate,
    removeTemplate,
    planTemplate,
    WRITE_RESULT_TEMPLATES.adopt_output_draft,
  ]) {
    assert.ok(template);
    const text = JSON.stringify(template);
    for (const banned of ['extPreview', 'logo', 'epg']) {
      assert.equal(text.includes(`"${banned}"`), false, `模板不含 ${banned}`);
    }
  }
  assert.equal(JSON.stringify(mergeTemplate).includes('"api"'), false);
  assert.equal(JSON.stringify(mergeTemplate).includes('"link"'), false);
  assert.equal(JSON.stringify(planTemplate).includes('"seq"'), false, '计划模型结果不含 seq');
  assert.equal(
    JSON.stringify(WRITE_RESULT_TEMPLATES.adopt_output_draft).includes('markdown'),
    false,
  );
}

function assertNotificationEnvelope(): void {
  const channelResult = {
    items: [
      {
        id: 1,
        name: '渠道',
        channelType: 'webhook',
        typeLabel: 'Webhook',
        enabled: true,
        sendable: true,
        maskedTarget: 'https://hidden.example.test/****',
        meta: { host: 'hidden.example.test' },
        configAvailable: true,
      },
    ],
  };
  const projected = finishNotificationChannelsResult(channelResult);
  const built = buildToolResultEnvelope({
    seq: 1,
    tool: 'list_notification_channels',
    result: projected,
  });
  assert.ok(built !== undefined);
  const text = JSON.stringify(built);
  assert.ok(text.includes('channelType'));
  assert.equal(text.includes('maskedTarget'), false);
  assert.equal(text.includes('hidden.example.test'), false);
}

test('AC-04/AC-07/AC-15 工具结果模板与真实信封：模型侧回避保留键与凭据', () => {
  assertWriteResultTemplates();
  assertNotificationEnvelope();
  const tvboxEnvelope = buildToolResultEnvelope({
    seq: 1,
    tool: 'merge_tvbox_sites',
    result: {
      ok: true,
      added: { sites: 1, lives: 0 },
      addedSites: [{ alias: 'a', name: '甲', siteType: 1 }],
    },
  });
  assert.ok(tvboxEnvelope !== undefined);
  assert.ok(JSON.stringify(tvboxEnvelope).includes('addedSites'));
});

function assertDocNeedles(rel: string, needles: string[]): void {
  const text = read(rel);
  for (const needle of needles) {
    assert.ok(text.includes(needle), `${rel} 缺：${needle}`);
  }
}

function assertMcpDocNeedles(): void {
  assertDocNeedles('docs/ai-workbench-mcp.md', [
    '只读能力 43 项 + 写 / 删除提案能力 33 项',
    '知识检索 + 22 条精确三元组',
    '229 路径 / 286 操作',
    '配置师 14',
    '8→13→14',
    'TVBox 批量提案与域内保真（Phase 4 批 6）',
    '通知渠道只读清单（Phase 4 批 6）',
    '跨对象多步计划编排（Phase 4 批 6）',
    '采用草稿为正文（Phase 4 批 6）',
    '触发器多行模板与 LF 边界（Phase 4 批 6）',
    '监控页看板嵌入（Phase 4 批 6）',
    '执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制',
    '本次保存未生成资源版本，无法经版本历史回滚',
    '（已清洗）',
    'sendable',
    '原正文经脱敏',
    '正文（`definition.markdown`）不被自动覆盖',
    '已知限制',
    '不做项',
  ]);
}

function assertUsageDocNeedles(): void {
  assertDocNeedles('docs/usage.md', [
    'AI 工作台编排步骤与确认（Phase 4 批 6）',
    '执行完成的步骤不会自动撤销',
    '并发整体确认',
    '计划正在执行中，请稍后再试',
    '仍在执行，稍后刷新查看结果',
    'TVBox 批量合并与删除（Phase 4 批 6）',
    '条件式恢复',
    '不拦截家庭局域网等私网地址',
    '通知渠道清单与配通知（Phase 4 批 6）',
    '（已清洗）',
    'sendable',
    '事故复盘采用草稿（Phase 4 批 6）',
    '原正文（经脱敏）',
    '触发器多行提示词模板（Phase 4 批 6）',
    '监控页看板嵌入（Phase 4 批 6）',
    '资源首页不嵌入',
    'U+2028 / U+2029',
  ]);
}

function assertNoStaleDocWording(): void {
  const mcp = read('docs/ai-workbench-mcp.md');
  const usage = read('docs/usage.md');
  for (const forbidden of ['已存在相同 api/key/name', '删除全部站点', '已随旧助手删除']) {
    assert.equal(
      mcp.includes(forbidden) || usage.includes(forbidden),
      false,
      `旧口径不得出现：${forbidden}`,
    );
  }
}

test('AC-21 文档同步：批 6 章节、计数、恢复/渠道/采用/多行/看板/已知限制与旧口径清理', () => {
  assertMcpDocNeedles();
  assertUsageDocNeedles();
  assertDocNeedles('docs/architecture.md', ['229 路径 / 286 操作', '286 操作', '例外 23 条']);
  assertDocNeedles('DESIGN.md', [
    'AI 工作台（Phase 4 批 6）',
    'Monitor · 看板区',
    '执行完成的步骤不会自动撤销',
    '依赖第 k 步的结果，无预演差异',
    '条件式恢复句',
    '采用为正文',
    'OutputReadings',
  ]);
  assertNoStaleDocWording();
});

/* ------------------- 测试阶段补齐：★U-23 暴露面与 ★U-24 五工具真实信封 ------------------- */

test('★U-23 暴露面：计划两端点 x-ai:false 理由、例外 23 全 GET+read、匿名 401 与 PAT 403', async (t) => {
  const openapi = JSON.parse(read('contracts/openapi.json')) as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  const planGet = openapi.paths['/api/v1/ai-workbench/runs/{id}/plan'].get as Record<
    string,
    unknown
  >;
  const planPost = openapi.paths['/api/v1/ai-workbench/runs/{id}/plan/approve'].post as Record<
    string,
    unknown
  >;
  assert.equal(planGet['x-ai'], false);
  assert.equal(planGet['x-ai-reason'], '敏感：工作台自身管理面，计划与步骤状态用于批量执行判断');
  assert.equal(planPost['x-ai'], false);
  assert.equal(
    planPost['x-ai-reason'],
    '敏感：可按顺序推进多张提案并触发写执行，不暴露给模型上下文',
  );
  const channelOp = openapi.paths['/api/v1/ai-workbench/forensics/notification-channels']
    .get as Record<string, unknown>;
  const channelAi = channelOp['x-ai'] as Row;
  assert.equal(channelAi.tool, 'list_notification_channels');
  assert.equal(channelAi.risk, 'read');
  assert.equal(AI_WORKBENCH_CAPABILITY_EXCEPTIONS.length, 23);
  for (const exception of AI_WORKBENCH_CAPABILITY_EXCEPTIONS) {
    assert.equal(exception.method, 'GET', `${exception.tool} 例外为 GET`);
    const op = openapi.paths[exception.path]?.[exception.method.toLowerCase()] as
      Record<string, unknown> | undefined;
    assert.ok(op, `${exception.tool} 路径在 OpenAPI`);
    const ai = op['x-ai'] as Row;
    assert.equal(ai.tool, exception.tool);
    assert.equal(ai.risk, 'read');
  }
  const pat = await createPatContext(t);
  const anonymousGet = await pat.inject('GET', '/api/v1/ai-workbench/runs/1/plan');
  assert.equal(anonymousGet.statusCode, 401);
  const anonymousPost = await pat.inject('POST', '/api/v1/ai-workbench/runs/1/plan/approve', {
    body: { confirm: true },
  });
  assert.equal(anonymousPost.statusCode, 401);
  const token = (await pat.createToken({ name: 'p4b6-ro-plan', permission: 'readonly' })).token;
  const patGet = await pat.request('GET', '/api/v1/ai-workbench/runs/1/plan', { token });
  assert.equal(patGet.statusCode, 403, patGet.body);
});

const ENVELOPE_PROPOSAL = {
  id: 1,
  number: 'PB-000001',
  status: 'awaiting_approval',
  kind: 'merge',
  risk: 'write',
  elevated: true,
  title: '合并站点到「家庭影院」',
  requiresConfirm: true,
};

function assertTvboxEnvelopes(): void {
  const proposal = ENVELOPE_PROPOSAL;
  const mergeRaw = {
    ok: true,
    proposal,
    target: { id: 3, name: '家庭影院', revision: 2 },
    added: { sites: 1, lives: 0 },
    skipped: { sites: 1, lives: 0 },
    addedSites: [
      {
        alias: 'csp_new',
        name: '新增星星影视',
        siteType: 3,
        api: 'https://new.example.test/api?token=leak',
        ext: 'secret-ext',
      },
    ],
    addedLives: [{ name: '新增直播', link: 'https://live.example.test/a.m3u' }],
    skippedItems: [{ kind: 'site', name: '重复现有', reason: '与现有重复' }],
    warnings: [],
  };
  const mergeProjected = projectWhitelist(WRITE_RESULT_TEMPLATES.merge_tvbox_sites, mergeRaw);
  const mergeText = JSON.stringify(mergeProjected);
  assert.equal(mergeText.includes('new.example.test'), false);
  assert.equal(mergeText.includes('secret-ext'), false);
  assert.equal(mergeText.includes('addedSites') && mergeText.includes('csp_new'), true);
  const mergeEnv = buildToolResultEnvelope({
    seq: 2,
    tool: 'merge_tvbox_sites',
    result: mergeProjected,
  });
  assert.ok(mergeEnv !== undefined, '合并结果非 closed');
  assert.ok(String(mergeEnv.envelope.content).includes('siteType'));
  assert.equal(String(mergeEnv.envelope.content).includes('"seq"'), false);

  const removeRaw = {
    ok: true,
    proposal: { ...proposal, kind: 'batch', risk: 'delete', elevated: false },
    target: { id: 3, name: '家庭影院', revision: 2 },
    removed: { sites: 2 },
    remaining: { sites: 1 },
    removedSites: [
      { alias: 'a', name: '采集', siteType: 1, api: 'https://masked.example.test/****' },
    ],
    nameOnly: true,
    duplicateNames: [{ name: '采集', count: 2 }],
    warnings: ['本次只按站点名称匹配；若存在重名站点，会同时删除，请核对清单'],
    api: 'https://leak.example.test/?token=abc',
  };
  const removeProjected = projectWhitelist(WRITE_RESULT_TEMPLATES.remove_tvbox_sites, removeRaw);
  const removeEnv = buildToolResultEnvelope({
    seq: 3,
    tool: 'remove_tvbox_sites',
    result: removeProjected,
  });
  assert.ok(removeEnv !== undefined, '删除结果非 closed');
  assert.equal(String(removeEnv.envelope.content).includes('leak.example.test'), false);
  assert.ok(String(removeEnv.envelope.content).includes('duplicateNames'));
}

function assertPlanAdoptEnvelopes(): void {
  const proposal = ENVELOPE_PROPOSAL;
  const planRaw = {
    ok: true,
    seq: 9,
    plan: { runId: 7, stepCount: 2, status: 'pending' },
    steps: [
      { stepNo: 1, toolName: 'create_status_event', seq: 9, proposal },
      { stepNo: 2, toolName: 'create_output', seq: 9, proposal: { ...proposal, kind: 'create' } },
    ],
  };
  const planProjected = projectWhitelist(WRITE_RESULT_TEMPLATES.propose_plan, planRaw);
  const planEnv = buildToolResultEnvelope({ seq: 4, tool: 'propose_plan', result: planProjected });
  assert.ok(planEnv !== undefined, '计划结果非 closed');
  assert.ok(String(planEnv.envelope.content).includes('toolName'));
  assert.equal(String(planEnv.envelope.content).includes('"seq"'), false, '模型结果不含 seq');

  const adoptRaw = {
    ok: true,
    proposal: { ...proposal, kind: 'update' },
    content: '草稿标记串',
    markdown: '草稿标记串',
  };
  const adoptProjected = projectWhitelist(WRITE_RESULT_TEMPLATES.adopt_output_draft, adoptRaw);
  const adoptEnv = buildToolResultEnvelope({
    seq: 5,
    tool: 'adopt_output_draft',
    result: adoptProjected,
  });
  assert.ok(adoptEnv !== undefined, '采用草稿结果非 closed');
  assert.equal(String(adoptEnv.envelope.content).includes('草稿标记串'), false);
}

test('★U-24 真实信封：TVBox 合并/删除结果经投影与真实 buildToolResultEnvelope', () => {
  assertTvboxEnvelopes();
});

test('★U-24 真实信封：计划与采用草稿结果经投影与真实 buildToolResultEnvelope', () => {
  assertPlanAdoptEnvelopes();
});
