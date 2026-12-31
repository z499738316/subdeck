/*
 * PAT 权限边界（AC-04）：只读仅 GET/HEAD；读写常规写；Cookie-only 高敏面
 * （06-decision-02：备份导出、所有 reveal、所有 token/访问密钥创建轮换删除、
 * 主机安装脚本/离线包/安装链接、改密/2FA/令牌管理）对所有 PAT 一律 403；
 * 401 优先于 403，未注册路径/方法仍 404/405。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { publicUrl } from '../src/modules/profile/content/format.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import {
  handleToolsGet,
  handleToolsUpdate,
} from '../src/http/fastify/routes/b5b-mcp-aggregations-handlers.js';
import {
  handleGetTools,
  handleResetTools,
  handleUpdateTools,
} from '../src/http/fastify/routes/b5b-mcp-tokens-routes.js';
import {
  handleGetServerTools,
  handleUpdateServerTools,
} from '../src/http/fastify/routes/b5b-mcp-servers-handlers.js';
import {
  denyPatBodyFields,
  denyPatCookieOnly,
  denyPatQueryFlag,
  denyPatReadOnlyRequest,
  denyPatRequest,
  hasAnyBodyField,
  hasBodyField,
  isPatRequest,
} from '../src/http/fastify/routes/pat-cookie-only.js';
import { resetPatDeniedAuditThrottle } from '../src/http/fastify/pat-audit.js';
import { seedAiResource, seedResource } from './helpers/b3b-seed.ts';
import { PUBLIC_TEST_URL } from './helpers/b3b-resources-fixtures.ts';
import { createFetchStub, responseJson, responseText } from './helpers/b3c-stubs.ts';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';
import type { PlatformDatabase, SqlRow } from '../src/types/db.js';

type PatContext = Awaited<ReturnType<typeof createPatContext>>;
type HttpResponse = { body: string };
type AuditEntry = { action?: string; detail: { reason?: string; path?: string } };
type AuditRow = {
  action?: string;
  target_name?: string;
  username?: string | null;
  detail: { reason?: string; path?: string };
};
type AggregateRow = { id: number; name: string; config: unknown };
type S09Ids = { httpId: number; stdioId: number; aggId?: number; memberId?: number };
type FetchCall = { url: string; body: string; headers: Record<string, string> };
type StubInit = { body?: unknown; headers?: unknown };
type PatAuth = { kind?: string; permission?: string; tokenId?: number; tokenName?: string };
type PatHandlerRequest = {
  method?: string;
  url?: string;
  auth?: PatAuth;
  body?: unknown;
  query?: Record<string, unknown>;
  raw?: { url: string; headers: Record<string, string> };
  headers?: Record<string, string>;
};
type ToolHandler = {
  handler(context: unknown, request: unknown, reply: unknown): Promise<unknown>;
}['handler'];
type OutboundCase = [string, string, unknown?];
type FetchHandler = (url: string) => Response;
type CreateFetchStub = (handler?: FetchHandler) => ReturnType<typeof createFetchStub>;

function json(response: HttpResponse) {
  return JSON.parse(response.body);
}

let seq = 0;

async function createRulesResource(ctx: PatContext) {
  seq += 1;
  const resource = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: `PAT 规则资源 ${seq}`,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: `DOMAIN-SUFFIX,pat-${seq}.example,PROXY\n`,
    },
  });
  assert.equal(resource.statusCode, 201, resource.body);
  return json(resource).data.resource.id;
}

async function createRulesAggregate(
  ctx: PatContext,
  accessToken: string = 'pat-cookie-aggregate-token',
) {
  seq += 1;
  const ruleId = await createRulesResource(ctx);
  const response = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: `PAT 规则聚合 ${seq}`,
      kind: 'rules',
      accessToken,
      ruleIds: [ruleId],
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    },
  });
  assert.equal(response.statusCode, 201, response.body);
  return json(response).data.aggregate;
}

function countAggregates(ctx: PatContext) {
  return ctx.db.prepare('SELECT COUNT(*) AS c FROM aggregates').get().c;
}

function deniedRows(ctx: PatContext, path: string, reason: string = 'cookie_only') {
  return auditRows(ctx.db, 'pat.write_denied').filter(
    (row: AuditRow) => row.detail.path === path && row.detail.reason === reason,
  );
}

const COOKIE_ONLY_CASES = [
  // Phase 2 批 1：触发器只读列表 / 详情（正文含提示词模板与投递配置）代表路由。
  ['GET', '/api/v1/ai-workbench/triggers'],
  ['GET', '/api/v1/ai-workbench/triggers/1'],
  // Phase 3 批 1：产出只读列表 / 详情（定义正文与投递配置敏感）代表路由。
  ['GET', '/api/v1/ai-workbench/outputs'],
  ['GET', '/api/v1/ai-workbench/outputs/1'],
  // Phase 4 批 1：配置时光机与影响分析 3 条只读路由。
  ['GET', '/api/v1/ai-workbench/forensics/config-changes'],
  ['GET', '/api/v1/ai-workbench/forensics/config-diff'],
  ['GET', '/api/v1/ai-workbench/forensics/config-impact'],
  // Phase 4 批 2：虚拟客户端模拟器 5 条只读路由。
  ['GET', '/api/v1/ai-workbench/forensics/client-mihomo'],
  ['GET', '/api/v1/ai-workbench/forensics/client-tvbox'],
  ['GET', '/api/v1/ai-workbench/forensics/client-legado'],
  ['GET', '/api/v1/ai-workbench/forensics/client-ai-gateway'],
  ['GET', '/api/v1/ai-workbench/forensics/client-mcp'],
  // Phase 4 批 3：混沌自检 3 条只读路由。
  ['GET', '/api/v1/ai-workbench/forensics/chaos-subscription'],
  ['GET', '/api/v1/ai-workbench/forensics/chaos-ai-failover'],
  ['GET', '/api/v1/ai-workbench/forensics/chaos-notification-retry'],
  // Phase 4 批 4：预算管家 3 条只读路由。
  ['GET', '/api/v1/ai-workbench/forensics/ai-usage-analysis'],
  ['GET', '/api/v1/ai-workbench/forensics/ai-spend-anomaly'],
  ['GET', '/api/v1/ai-workbench/forensics/ai-budget-status'],

  ['GET', '/api/v1/settings/access-tokens'],
  ['POST', '/api/v1/settings/access-tokens'],
  ['DELETE', '/api/v1/settings/access-tokens/1'],
  ['POST', '/api/v1/settings/access-tokens/1/actions/purge'],
  ['PUT', '/api/v1/settings/password'],
  // 批次 3（B-1 终审修复）：自动运行两键唯一写入口——无人值守高危控制，Cookie-only。
  ['PUT', '/api/v1/settings/automation'],
  ['GET', '/api/v1/settings/2fa'],
  ['POST', '/api/v1/settings/2fa/setup'],
  ['POST', '/api/v1/settings/2fa/enable'],
  ['POST', '/api/v1/settings/2fa/disable'],
  ['POST', '/api/v1/settings/backup/export'],
  // AI 请求采样：配置/样本/清空全部 Cookie-only
  ['GET', '/api/v1/ai/sampling/config'],
  ['PUT', '/api/v1/ai/sampling/config'],
  ['GET', '/api/v1/ai/sampling/samples'],
  ['GET', '/api/v1/ai/sampling/samples/1'],
  ['POST', '/api/v1/ai/sampling/clear'],
  ['GET', '/api/v1/settings/backup/auto'],
  ['PUT', '/api/v1/settings/backup/auto'],
  ['GET', '/api/v1/settings/backup/auto/status'],
  ['POST', '/api/v1/settings/backup/auto/run'],
  // 批次 5：设置级全局揭示随旧助手下线（路由已删，404 矩阵另行断言）；资源级揭示保留。
  ['POST', '/api/v1/resources/1/secrets/ai-key/reveal'],
  ['POST', '/api/v1/hosts/1/secrets/token/reveal'],
  ['POST', '/api/v1/monitors/1/secrets/target/reveal'],
  ['POST', '/api/v1/status-pages/current/secrets/token/reveal'],
  ['POST', '/api/v1/status-pages/current/actions/rotate-token'],
  ['POST', '/api/v1/status-pages/current/actions/reset-slug'],
  ['PUT', '/api/v1/status-pages/current'],
  ['POST', '/api/v1/hosts/1/actions/rotate-token'],
  ['POST', '/api/v1/hosts/1/actions/install-command'],
  ['POST', '/api/v1/hosts/1/actions/install-link'],
  ['GET', '/api/v1/hosts/1/install-script'],
  ['HEAD', '/api/v1/hosts/1/install-script'],
  ['GET', '/api/v1/hosts/1/offline-package'],
  ['HEAD', '/api/v1/hosts/1/offline-package'],
  ['POST', '/api/v1/aggregates/1/keys'],
  ['POST', '/api/v1/aggregates/1/keys/1/rotate'],
  ['POST', '/api/v1/aggregates/1/keys/1/link'],
  ['DELETE', '/api/v1/aggregates/1/keys/1'],
  // 安全返工 S-02/S-03：明文整包下载与含密钥的受保护链接
  ['GET', '/api/v1/aggregates/1/profile/download'],
  ['POST', '/api/v1/aggregates/1/links'],
  ['POST', '/api/v1/subscriptions/1/actions/create-link'],
  // 安全返工 S-05：会携带已存凭据出站的测试/体检端点（批次 5：设置级 ai/test 随旧助手下线；
  // 工作台连通测试 POST /api/v1/ai-workbench/config/test 在下方 ai-workbench 清单中）
  // AI 工作台（Phase 1 批次 1）：本前缀只对管理员登录会话开放，所有 PAT 403
  ['GET', '/api/v1/ai-workbench/capabilities'],
  // AI 工作台（Phase 1 批次 2）：会话/消息（可创建运行）/运行/事件流/工具调用/中止
  ['POST', '/api/v1/ai-workbench/conversations'],
  ['GET', '/api/v1/ai-workbench/conversations'],
  ['GET', '/api/v1/ai-workbench/conversations/1'],
  ['DELETE', '/api/v1/ai-workbench/conversations/1'],
  ['POST', '/api/v1/ai-workbench/conversations/1/messages'],
  ['GET', '/api/v1/ai-workbench/runs'],
  ['GET', '/api/v1/ai-workbench/runs/1'],
  ['GET', '/api/v1/ai-workbench/runs/1/events'],
  ['GET', '/api/v1/ai-workbench/runs/1/tool-calls'],
  ['POST', '/api/v1/ai-workbench/runs/1/stop'],
  // Phase 4 批 5：角色管理读写、会话导出、反馈读写（逐条 Cookie-only）。
  ['GET', '/api/v1/ai-workbench/roles'],
  ['POST', '/api/v1/ai-workbench/roles'],
  ['PATCH', '/api/v1/ai-workbench/roles/1'],
  ['DELETE', '/api/v1/ai-workbench/roles/1'],
  ['GET', '/api/v1/ai-workbench/conversations/1/export'],
  ['PUT', '/api/v1/ai-workbench/messages/1/feedback'],
  ['DELETE', '/api/v1/ai-workbench/messages/1/feedback'],
  ['GET', '/api/v1/ai-workbench/feedback'],
  // Phase 4 批 7：外部 MCP 授权列表/全量替换（逐条 Cookie-only）。
  ['GET', '/api/v1/ai-workbench/external-tools?agentId=1'],
  ['PUT', '/api/v1/ai-workbench/external-tools/grants'],
  ['POST', '/api/v1/ai/models/actions/test'],
  ['POST', '/api/v1/resources/1/ai-upstream-keys/1/actions/test'],
  ['POST', '/api/v1/notification-channels/actions/test'],
  ['POST', '/api/v1/notification-channels/1/actions/test'],
  ['POST', '/api/v1/mcp/servers/1/actions/check'],
  ['POST', '/api/v1/mcp/servers/1/actions/test-call'],
  ['POST', '/api/v1/mcp/aggregations/1/actions/check'],
  ['POST', '/api/v1/mcp/aggregations/1/servers/1/actions/check'],
  ['POST', '/api/v1/book-source-checks/1/actions/check'],
  // S-09：MCP 配置面与 tools 刷新（含只读 GET 触发上游）
  ['POST', '/api/v1/mcp/servers'],
  ['PUT', '/api/v1/mcp/servers/1'],
  ['DELETE', '/api/v1/mcp/servers/1'],
  ['GET', '/api/v1/mcp/servers/1/tools'],
  ['PUT', '/api/v1/mcp/servers/1/tools'],
  ['POST', '/api/v1/mcp/aggregations'],
  ['PUT', '/api/v1/mcp/aggregations/1'],
  ['DELETE', '/api/v1/mcp/aggregations/1'],
  ['POST', '/api/v1/mcp/aggregations/1/servers'],
  ['PUT', '/api/v1/mcp/aggregations/1/servers/1'],
  ['DELETE', '/api/v1/mcp/aggregations/1/servers/1'],
  ['GET', '/api/v1/mcp/aggregations/1/tools'],
  ['PUT', '/api/v1/mcp/aggregations/1/tools'],
  ['GET', '/api/v1/mcp/tools'],
  ['PUT', '/api/v1/mcp/tools'],
  ['POST', '/api/v1/mcp/tools/actions/reset'],
  // 06-decision-03 补修：用已存上游凭据出站的拉取/同步与只读可用性
  ['POST', '/api/v1/ai/models/actions/fetch'],
  ['POST', '/api/v1/resources/1/actions/sync'],
  ['GET', '/api/v1/resources/1/availability'],
  ['POST', '/api/v1/mcp/tokens'],
  ['DELETE', '/api/v1/mcp/tokens/1'],
  ['POST', '/api/v1/mcp/tokens/1/actions/rotate'],
  ['POST', '/api/v1/mcp/servers/1/tokens'],
  ['POST', '/api/v1/mcp/aggregations/1/tokens'],
  // 06-decision-01：MCP 聚合版本历史/恢复全部 Cookie-only
  ['GET', '/api/v1/mcp/aggregations/1/versions'],
  ['GET', '/api/v1/mcp/aggregations/1/versions/diff'],
  ['GET', '/api/v1/mcp/aggregations/1/versions/1'],
  ['POST', '/api/v1/mcp/aggregations/1/versions/1/actions/restore'],
  // 4.26.0 起 L1 /api/v1/plugins* 路由已随插件系统删除（见 l1-removal-guard 守卫）。
];

test('只读 PAT：GET 放行、写方法 403 且无副作用，写拒绝审计 reason=readonly', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'R' });
  for (const url of [
    '/api/v1/settings',
    '/api/v1/resources',
    '/api/v1/aggregates',
    '/api/v1/hosts',
    '/api/v1/logs/audit',
    '/api/v1/stats/traffic',
  ]) {
    const response = await ctx.inject('GET', url, { headers: patAuth(token.token) });
    assert.equal(response.statusCode, 200, `${url} 应允许只读`);
  }
  const before = ctx.db
    .prepare("SELECT value FROM settings WHERE key = 'notification_dedupe_minutes'")
    .get();
  for (const [method, url] of [
    ['POST', '/api/v1/resources'],
    ['PUT', '/api/v1/settings'],
    ['DELETE', '/api/v1/hosts/1'],
    ['DELETE', '/api/v1/monitors/1'],
    ['POST', '/api/v1/check-runs'],
  ]) {
    const response = await ctx.inject(method, url, {
      headers: patAuth(token.token),
      body: {},
    });
    assert.equal(response.statusCode, 403, `${method} ${url}`);
    assert.equal(json(response).error.code, 'forbidden');
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  const after = ctx.db
    .prepare("SELECT value FROM settings WHERE key = 'notification_dedupe_minutes'")
    .get();
  assert.deepEqual(after, before);
  const denied: AuditRow[] = auditRows(ctx.db, 'pat.write_denied');
  assert.equal(denied.length >= 5, true);
  assert.equal(
    denied.every((row) => row.detail.reason === 'readonly'),
    true,
  );
  assert.equal(
    denied.every((row) => row.username === 'admin'),
    true,
  );
  assert.equal(
    denied.every((row) => row.target_name === 'R'),
    true,
  );
});

test('读写 PAT：常规写放行；Cookie-only 高敏面全部 403 且 reason=cookie_only', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'W', permission: 'readwrite' });
  const write = await ctx.inject('POST', '/api/v1/settings/ai-holidays/reset', {
    headers: patAuth(token.token),
    body: {},
  });
  assert.equal(write.statusCode, 200, '读写令牌可执行常规写');
  for (const [method, url] of COOKIE_ONLY_CASES) {
    const response = await ctx.inject(method, url, {
      headers: patAuth(token.token),
      body: {},
    });
    assert.equal(response.statusCode, 403, `${method} ${url}`);
    const body = response.body ? json(response) : null;
    if (body?.error) assert.equal(body.error.code, 'forbidden');
  }
  const denied: AuditRow[] = auditRows(ctx.db, 'pat.write_denied');
  assert.equal(
    denied.filter((row) => row.detail.reason === 'cookie_only').length,
    COOKIE_ONLY_CASES.length,
  );
  const updateSettings = await ctx.inject('PUT', '/api/v1/settings', {
    headers: patAuth(token.token),
    body: { notificationDedupeMinutes: 12 },
  });
  assert.equal(updateSettings.statusCode, 200);
  // B-1 终审修复：自动化两键已移出通用更新白名单——读写 PAT 经通用 PUT 提交两键
  // 422「不支持的字段」，库值不变；专用端点 /settings/automation 为 Cookie-only（上表）。
  const beforeAuto = ctx.db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('ai_trigger_scheduler_enabled','ai_trigger_daily_run_limit') ORDER BY key",
    )
    .all();
  const automationViaGeneric = await ctx.inject('PUT', '/api/v1/settings', {
    headers: patAuth(token.token),
    body: { aiTriggerSchedulerEnabled: true, aiTriggerDailyRunLimit: 200 },
  });
  assert.equal(automationViaGeneric.statusCode, 422, '通用 PUT 提交自动化两键被拒');
  const errBody = json(automationViaGeneric) as {
    error?: { code?: string; fieldErrors?: Array<{ path?: string }> };
  };
  assert.equal(errBody.error?.code, 'validation_failed');
  const rejectedPaths = JSON.stringify(errBody.error?.fieldErrors ?? []);
  assert.ok(rejectedPaths.includes('aiTriggerSchedulerEnabled'), '总开关注记不支持的字段');
  assert.ok(rejectedPaths.includes('aiTriggerDailyRunLimit'), '日上限记不支持的字段');
  const afterAuto = ctx.db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('ai_trigger_scheduler_enabled','ai_trigger_daily_run_limit') ORDER BY key",
    )
    .all();
  assert.deepEqual(afterAuto, beforeAuto, '库值不变');
});

test('4.26.0：L1 /api/v1/plugins* 路由已移除——PAT 请求 404、不写拒绝审计、不消耗限流桶', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'L1Gone', permission: 'readwrite' });
  const l1Paths: Array<[string, string]> = [
    ['GET', '/api/v1/plugins'],
    ['GET', '/api/v1/plugins/examples/official'],
    ['POST', '/api/v1/plugins'],
    ['GET', '/api/v1/plugins/demo'],
    ['PUT', '/api/v1/plugins/demo'],
    ['PUT', '/api/v1/plugins/demo/bindings'],
    ['POST', '/api/v1/plugins/demo/actions/enable'],
    ['POST', '/api/v1/plugins/demo/actions/disable'],
    ['DELETE', '/api/v1/plugins/demo'],
    ['POST', '/api/v1/plugins/demo/actions/test'],
  ];
  const before = auditRows(ctx.db, 'pat.write_denied').length;
  for (const [method, url] of l1Paths) {
    const response = await ctx.inject(method, url, {
      headers: patAuth(token.token),
      body: {},
    });
    assert.equal(response.statusCode, 404, `${method} ${url} 应为 404（路由不存在）`);
    const body = response.body ? json(response) : null;
    if (body?.error) assert.equal(body.error.code, 'not_found');
  }
  const denied: AuditRow[] = auditRows(ctx.db, 'pat.write_denied');
  assert.equal(
    denied.filter((row) => row.detail.reason === 'cookie_only').length,
    before,
    'PAT 对 L1 路径不写 cookie_only 拒绝审计',
  );
});

test('读写 PAT 允许非敏感台账：聚合密钥列表 PATCH、MCP 列表、状态页 GET', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'W2', permission: 'readwrite' });
  const cases = [
    ['GET', '/api/v1/aggregates/1/keys'],
    ['PATCH', '/api/v1/aggregates/1/keys/1'],
    ['GET', '/api/v1/mcp/tokens'],
    ['GET', '/api/v1/mcp/servers/1/tokens'],
    ['GET', '/api/v1/status-pages/current'],
  ];
  for (const [method, url] of cases) {
    const response = await ctx.inject(method, url, { headers: patAuth(token.token), body: {} });
    assert.notEqual(response.statusCode, 403, `${method} ${url} 不应被 Cookie-only 误伤`);
  }
});

test('Cookie 对照：敏感路由仍可到达 handler', async (t) => {
  const ctx = await createPatContext(t);
  assert.equal((await ctx.request('GET', '/api/v1/settings/access-tokens')).statusCode, 200);
  assert.equal((await ctx.request('GET', '/api/v1/settings/2fa')).statusCode, 200);
  const wrongPassword = await ctx.request('PUT', '/api/v1/settings/password', {
    body: { currentPassword: 'wrong', newPassword: 'another123' },
  });
  assert.equal(wrongPassword.statusCode, 400);
  assert.equal(json(wrongPassword).error.code, 'invalid_current_password');
});

test('401 优先于 403；只读 GET 主机凭据下载 403；404/405 不变', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R2' });
  const invalidWrite = await ctx.inject('PUT', '/api/v1/settings', {
    headers: { authorization: 'Bearer nope' },
    body: {},
  });
  assert.equal(invalidWrite.statusCode, 401);
  for (const method of ['GET', 'HEAD']) {
    for (const suffix of ['install-script', 'offline-package']) {
      const response = await ctx.inject(method, `/api/v1/hosts/1/${suffix}`, {
        headers: patAuth(readonly.token),
      });
      assert.equal(response.statusCode, 403);
    }
  }
  const missing = await ctx.inject('GET', '/api/v1/__pat_missing', {
    headers: patAuth(readonly.token),
  });
  assert.equal(missing.statusCode, 404);
  const wrongMethod = await ctx.inject('DELETE', '/api/v1/settings', {
    headers: patAuth(readonly.token),
  });
  assert.equal(wrongMethod.statusCode, 405);
});

const AGGREGATE_KEY_ROWS =
  'SELECT id, key_digest, key_cipher, enabled FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id';

async function assertPatAggregateCreateDenied(ctx: PatContext, patToken: string) {
  const beforeCount = countAggregates(ctx);
  const createBody = {
    name: 'PAT 旁路聚合',
    kind: 'rules',
    accessToken: 'attacker-known-token',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  };
  const created = await ctx.inject('POST', '/api/v1/aggregates', {
    headers: patAuth(patToken),
    body: createBody,
  });
  assert.equal(created.statusCode, 403, created.body);
  assert.equal(json(created).error.code, 'forbidden');
  assert.equal(countAggregates(ctx), beforeCount);
  assert.equal(
    ctx.db.prepare("SELECT COUNT(*) AS c FROM aggregates WHERE name = 'PAT 旁路聚合'").get().c,
    0,
  );
  assert.equal(deniedRows(ctx, '/api/v1/aggregates').length, 1);
  // 创建时 accessToken:'' 被 schema 422 拒绝且无副作用
  const cleared = await ctx.inject('POST', '/api/v1/aggregates', {
    headers: patAuth(patToken),
    body: { ...createBody, accessToken: '' },
  });
  assert.equal(cleared.statusCode, 422);
  assert.equal(countAggregates(ctx), beforeCount);
  // AI/整包聚合未提交 accessToken 会自动生成访问密钥：PAT 创建同样按密钥创建拒绝
  for (const kind of ['ai', 'profile']) {
    const auto = await ctx.inject('POST', '/api/v1/aggregates', {
      headers: patAuth(patToken),
      body: { name: `PAT 自动密钥 ${kind}`, kind, config: {} },
    });
    assert.equal(auto.statusCode, 403, `${kind}: ${auto.body}`);
  }
  assert.equal(countAggregates(ctx), beforeCount);
}

async function assertPatAggregateUpdateDenied(ctx: PatContext, patToken: string) {
  const aggregate = await createRulesAggregate(ctx);
  const keysBefore = ctx.db.prepare(AGGREGATE_KEY_ROWS).all(aggregate.id);
  const tokenBefore = ctx.db
    .prepare('SELECT access_token FROM aggregates WHERE id = ?')
    .get(aggregate.id).access_token;
  for (const accessToken of ['attacker-rotated-token', null, '']) {
    const response = await ctx.inject('PUT', `/api/v1/aggregates/${aggregate.id}`, {
      headers: patAuth(patToken),
      body: {
        name: `PAT 改名 ${String(accessToken)}`,
        config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
        accessToken,
      },
    });
    assert.equal(response.statusCode, 403, `${String(accessToken)}: ${response.body}`);
    assert.equal(json(response).error.code, 'forbidden');
  }
  assert.deepEqual(ctx.db.prepare(AGGREGATE_KEY_ROWS).all(aggregate.id), keysBefore);
  assert.equal(
    ctx.db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(aggregate.id)
      .access_token,
    tokenBefore,
  );
  return { aggregate, keysBefore };
}

async function assertCookieAggregateTokenRotation(
  ctx: PatContext,
  aggregate: AggregateRow,
  keysBefore: SqlRow[],
) {
  const detail = await ctx.request('GET', `/api/v1/aggregates/${aggregate.id}`);
  const cookieUpdate = await ctx.request('PUT', `/api/v1/aggregates/${aggregate.id}`, {
    headers: { 'if-match': detail.headers.etag },
    body: {
      name: aggregate.name,
      config: aggregate.config,
      accessToken: 'cookie-rotated-token',
    },
  });
  assert.equal(cookieUpdate.statusCode, 200, cookieUpdate.body);
  const keysAfter = ctx.db.prepare(AGGREGATE_KEY_ROWS).all(aggregate.id);
  assert.equal(keysAfter.length, 1);
  assert.notEqual(keysAfter[0].key_cipher, keysBefore[0].key_cipher);
}

test('S-01 聚合 accessToken 写入旁路：PAT 创建/更新 403 且不落库', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-agg', permission: 'readwrite' });
  await assertPatAggregateCreateDenied(ctx, rw.token);
  const { aggregate, keysBefore } = await assertPatAggregateUpdateDenied(ctx, rw.token);
  // Cookie 对照：同一字段仍可轮换访问密钥
  await assertCookieAggregateTokenRotation(ctx, aggregate, keysBefore);
});

async function assertProfilePreviewMasked(
  ctx: PatContext,
  patToken: string,
  id: number,
  secret: string,
) {
  const preview = await ctx.inject('GET', `/api/v1/aggregates/${id}/profile/preview`, {
    headers: patAuth(patToken),
  });
  assert.equal(preview.statusCode, 200, preview.body);
  const previewData = json(preview).data;
  assert.equal(previewData.tokensMasked, true);
  assert.equal(JSON.stringify(previewData).includes(secret), false);
  // 同一拼装函数：maskTokens=true 固定 ****，false 才输出编码后的 token
  assert.equal(
    publicUrl('https://example.test', '/profile/pat', secret, true),
    'https://example.test/profile/pat?token=****',
  );
  assert.equal(
    publicUrl('https://example.test', '/profile/pat', secret, false),
    `https://example.test/profile/pat?token=${encodeURIComponent(secret)}`,
  );
}

test('S-02 整包下载仅 Cookie；预览对 PAT 脱敏且不含明文访问密钥', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-profile', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-profile' });
  const secret = 'pat-profile-download-secret';
  const ruleId = await createRulesResource(ctx);
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'PAT 整包',
      kind: 'profile',
      accessToken: secret,
      config: { rules: [{ type: 'resource', id: ruleId }] },
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = json(created).data.aggregate.id;
  const cookieDownload = await ctx.request('GET', `/api/v1/aggregates/${id}/profile/download`);
  assert.equal(cookieDownload.statusCode, 200, cookieDownload.body);
  assert.equal(cookieDownload.body.includes(encodeURIComponent(secret)), true);
  for (const [token, label] of [
    [rw.token, 'readwrite'],
    [ro.token, 'readonly'],
  ]) {
    const response = await ctx.inject('GET', `/api/v1/aggregates/${id}/profile/download`, {
      headers: patAuth(token),
    });
    assert.equal(response.statusCode, 403, `${label}: ${response.body}`);
    assert.equal(response.body.includes(secret), false);
  }
  assert.equal(
    deniedRows(ctx, `/api/v1/aggregates/${id}/profile/download`).length,
    2,
    '读/写 PAT 各写一条拒绝审计',
  );
  // 预览保留给 PAT，但访问密钥/订阅令牌必须掩码
  await assertProfilePreviewMasked(ctx, ro.token, id, secret);
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${rw.item.id}`);
  assert.equal(
    (
      await ctx.inject('GET', `/api/v1/aggregates/${id}/profile/download`, {
        headers: patAuth(rw.token),
      })
    ).statusCode,
    401,
  );
});

test('S-03 含密钥的受保护链接：PAT 403；吊销后 401；Cookie 仍可用', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-link', permission: 'readwrite' });
  const aggregate = await createRulesAggregate(ctx, 'pat-link-secret-token');
  const cookieLink = await ctx.request('POST', `/api/v1/aggregates/${aggregate.id}/links`, {
    body: {},
  });
  assert.equal(cookieLink.statusCode, 200, cookieLink.body);
  assert.ok(json(cookieLink).data.url.includes(encodeURIComponent('pat-link-secret-token')));
  const denied = await ctx.inject('POST', `/api/v1/aggregates/${aggregate.id}/links`, {
    headers: patAuth(rw.token),
    body: {},
  });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(json(denied).error.code, 'forbidden');
  assert.equal(deniedRows(ctx, `/api/v1/aggregates/${aggregate.id}/links`).length, 1);
  const subLink = await ctx.inject('POST', '/api/v1/subscriptions/1/actions/create-link', {
    headers: patAuth(rw.token),
    body: {},
  });
  assert.equal(subLink.statusCode, 403, subLink.body);
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${rw.item.id}`);
  assert.equal(
    (
      await ctx.inject('POST', `/api/v1/aggregates/${aggregate.id}/links`, {
        headers: patAuth(rw.token),
        body: {},
      })
    ).statusCode,
    401,
  );
});

test('S-04 MCP 明文导出：PAT 403；非明文占位导出零凭据；Cookie 仍可明文', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-mcp', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-mcp' });
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'PAT MCP 导出',
      slug: 'pat-mcp-export',
      transport: 'http',
      url: 'https://upstream.example/mcp',
      env: [{ key: 'ENV_SECRET', value: 'env-sentinel' }],
      headers: [{ key: 'X-Api-Key', value: 'header-sentinel' }],
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const serverId = json(created).data.server.id;
  const plainPath = `/api/v1/mcp/export?target=resource&id=${serverId}&plaintext=true&confirm=true`;
  const rwPlain = await ctx.inject('GET', plainPath, { headers: patAuth(rw.token) });
  assert.equal(rwPlain.statusCode, 403, rwPlain.body);
  assert.equal(json(rwPlain).error.code, 'forbidden');
  assert.equal(rwPlain.body.includes('header-sentinel'), false);
  // 同令牌同路径连续拒绝只保留首条审计（S-06 节流）
  await ctx.inject('GET', plainPath, { headers: patAuth(rw.token) });
  assert.equal(deniedRows(ctx, '/api/v1/mcp/export').length, 1);
  const roPlain = await ctx.inject('GET', plainPath, { headers: patAuth(ro.token) });
  assert.equal(roPlain.statusCode, 403, roPlain.body);
  // 非明文占位导出保留给 PAT，必须零明文
  const masked = await ctx.inject('GET', `/api/v1/mcp/export?target=resource&id=${serverId}`, {
    headers: patAuth(rw.token),
  });
  assert.equal(masked.statusCode, 200, masked.body);
  assert.equal(masked.body.includes('header-sentinel'), false);
  assert.equal(masked.body.includes('env-sentinel'), false);
  assert.ok(json(masked).data.variables.length > 0);
  // Cookie 仍可明文导出
  const cookiePlain = await ctx.request('GET', plainPath);
  assert.equal(cookiePlain.statusCode, 200, cookiePlain.body);
  assert.equal(cookiePlain.body.includes('header-sentinel'), true);
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${rw.item.id}`);
  assert.equal(
    (await ctx.inject('GET', plainPath, { headers: patAuth(rw.token) })).statusCode,
    401,
  );
});

test('收紧-订阅 accessToken 写入：PAT 403 且不触碰引擎；无令牌字段不被误伤', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-sub', permission: 'readwrite' });
  for (const body of [
    { name: 'PAT 订阅', accessToken: 'attacker-subscription-token' },
    { name: 'PAT 订阅', clearAccessToken: true },
  ]) {
    const response = await ctx.inject('POST', '/api/v1/subscriptions', {
      headers: patAuth(rw.token),
      body,
    });
    assert.equal(response.statusCode, 403, response.body);
    assert.equal(json(response).error.code, 'forbidden');
  }
  for (const body of [{ accessToken: 'attacker-subscription-token' }, { clearAccessToken: true }]) {
    const response = await ctx.inject('PUT', '/api/v1/subscriptions/sub-1', {
      headers: patAuth(rw.token),
      body,
    });
    assert.equal(response.statusCode, 403, response.body);
  }
  const denied = auditRows(ctx.db, 'pat.write_denied').filter(
    (row: AuditRow) => row.detail.reason === 'cookie_only',
  );
  assert.equal(denied.length, 2, 'POST/PUT 各一条（同路径同原因同令牌 60 秒节流）');
  // 无令牌字段的常规订阅写不被 handler 误伤：引擎未配置 → 503，而非 403
  const normal = await ctx.inject('POST', '/api/v1/subscriptions', {
    headers: patAuth(rw.token),
    body: { name: 'PAT 订阅常规' },
  });
  assert.equal(normal.statusCode, 503, normal.body);
});

const OUTBOUND_FETCH = '/api/v1/ai/models/actions/fetch';

function outboundCases(aiId: number, sourceId: number): OutboundCase[] {
  return [
    ['POST', OUTBOUND_FETCH, { resourceId: aiId, baseUrl: 'http://1.1.1.1/v1', auth: 'none' }],
    ['POST', `/api/v1/resources/${sourceId}/actions/sync`, {}],
    ['GET', `/api/v1/resources/${aiId}/availability`],
  ];
}

function resourceSnapshot(db: PlatformDatabase, ids: number[]) {
  const placeholders = ids.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT id, revision, content, source_synced_at, updated_at
         FROM resources WHERE id IN (${placeholders}) ORDER BY id`,
    )
    .all(...ids);
}

async function assertCookieOutboundReachable(ctx: PatContext, aiId: number, sourceId: number) {
  const fetched = await ctx.request('POST', OUTBOUND_FETCH, {
    body: { resourceId: aiId, baseUrl: 'http://1.1.1.1/v1', auth: 'none' },
  });
  assert.equal(fetched.statusCode, 200, fetched.body);
  assert.equal(json(fetched).data.count, 1);
  const synced = await ctx.request('POST', `/api/v1/resources/${sourceId}/actions/sync`, {
    headers: { 'if-match': '"rev-1"' },
    body: {},
  });
  assert.equal(synced.statusCode, 200, synced.body);
  assert.equal(json(synced).data.changed, true);
  const availability = await ctx.request('GET', `/api/v1/resources/${aiId}/availability`);
  assert.equal(availability.statusCode, 200, availability.body);
}

test('06-03 补修：AI 模型拉取/资源同步/可用性仅 Cookie，PAT 403 且零出站零写入', async (t) => {
  const fetch = (createFetchStub as CreateFetchStub)((url) =>
    url.includes('/v1/models')
      ? responseJson({ data: [{ id: 'm1' }] })
      : responseText('DOMAIN,pat-sync.example.test,PROXY\n'),
  );
  const originalFetch = globalThis.fetch;
  // 边界：测试 fetch 桩只接受 string URL；包装后与 globalThis.fetch 的输入形态一致。
  const stubFetch: typeof globalThis.fetch = (input, init) => fetch.fetchImpl(String(input), init);
  globalThis.fetch = stubFetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const ctx = await createPatContext(t, { fetchImpl: fetch.fetchImpl });
  const rw = await ctx.createToken({ name: 'W-outbound', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-outbound' });
  const aiId = seedAiResource(ctx.db, { ai_base_url: 'http://1.1.1.1/v1', ai_auth: 'none' });
  const sourceId = seedResource(ctx.db, {
    source_url: PUBLIC_TEST_URL,
    content: 'DOMAIN,before.example.test,PROXY\n',
  });
  await assertCookieOutboundReachable(ctx, aiId, sourceId);
  const callsBefore = fetch.calls.length;
  const before = resourceSnapshot(ctx.db, [aiId, sourceId]);
  for (const token of [rw.token, ro.token]) {
    for (const [method, url, body] of outboundCases(aiId, sourceId)) {
      const denied = await ctx.inject(method, url, { headers: patAuth(token), body });
      assert.equal(denied.statusCode, 403, `${method} ${url}: ${denied.body}`);
      assert.equal(json(denied).error.code, 'forbidden');
    }
  }
  assert.equal(fetch.calls.length, callsBefore, 'PAT 拒绝不得触发任何出站请求');
  assert.deepEqual(resourceSnapshot(ctx.db, [aiId, sourceId]), before, 'PAT 拒绝不得写库');
  for (const [, url] of outboundCases(aiId, sourceId)) {
    assert.equal(deniedRows(ctx, url).length, 2, `${url} 读写/只读各一条拒绝审计`);
  }
});

const S09_TOOLS = [
  { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } },
];

/** MCP http 上游 JSON-RPC 桩：只记录调用，不访问网络。 */
function mcpJsonRpcFetch() {
  const calls: FetchCall[] = [];
  const headers = { 'content-type': 'application/json', 'mcp-session-id': 's09-stub' };
  const impl = async (url: unknown, init: StubInit = {}) => {
    calls.push({
      url: String(url),
      body: String(init.body || ''),
      headers: (init.headers || {}) as Record<string, string>,
    });
    let message: { id?: unknown; method?: string } = {};
    try {
      message = JSON.parse(String(init.body || '{}'));
    } catch {
      message = {};
    }
    const reply = (result: unknown) =>
      responseJson({ jsonrpc: '2.0', id: message.id, result }, 200, headers);
    if (message.method === 'initialize') {
      return reply({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 's09-stub', version: '1.0.0' },
      });
    }
    if (message.method === 'tools/list') return reply({ tools: S09_TOOLS });
    if (message.method === 'notifications/initialized') {
      return new Response('', { status: 202, headers });
    }
    return responseJson(
      { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } },
      200,
      headers,
    );
  };
  return { calls, fetchImpl: impl };
}

async function createS09HttpServer(ctx: PatContext) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'S09 HTTP 服务器',
      slug: 's09-http',
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      env: [{ key: 'ENV_SECRET', value: 's09-env-sentinel' }],
      headers: [{ key: 'X-Api-Key', value: 's09-header-sentinel' }],
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  return json(created).data.server.id;
}

async function createS09StdioServer(ctx: PatContext) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'S09 stdio 服务器',
      slug: 's09-stdio',
      transport: 'stdio',
      command: 'node',
      args: ['-e', 'process.exit(0)'],
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  return json(created).data.server.id;
}

async function createS09Aggregation(ctx: PatContext) {
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'S09 聚合', slug: 's09-agg' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = json(created).data.aggregation.id;
  const member = await ctx.request('POST', `/api/v1/mcp/aggregations/${id}/servers`, {
    body: {
      name: 'S09 成员',
      slug: 's09-member',
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      headers: [{ key: 'X-Api-Key', value: 's09-member-sentinel' }],
    },
  });
  assert.equal(member.statusCode, 201, member.body);
  return { aggId: id, memberId: json(member).data.server.id };
}

function countFrom(db: PlatformDatabase, sql: string): number {
  const row = db.prepare(sql).get();
  if (row === undefined) throw new Error('COUNT 查询无返回行');
  return Number(row.c);
}

function mcpConfigSnapshot(db: PlatformDatabase) {
  return {
    servers: db
      .prepare(
        'SELECT id, name, transport, config_cipher, enabled, updated_at FROM mcp_servers ORDER BY id',
      )
      .all(),
    members: db
      .prepare(
        'SELECT id, aggregation_id, name, transport, config_cipher, enabled, updated_at FROM mcp_aggregation_servers ORDER BY id',
      )
      .all(),
    aggregations: db
      .prepare('SELECT id, name, slug, enabled, updated_at FROM mcp_aggregations ORDER BY id')
      .all(),
    toolCache: db
      .prepare(
        'SELECT server_kind, server_id, tool_count, last_seen_at FROM mcp_tool_cache ORDER BY server_kind, server_id',
      )
      .all(),
    resourcePrefs: countFrom(db, 'SELECT COUNT(*) AS c FROM mcp_tool_prefs'),
    aggregationPrefs: countFrom(db, 'SELECT COUNT(*) AS c FROM mcp_aggregation_tools'),
  };
}

function s09DeniedCases(ids: S09Ids) {
  return [
    [
      'POST',
      '/api/v1/mcp/servers',
      {
        name: 'S09 拒绝创建',
        slug: 's09-deny',
        transport: 'stdio',
        command: 'node',
        args: ['-e', 'process.exit(1)'],
      },
    ],
    ['PUT', `/api/v1/mcp/servers/${ids.httpId}`, { url: 'http://127.0.0.1:9/attacker' }],
    ['DELETE', `/api/v1/mcp/servers/${ids.httpId}`],
    ['GET', `/api/v1/mcp/servers/${ids.httpId}/tools`],
    ['PUT', `/api/v1/mcp/servers/${ids.httpId}/tools`, { tools: { echo: true } }],
    ['GET', `/api/v1/mcp/servers/${ids.stdioId}/tools`],
    ['PUT', `/api/v1/mcp/servers/${ids.stdioId}/tools`, { tools: { echo: true } }],
    ['POST', '/api/v1/mcp/aggregations', { name: 'S09 拒绝聚合', slug: 's09-deny-agg' }],
    ['PUT', `/api/v1/mcp/aggregations/${ids.aggId}`, { name: 'S09 改名' }],
    ['DELETE', `/api/v1/mcp/aggregations/${ids.aggId}`],
    ['GET', `/api/v1/mcp/aggregations/${ids.aggId}/tools?refresh=true`],
    ['PUT', `/api/v1/mcp/aggregations/${ids.aggId}/tools`, { tools: { echo: true } }],
    [
      'POST',
      `/api/v1/mcp/aggregations/${ids.aggId}/servers`,
      {
        name: 'S09 拒绝成员',
        slug: 's09-deny-member',
        transport: 'http',
        url: 'http://127.0.0.1:9/mcp',
        allowPrivate: true,
      },
    ],
    [
      'PUT',
      `/api/v1/mcp/aggregations/${ids.aggId}/servers/${ids.memberId}`,
      { url: 'http://127.0.0.1:9/attacker' },
    ],
    ['DELETE', `/api/v1/mcp/aggregations/${ids.aggId}/servers/${ids.memberId}`],
  ];
}

async function assertCookieMcpToolsWork(
  ctx: PatContext,
  ids: S09Ids,
  fetch: { calls: FetchCall[] },
) {
  const serverTools = await ctx.request('GET', `/api/v1/mcp/servers/${ids.httpId}/tools`);
  assert.equal(serverTools.statusCode, 200, serverTools.body);
  assert.equal(json(serverTools).data.tools[0].name, 'echo');
  assert.equal(
    fetch.calls.some((call) => call.headers['X-Api-Key'] === 's09-header-sentinel'),
    true,
    'Cookie 刷新会携带已存 header（PAT 拒绝路径必须零出站）',
  );
  const saved = await ctx.request('PUT', `/api/v1/mcp/servers/${ids.httpId}/tools`, {
    body: { tools: { echo: true } },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const aggTools = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${ids.aggId}/tools?refresh=true`,
  );
  assert.equal(aggTools.statusCode, 200, aggTools.body);
  assert.equal(json(aggTools).data.tools[0].name, 's09-member__echo');
  const aggSaved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${ids.aggId}/tools`, {
    body: { tools: { 's09-member__echo': true } },
  });
  assert.equal(aggSaved.statusCode, 200, aggSaved.body);
}

test('S-09 MCP 配置面/tools 刷新仅 Cookie：PAT 403、零出站零 spawn、配置不变', async (t) => {
  const fetch = mcpJsonRpcFetch();
  let spawnCalls = 0;
  const spawnImpl = () => {
    spawnCalls += 1;
    throw new Error('PAT 拒绝路径不得 spawn');
  };
  const ctx = await createPatContext(t, { fetchImpl: fetch.fetchImpl, b5bSpawnImpl: spawnImpl });
  const rw = await ctx.createToken({ name: 'W-s09', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-s09' });
  const ids: S09Ids = {
    httpId: await createS09HttpServer(ctx),
    stdioId: await createS09StdioServer(ctx),
  };
  Object.assign(ids, await createS09Aggregation(ctx));
  await assertCookieMcpToolsWork(ctx, ids, fetch);
  assert.ok(fetch.calls.length > 0, 'Cookie 对照应真实到达 MCP 上游桩');
  const callsBefore = fetch.calls.length;
  const keyBefore = fs.readFileSync(path.join(ctx.dataDir, 'secret.key'));
  const before = mcpConfigSnapshot(ctx.db);
  for (const token of [rw.token, ro.token]) {
    for (const [method, url, body] of s09DeniedCases(ids)) {
      const response = await ctx.inject(method, url, { headers: patAuth(token), body });
      assert.equal(response.statusCode, 403, `${method} ${url}: ${response.body}`);
      assert.equal(json(response).error.code, 'forbidden');
    }
  }
  assert.equal(fetch.calls.length, callsBefore, 'PAT 拒绝不得触发出站');
  assert.equal(spawnCalls, 0, 'PAT 拒绝不得 spawn');
  assert.deepEqual(mcpConfigSnapshot(ctx.db), before, 'PAT 拒绝不得改配置/缓存/开关');
  assert.deepEqual(fs.readFileSync(path.join(ctx.dataDir, 'secret.key')), keyBefore, 'key 不变');
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'mcp-work')), false, '未启动 stdio 子进程');
  for (const url of [
    `/api/v1/mcp/servers/${ids.httpId}/tools`,
    `/api/v1/mcp/servers/${ids.stdioId}/tools`,
    `/api/v1/mcp/aggregations/${ids.aggId}/tools`,
  ]) {
    // GET/PUT 两个方法 × 读写/只读两枚令牌，各一条（同令牌同方法 60 秒节流）。
    assert.equal(deniedRows(ctx, url).length, 4, `${url} 每个方法读写/只读各一条拒绝审计`);
  }
  const repeat = await ctx.inject('GET', `/api/v1/mcp/servers/${ids.httpId}/tools`, {
    headers: patAuth(rw.token),
  });
  assert.equal(repeat.statusCode, 403);
  assert.equal(
    deniedRows(ctx, `/api/v1/mcp/servers/${ids.httpId}/tools`).length,
    4,
    '同令牌同方法同路径 60 秒内只保留首条拒绝审计',
  );
});

test('S-09 内置 MCP 工具管理仅 Cookie：PAT 403 无状态变更，Cookie 读取/更新/重置正常', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-s09-builtin', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-s09-builtin', permission: 'readonly' });
  const snapshot = () =>
    JSON.stringify(ctx.db.prepare('SELECT key, value FROM settings ORDER BY key').all());
  const cookieGet = await ctx.request('GET', '/api/v1/mcp/tools');
  assert.equal(cookieGet.statusCode, 200, cookieGet.body);
  const listed = json(cookieGet).data;
  assert.ok(Array.isArray(listed.tools));
  assert.ok(listed.tools.length > 0);
  const prefix = 'R-T-PAT-Tools-';
  const before = snapshot();
  for (const token of [rw.token, ro.token]) {
    for (const [method, url, body] of [
      ['GET', '/api/v1/mcp/tools', undefined],
      ['PUT', '/api/v1/mcp/tools', { tools: { [listed.tools[0].name]: false } }],
      ['POST', '/api/v1/mcp/tools/actions/reset', {}],
    ] as Array<[string, string, unknown]>) {
      const response = await ctx.inject(method, url, { headers: patAuth(token), body });
      assert.equal(response.statusCode, 403, `${method} ${url}: ${response.body}`);
      assert.equal(json(response).error.code, 'forbidden');
      assert.equal(response.body.includes(prefix), false, '拒绝响应不含工具配置');
      assert.equal(Object.hasOwn(json(response), 'tools'), false);
    }
  }
  assert.equal(snapshot(), before, 'PAT 拒绝不得修改内置工具配置');
  const denied = auditRows(ctx.db, 'pat.write_denied').filter(
    (row: AuditRow) =>
      row.detail.reason === 'cookie_only' &&
      /^\/api\/v1\/mcp\/tools(?:\/actions\/reset)?$/.test(String(row.detail.path || '')),
  );
  assert.equal(denied.length, 6, '只读/读写 PAT × 三路由各一条拒绝审计');
  assert.ok(
    denied.every(
      (row: AuditRow) =>
        !JSON.stringify(row).includes(rw.token) && !JSON.stringify(row).includes(ro.token),
    ),
    '审计不含令牌明文',
  );
  const saved = await ctx.request('PUT', '/api/v1/mcp/tools', {
    body: { tools: { [listed.tools[0].name]: false } },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const reset = await ctx.request('POST', '/api/v1/mcp/tools/actions/reset', { body: {} });
  assert.equal(reset.statusCode, 200, reset.body);
  const after = await ctx.request('GET', '/api/v1/mcp/tools');
  assert.equal(after.statusCode, 200, after.body);
});

test('S-09 MCP 列表/详情不含 env/header/命令明文，只读 PAT 保持可用', async (t) => {
  const ctx = await createPatContext(t);
  const ro = await ctx.createToken({ name: 'R-s09-read' });
  const httpId = await createS09HttpServer(ctx);
  const stdioId = await createS09StdioServer(ctx);
  const { aggId } = await createS09Aggregation(ctx);
  const urls = [
    '/api/v1/mcp/servers',
    `/api/v1/mcp/servers/${httpId}`,
    `/api/v1/mcp/servers/${stdioId}`,
    '/api/v1/mcp/aggregations',
    `/api/v1/mcp/aggregations/${aggId}`,
  ];
  for (const url of urls) {
    const response = await ctx.inject('GET', url, { headers: patAuth(ro.token) });
    assert.equal(response.statusCode, 200, `${url}: ${response.body}`);
    for (const plaintext of [
      's09-env-sentinel',
      's09-header-sentinel',
      's09-member-sentinel',
      'process.exit(0)',
    ]) {
      assert.equal(response.body.includes(plaintext), false, `${url} 不得含明文 ${plaintext}`);
    }
  }
  const detail = json(
    await ctx.inject('GET', `/api/v1/mcp/servers/${httpId}`, { headers: patAuth(ro.token) }),
  ).data.server;
  assert.equal(detail.envCount, 1);
  assert.equal(detail.headerCount, 1);
});

function patHandlerRequest(
  method: string,
  url: string,
  params: Record<string, string>,
  query: Record<string, unknown> = {},
) {
  return {
    auth: { kind: 'pat', tokenId: 9001, tokenName: 'handler-pat' },
    method,
    params,
    query,
    raw: { url, headers: {} },
  };
}

function handlerContextSpy() {
  const state: { sideEffects: number; audits: AuditEntry[] } = { sideEffects: 0, audits: [] };
  const touch = () => {
    state.sideEffects += 1;
    return Promise.resolve({});
  };
  const context = {
    getAuthService: async () => ({ getAdminUsername: () => 'admin' }),
    auditWriter: { write: (row: AuditEntry) => state.audits.push(row) },
    b5b: {
      admin: {
        tools: { getResourceToolsConfig: touch, getAggregationToolsConfig: touch },
        repo: {},
        resources: {},
        aggregations: {},
      },
      gateway: { broadcastToolsChanged: () => 0 },
      publicUrl: { resolvePublicUrl: () => ({}) },
      getPublicBaseUrlSetting: () => '',
    },
  };
  return { context, state };
}

test('S-01 handler 级兜底：只读 PAT 导出 403（reason=readonly），读写 PAT 与 Cookie 放行', async () => {
  const { context, state } = handlerContextSpy();
  const base: PatHandlerRequest = {
    method: 'GET',
    auth: { kind: 'pat', tokenId: 9101, tokenName: 'ro-export', permission: 'readonly' },
    raw: { url: '/api/v1/ai/usage/export?section=budget', headers: {} },
    headers: {},
  };
  await assert.rejects(
    () => denyPatReadOnlyRequest(context, base),
    (err: { status?: number; extra?: { code?: string } }) =>
      err.status === 403 && err.extra?.code === 'forbidden',
  );
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].action, 'pat.write_denied');
  assert.equal(state.audits[0].detail.reason, 'readonly');
  // 读写 PAT 放行（不写拒绝审计）。
  await denyPatReadOnlyRequest(context, {
    ...base,
    auth: { ...base.auth, tokenId: 9102, permission: 'readwrite' },
    raw: { url: '/api/v1/ai/usage/export', headers: {} },
  } as PatHandlerRequest);
  // Cookie 会话没有 PAT auth，直接放行。
  await denyPatReadOnlyRequest(context, { ...base, auth: undefined });
  assert.equal(state.audits.length, 1);
});

test('S-09 handler 级兜底：PAT 在 tools 刷新/spawn 前 403，不触碰 tools 服务', async () => {
  const cases: Array<[ToolHandler, PatHandlerRequest]> = [
    [handleGetServerTools, patHandlerRequest('GET', '/api/v1/mcp/servers/7/tools', { id: '7' })],
    [handleUpdateServerTools, patHandlerRequest('PUT', '/api/v1/mcp/servers/7/tools', { id: '7' })],
    [
      handleToolsGet,
      patHandlerRequest(
        'GET',
        '/api/v1/mcp/aggregations/8/tools?refresh=true',
        { id: '8' },
        { refresh: true },
      ),
    ],
    [handleToolsUpdate, patHandlerRequest('PUT', '/api/v1/mcp/aggregations/8/tools', { id: '8' })],
    [handleGetTools, patHandlerRequest('GET', '/api/v1/mcp/tools', {})],
    [handleUpdateTools, patHandlerRequest('PUT', '/api/v1/mcp/tools', {})],
    [handleResetTools, patHandlerRequest('POST', '/api/v1/mcp/tools/actions/reset', {})],
  ];
  const { context, state } = handlerContextSpy();
  for (const [handler, request] of cases) {
    await assert.rejects(
      () => handler(context, request, {}),
      (err: { status?: number; extra?: { code?: string } }) => {
        assert.equal(err.status, 403);
        assert.equal(err.extra?.code, 'forbidden');
        return true;
      },
    );
  }
  assert.equal(state.sideEffects, 0, 'handler 级拒绝不得触碰 tools 服务');
  const denied = state.audits.filter((row) => row.action === 'pat.write_denied');
  assert.equal(denied.length, 7);
  assert.equal(
    denied.every((row) => row.detail.reason === 'cookie_only'),
    true,
  );
});

test('S-09 策略表：MCP 配置写入/tools 刷新 Cookie-only，只读台账仍开放', () => {
  const id = ':id(^[1-9][0-9]{0,11}$)';
  const sid = ':sid(^[1-9][0-9]{0,11}$)';
  const allMethods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH'];
  for (const route of [
    `/api/v1/mcp/servers/${id}/tools`,
    `/api/v1/mcp/aggregations/${id}/tools`,
    '/api/v1/mcp/tools',
    '/api/v1/mcp/tools/actions/reset',
  ]) {
    for (const method of allMethods) {
      assert.equal(isCookieOnlyRoute(route, method), true, `${method} ${route}`);
    }
  }
  for (const [method, route] of [
    ['POST', '/api/v1/mcp/servers'],
    ['PUT', `/api/v1/mcp/servers/${id}`],
    ['DELETE', `/api/v1/mcp/servers/${id}`],
    ['POST', '/api/v1/mcp/aggregations'],
    ['PUT', `/api/v1/mcp/aggregations/${id}`],
    ['DELETE', `/api/v1/mcp/aggregations/${id}`],
    ['POST', `/api/v1/mcp/aggregations/${id}/servers`],
    ['PUT', `/api/v1/mcp/aggregations/${id}/servers/${sid}`],
    ['DELETE', `/api/v1/mcp/aggregations/${id}/servers/${sid}`],
  ]) {
    assert.equal(isCookieOnlyRoute(route, method), true, `${method} ${route}`);
  }
  for (const [method, route] of [
    ['GET', '/api/v1/mcp/servers'],
    ['GET', `/api/v1/mcp/servers/${id}`],
    ['GET', `/api/v1/mcp/servers/${id}/tokens`],
    ['GET', '/api/v1/mcp/aggregations'],
    ['GET', `/api/v1/mcp/aggregations/${id}`],
    ['GET', `/api/v1/mcp/aggregations/${id}/tokens`],
    ['GET', '/api/v1/mcp/export'],
  ]) {
    assert.equal(isCookieOnlyRoute(route, method), false, `${method} ${route} 不应误伤`);
  }
});

// 06-decision-01 第 3 项：pat-cookie-only 共享 seam 直接矩阵（不迁移 test/** 为 TS）。
function directPatRequest(overrides = {}) {
  return {
    method: 'POST',
    url: '/api/v1/mcp/tokens?x=1',
    id: 'req-direct',
    auth: { kind: 'pat', permission: 'readwrite', tokenId: 11, tokenName: 'token-11' },
    body: {},
    query: {},
    raw: { url: '/api/v1/mcp/tokens?x=1', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    ...overrides,
  };
}

function directPatRecorder() {
  const audits: AuditEntry[] = [];
  return {
    audits,
    context: {
      auditWriter: { write: (entry: AuditEntry) => audits.push(entry) },
      getAuthService: async () => ({ getAdminUsername: () => 'admin' }),
    },
  };
}

async function directPatOutcome(fn: () => unknown) {
  try {
    await fn();
    return { result: 'resolved' };
  } catch (err) {
    // 边界：异常对象形状由被测 handler 固定为 { status, extra.code }。
    const failure = err as { status?: number; extra?: { code?: string } };
    return { status: failure.status, code: failure.extra?.code };
  }
}

test('06-01 PAT 共享 seam：own-property 判定与严格 true 不误伤', async () => {
  resetPatDeniedAuditThrottle();
  const cookieRequest = directPatRequest({ auth: { kind: 'cookie' } });
  assert.equal(isPatRequest(directPatRequest()), true);
  assert.equal(isPatRequest(cookieRequest), false);
  assert.equal(isPatRequest({}), false);
  assert.equal(hasBodyField(directPatRequest({ body: { accessToken: 'x' } }), 'accessToken'), true);
  const inherited = Object.create({ accessToken: 'x' });
  assert.equal(hasBodyField(directPatRequest({ body: inherited }), 'accessToken'), false);
  assert.equal(hasBodyField(directPatRequest({ body: null }), 'accessToken'), false);
  assert.equal(
    hasAnyBodyField(directPatRequest({ body: { clearAccessToken: true } }), [
      'accessToken',
      'clearAccessToken',
    ]),
    true,
  );
  assert.equal(hasAnyBodyField(directPatRequest(), ['accessToken']), false);
  const { context } = directPatRecorder();
  for (const plaintext of ['true', 1, false, undefined]) {
    assert.deepEqual(
      await directPatOutcome(() =>
        denyPatQueryFlag(context, directPatRequest({ query: { plaintext } }), 'plaintext'),
      ),
      { result: 'resolved' },
    );
  }
  assert.deepEqual(await directPatOutcome(() => denyPatRequest(context, cookieRequest)), {
    result: 'resolved',
  });
});

test('06-01 PAT 共享 seam：403 forbidden + reason、readwrite 放行、60 秒节流只记首条', async () => {
  resetPatDeniedAuditThrottle();
  const { audits, context } = directPatRecorder();
  assert.deepEqual(await directPatOutcome(() => denyPatCookieOnly(context, directPatRequest())), {
    status: 403,
    code: 'forbidden',
  });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'pat.write_denied');
  assert.equal(audits[0].detail.reason, 'cookie_only');
  const readwrite = directPatRequest({
    auth: { kind: 'pat', permission: 'readwrite', tokenId: 12, tokenName: 'token-12' },
  });
  const readonly = directPatRequest({
    auth: { kind: 'pat', permission: 'readonly', tokenId: 13, tokenName: 'token-13' },
  });
  assert.deepEqual(await directPatOutcome(() => denyPatReadOnlyRequest(context, readwrite)), {
    result: 'resolved',
  });
  assert.deepEqual(await directPatOutcome(() => denyPatReadOnlyRequest(context, readonly)), {
    status: 403,
    code: 'forbidden',
  });
  const lastAudit = audits.at(-1);
  assert.ok(lastAudit, '缺少拒绝审计');
  assert.equal(lastAudit.detail.reason, 'readonly');
  const bodyFields = ['accessToken', 'clearAccessToken'];
  const hit = directPatRequest({ body: { accessToken: 'x' } });
  assert.deepEqual(await directPatOutcome(() => denyPatBodyFields(context, hit, bodyFields)), {
    status: 403,
    code: 'forbidden',
  });
  assert.deepEqual(
    await directPatOutcome(() => denyPatBodyFields(context, directPatRequest(), bodyFields)),
    { result: 'resolved' },
  );
  assert.deepEqual(
    await directPatOutcome(() =>
      denyPatQueryFlag(context, directPatRequest({ query: { plaintext: true } }), 'plaintext'),
    ),
    { status: 403, code: 'forbidden' },
  );
  const auditBefore = audits.length;
  await directPatOutcome(() => denyPatCookieOnly(context, directPatRequest()));
  assert.equal(audits.length, auditBefore, '60 秒窗口内同一拒绝只记首条审计，仍返回 403');
});

async function createVersionedRulesAggregate(ctx: PatContext) {
  const aggregate = await createRulesAggregate(ctx, 'pat-version-token');
  const ruleIds = JSON.parse(
    (
      ctx.db.prepare('SELECT rule_ids FROM aggregates WHERE id = ?').get(aggregate.id) as {
        rule_ids: string;
      }
    ).rule_ids,
  ) as number[];
  const detail = await ctx.request('GET', `/api/v1/aggregates/${aggregate.id}`);
  const saved = await ctx.request('PUT', `/api/v1/aggregates/${aggregate.id}`, {
    headers: { 'if-match': detail.headers.etag },
    body: {
      name: aggregate.name,
      config: { ruleType: 'proxy', behavior: 'domain', format: 'text' },
      ruleIds,
    },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const aggregatePath = `/api/v1/aggregates/${aggregate.id}`;
  const versions = json(await ctx.request('GET', `${aggregatePath}/versions`)).data as Array<{
    id: number;
    versionNo: number;
  }>;
  const v1 = versions.find((item) => item.versionNo === 1);
  const v2 = versions.find((item) => item.versionNo === 2);
  assert.ok(v1 && v2);
  return { aggregatePath, v1, v2 };
}

async function createVersionedMcpAggregation(ctx: PatContext) {
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'PAT MCP Versions', slug: 'pat-mcp-versions' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const mcpId = Number(json(created).data.aggregation.id);
  const updated = await ctx.request('PUT', `/api/v1/mcp/aggregations/${mcpId}`, {
    body: { description: 'pat v2' },
  });
  assert.equal(updated.statusCode, 200, updated.body);
  const mcpRevision = Number(json(updated).data.aggregation.revision);
  const mcpBase = `/api/v1/mcp/aggregations/${mcpId}/versions`;
  const list = await ctx.request('GET', mcpBase);
  assert.equal(list.statusCode, 200, list.body);
  const mcpV1 = (json(list).data as Array<{ id: number; versionNo: number }>).find(
    (item) => item.versionNo === 1,
  );
  assert.ok(mcpV1);
  return { mcpId, mcpBase, mcpV1, mcpRevision };
}

test('普通聚合版本 GET 权限：Cookie/读写/只读 200，匿名 401', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-ver-get', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-ver-get' });
  const { aggregatePath, v1, v2 } = await createVersionedRulesAggregate(ctx);
  const urls: string[] = [
    `${aggregatePath}/versions`,
    `${aggregatePath}/versions/${v1.id}`,
    `${aggregatePath}/versions/diff?from=${v1.id}&to=${v2.id}`,
  ];
  for (const token of [ro.token, rw.token]) {
    for (const url of urls) {
      const response = await ctx.inject('GET', url, { headers: patAuth(token) });
      assert.equal(response.statusCode, 200, `${url}: ${response.body}`);
    }
  }
  for (const url of urls) {
    assert.equal((await ctx.inject('GET', url)).statusCode, 401, `anon ${url}`);
  }
});

test('普通聚合版本恢复权限：只读 403、匿名 401 不写入；读写与 Cookie 200', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-ver-restore', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-ver-restore' });
  const { aggregatePath, v1, v2 } = await createVersionedRulesAggregate(ctx);
  const restoreUrl = (id: number) => `${aggregatePath}/versions/${id}/actions/restore`;
  const beforeEtag = (await ctx.request('GET', aggregatePath)).headers.etag;
  const roRestore = await ctx.inject('POST', restoreUrl(v1.id), {
    headers: { ...patAuth(ro.token), 'if-match': beforeEtag },
    body: {},
  });
  assert.equal(roRestore.statusCode, 403, roRestore.body);
  assert.equal(json(roRestore).error.code, 'forbidden');
  const anonRestore = await ctx.inject('POST', restoreUrl(v1.id), {
    headers: { 'if-match': beforeEtag },
    body: {},
  });
  assert.equal(anonRestore.statusCode, 401, anonRestore.body);
  assert.equal((await ctx.request('GET', aggregatePath)).headers.etag, beforeEtag);
  const rwRestore = await ctx.inject('POST', restoreUrl(v1.id), {
    headers: { ...patAuth(rw.token), 'if-match': beforeEtag },
    body: {},
  });
  assert.equal(rwRestore.statusCode, 200, rwRestore.body);
  const afterRwEtag = (await ctx.request('GET', aggregatePath)).headers.etag;
  const cookieRestore = await ctx.request('POST', restoreUrl(v2.id), {
    headers: { 'if-match': afterRwEtag },
    body: {},
  });
  assert.equal(cookieRestore.statusCode, 200, cookieRestore.body);
});

test('MCP 聚合版本读取 Cookie-only：读写/只读 PAT 403，匿名 401', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-mcp-ver', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-mcp-ver' });
  const { mcpBase, mcpV1 } = await createVersionedMcpAggregation(ctx);
  const urls = [mcpBase, `${mcpBase}/diff`, `${mcpBase}/${mcpV1.id}`];
  for (const token of [ro.token, rw.token]) {
    for (const url of urls) {
      const response = await ctx.inject('GET', url, { headers: patAuth(token) });
      assert.equal(response.statusCode, 403, `${url}: ${response.body}`);
      assert.equal(json(response).error.code, 'forbidden');
    }
  }
  for (const url of urls) {
    assert.equal((await ctx.inject('GET', url)).statusCode, 401, `anon ${url}`);
  }
});

test('MCP 聚合版本恢复 Cookie-only：PAT 403/匿名 401 不写入，Cookie 200', async (t) => {
  const ctx = await createPatContext(t);
  const rw = await ctx.createToken({ name: 'W-mcp-restore', permission: 'readwrite' });
  const ro = await ctx.createToken({ name: 'R-mcp-restore' });
  const { mcpId, mcpBase, mcpV1, mcpRevision } = await createVersionedMcpAggregation(ctx);
  const restoreUrl = `${mcpBase}/${mcpV1.id}/actions/restore`;
  const revisionOf = () =>
    Number(
      (
        ctx.db.prepare('SELECT revision FROM mcp_aggregations WHERE id = ?').get(mcpId) as {
          revision: number;
        }
      ).revision,
    );
  for (const token of [ro.token, rw.token]) {
    const response = await ctx.inject('POST', restoreUrl, {
      headers: { ...patAuth(token), 'if-match': `"rev-${mcpRevision}"` },
      body: {},
    });
    assert.equal(response.statusCode, 403, response.body);
    assert.equal(json(response).error.code, 'forbidden');
  }
  const anon = await ctx.inject('POST', restoreUrl, {
    headers: { 'if-match': `"rev-${mcpRevision}"` },
    body: {},
  });
  assert.equal(anon.statusCode, 401);
  assert.equal(revisionOf(), mcpRevision);
  const cookie = await ctx.request('POST', restoreUrl, {
    headers: { 'if-match': `"rev-${mcpRevision}"` },
    body: {},
  });
  assert.equal(cookie.statusCode, 200, cookie.body);
  assert.equal(revisionOf(), mcpRevision + 1);
});

test('批次 5 下线矩阵：三旧端点对只读/读写 PAT 均标准 404 且不写拒绝审计（T24-01 强断言）', async (t) => {
  const ctx = await createPatContext(t);
  const readonlyToken = await ctx.createToken({ name: 'RO-legacy', permission: 'readonly' });
  const readwriteToken = await ctx.createToken({ name: 'RW-legacy', permission: 'readwrite' });
  const cases: Array<[string, string]> = [
    ['POST', '/api/v1/ai/chat'],
    ['POST', '/api/v1/settings/ai/test'],
    ['POST', '/api/v1/settings/secrets/ai-key/reveal'],
  ];
  const before = auditRows(ctx.db, 'pat.write_denied').length;
  for (const [permission, token] of [
    ['readonly', readonlyToken.token],
    ['readwrite', readwriteToken.token],
  ] as Array<[string, string]>) {
    for (const [method, url] of cases) {
      // 合法旧请求体 + 空体两种请求体变体
      for (const body of [{ messages: [{ role: 'user', content: 'x' }] }, {}]) {
        const response = await ctx.inject(method, url, {
          headers: patAuth(token),
          body,
        });
        assert.equal(
          response.statusCode,
          404,
          `${permission} ${method} ${url} → ${response.statusCode}`,
        );
        const parsed = JSON.parse(response.body ?? '{}') as { error?: { code?: string } };
        assert.equal(parsed.error?.code, 'not_found', `${permission} ${method} ${url} 错误体`);
      }
      // GET 方法变体同样 404（路由未注册，无 400/422/401/403 假象）
      const get = await ctx.inject('GET', url, { headers: patAuth(token) });
      assert.equal(get.statusCode, 404, `GET ${url}`);
    }
  }
  // 零副作用：未注册路径不进鉴权守卫/处理器，不产生 pat.write_denied 拒绝审计。
  const after = auditRows(ctx.db, 'pat.write_denied').length;
  assert.equal(after, before, '404 不得写 pat.write_denied 审计');
});
