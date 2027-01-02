import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { QUOTA_ERROR_CODE_LIST } from '../src/modules/b5a/gateway/quota.js';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';
import { OPENAPI_OPERATIONS } from './helpers/structure-baseline.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET_PATTERNS = ['hk_', 'spt_', 'sk-', 'Bearer '];
const LEGACY_ROUTE_MARKERS = [
  '/api/hosts',
  '/api/monitors',
  '/api/monitors/status-page',
  '/api/resources',
  '/api/aggregates',
  '/api/auth/',
  '/api/settings',
  '/api/logs/',
  '/api/stats/',
  '/api/v1/ping',
  '/api/v1/secure',
];
const SCHEMA_NAMES = Object.keys(API_SCHEMAS);

type SchemaNode = {
  [key: string]: unknown;
  required: string[];
  properties: Record<string, SchemaNode>;
  items?: SchemaNode;
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
};
type ContentNode = { [key: string]: unknown; schema: SchemaNode };
type ResponseNode = { [key: string]: unknown; content: Record<string, ContentNode> };
type OperationNode = {
  [key: string]: unknown;
  operationId?: string;
  requestBody: { content: Record<string, ContentNode> };
  responses: Record<string, ResponseNode>;
};
type PathItemNode = {
  [key: string]: unknown;
  post: OperationNode;
  get: OperationNode;
  put: OperationNode;
  delete: OperationNode;
};
type OpenApiDocument = {
  [key: string]: unknown;
  openapi: string;
  info: { title: string; version: string };
  servers?: unknown;
  paths: Record<string, PathItemNode>;
  components: { schemas: Record<string, SchemaNode> };
};
type GeneratorRun = {
  openApiText: string;
  typesText: string;
  typesFiles: string[];
  apiReferenceText: string;
};
// B3a+B3b+B3c+B4+B5a 96 路径 / 120 操作；B5b MCP 管理面新增 24 路径 / 37 操作；
// 4.8.0 备份自动化新增 3 路径 / 4 操作；4.11.0 AI 导出与采样新增 5 路径 / 6 操作；D 批 3/3 新增版本/归因/密钥报表路由；L2 插件宿主新增 17 路径 / 20 操作（4.26.3 后显示名 +1 路径/+1 操作）；4.26.0 移除 L1 7 路径 / 10 操作；批 2 PAT purge 新增 1 路径 / 1 操作；批 2 PAT purge 新增 1 路径 / 1 操作；订阅节点测速（迁移 015）新增 3 路径 / 4 操作；订阅节点测速（迁移 015）新增 3 路径 / 4 操作；AI 工作台批次 1 新增 1 路径 / 1 操作；AI 工作台批次 2 新增 1 路径 / 1 操作（访问日志汇总）；工作台运行时端点（conversations/runs 等 8 路径 / 10 操作）为并行批次的当前树增量；AI 工作台批次 4 新增配置读写（1 路径 / 2 操作）、连通测试与角色名单（各 1 路径 / 1 操作）；计数以 .quality/structure-baseline.json 为准（baseline:sync）。
const B3_PATHS = [
  // 批次 5：旧对话路径随旧助手下线删除；批次 6 新增规则审计（预期 193 路径 / 247 操作，基线 structure-baseline）。
  '/api/v1/ai/usage/keys',
  '/api/v1/ai/usage/export',
  '/api/v1/ai/sampling/config',
  '/api/v1/ai/sampling/samples',
  '/api/v1/ai/sampling/samples/{id}',
  '/api/v1/ai/sampling/clear',
  '/api/v1/ai-workbench/capabilities',
  '/api/v1/ai-workbench/conversations',
  '/api/v1/ai-workbench/conversations/{id}',
  '/api/v1/ai-workbench/conversations/{id}/messages',
  '/api/v1/ai-workbench/conversations/{id}/export',
  '/api/v1/ai-workbench/runs',
  '/api/v1/ai-workbench/runs/{id}',
  '/api/v1/ai-workbench/runs/{id}/events',
  '/api/v1/ai-workbench/runs/{id}/stop',
  '/api/v1/ai-workbench/runs/{id}/tool-calls',
  '/api/v1/ai-workbench/runs/{id}/plan',
  '/api/v1/ai-workbench/runs/{id}/plan/approve',
  // Phase 2 批 1（端点 17/18）：触发器只读列表 / 详情；触发器无独立写端点。
  '/api/v1/ai-workbench/triggers',
  '/api/v1/ai-workbench/triggers/{id}',
  '/api/v1/ai-workbench/outputs',
  '/api/v1/ai-workbench/outputs/{id}',
  '/api/v1/ai-workbench/proposals',
  '/api/v1/ai-workbench/proposals/{id}',
  '/api/v1/ai-workbench/proposals/{id}/approve',
  '/api/v1/ai-workbench/proposals/{id}/reject',
  '/api/v1/ai-workbench/proposals/{id}/cancel',
  '/api/v1/ai-workbench/capabilities/{toolName}',
  '/api/v1/ai-workbench/config',
  '/api/v1/ai-workbench/config/test',
  '/api/v1/ai-workbench/roles',
  '/api/v1/ai-workbench/roles/{id}',
  '/api/v1/ai-workbench/knowledge/search',
  '/api/v1/ai-workbench/feedback',
  '/api/v1/ai-workbench/messages/{id}/feedback',
  '/api/v1/ai-workbench/external-tools',
  '/api/v1/ai-workbench/external-tools/grants',
  // Phase 3 批 2：看板只读读数（1 路径 / 1 操作）+ 7 条取证 / 诊断只读路由（7 路径 / 7 操作）。
  '/api/v1/ai-workbench/outputs/{id}/readings',
  '/api/v1/ai-workbench/forensics/diagnose',
  '/api/v1/ai-workbench/forensics/access-errors',
  '/api/v1/ai-workbench/forensics/subscription-checks',
  '/api/v1/ai-workbench/forensics/ai-failures',
  '/api/v1/ai-workbench/forensics/mcp-checks',
  '/api/v1/ai-workbench/forensics/object-history',
  '/api/v1/ai-workbench/forensics/status-event',
  // Phase 4 批 1：配置时光机与影响分析 3 条只读路由。
  '/api/v1/ai-workbench/forensics/config-changes',
  '/api/v1/ai-workbench/forensics/config-diff',
  '/api/v1/ai-workbench/forensics/config-impact',
  // Phase 4 批 2：虚拟客户端模拟器 5 条只读路由。
  '/api/v1/ai-workbench/forensics/client-mihomo',
  '/api/v1/ai-workbench/forensics/client-tvbox',
  '/api/v1/ai-workbench/forensics/client-legado',
  '/api/v1/ai-workbench/forensics/client-ai-gateway',
  '/api/v1/ai-workbench/forensics/client-mcp',
  // Phase 4 批 3：混沌自检 3 条只读路由。
  '/api/v1/ai-workbench/forensics/chaos-subscription',
  '/api/v1/ai-workbench/forensics/chaos-ai-failover',
  '/api/v1/ai-workbench/forensics/chaos-notification-retry',
  // Phase 4 批 4：预算管家 3 条只读路由。
  '/api/v1/ai-workbench/forensics/ai-usage-analysis',
  '/api/v1/ai-workbench/forensics/ai-spend-anomaly',
  '/api/v1/ai-workbench/forensics/ai-budget-status',
  '/api/v1/ai-workbench/forensics/notification-channels',
  // 批次 3（N1）：自动运行面板 Cookie-only 独立端点。
  '/api/v1/settings/automation',
  '/api/v1/settings/access-tokens',
  '/api/v1/settings/access-tokens/{id}',
  '/api/v1/settings/access-tokens/{id}/actions/purge',
  '/api/v1/settings/backup/auto',
  '/api/v1/settings/backup/auto/run',
  '/api/v1/settings/backup/auto/status',
  '/api/v1/hosts',
  '/api/v1/hosts/{id}',
  '/api/v1/hosts/{id}/actions/install-command',
  '/api/v1/hosts/{id}/actions/install-link',
  '/api/v1/hosts/{id}/actions/rotate-token',
  '/api/v1/hosts/{id}/install-script',
  '/api/v1/hosts/{id}/metrics',
  '/api/v1/hosts/{id}/offline-package',
  '/api/v1/hosts/{id}/secrets/token/reveal',
  '/api/v1/monitors',
  '/api/v1/monitors/{id}',
  '/api/v1/monitors/{id}/enabled',
  '/api/v1/monitors/{id}/metrics',
  '/api/v1/monitors/{id}/secrets/target/reveal',
  '/api/v1/monitor-maintenance-windows',
  '/api/v1/monitor-maintenance-windows/{id}',
  '/api/v1/monitor-maintenance-windows/{id}/actions/end',
  '/api/v1/status-page-events',
  '/api/v1/status-page-events/{id}',
  '/api/v1/status-page-events/{id}/actions/progress',
  '/api/v1/status-pages/current',
  '/api/v1/status-pages/current/actions/reset-slug',
  '/api/v1/status-pages/current/actions/rotate-token',
  '/api/v1/status-pages/current/secrets/token/reveal',
  '/api/v1/aggregates',
  '/api/v1/aggregates/preview',
  '/api/v1/aggregates/{id}',
  '/api/v1/aggregates/{id}/actions/prepare-links',
  '/api/v1/aggregates/{id}/ai-budget',
  '/api/v1/aggregates/{id}/content-cache',
  '/api/v1/aggregates/{id}/enabled',
  '/api/v1/aggregates/{id}/keys',
  '/api/v1/aggregates/{id}/keys/{keyId}',
  '/api/v1/aggregates/{id}/keys/{keyId}/enabled',
  '/api/v1/aggregates/{id}/keys/{keyId}/rotate',
  '/api/v1/aggregates/{id}/keys/{keyId}/link',
  '/api/v1/aggregates/{id}/links',
  '/api/v1/aggregates/{id}/profile/download',
  '/api/v1/aggregates/{id}/profile/preview',
  '/api/v1/aggregates/{id}/speedtest',
  '/api/v1/aggregates/{id}/speedtest/history',
  '/api/v1/aggregates/{id}/speedtest/retest',
  '/api/v1/aggregates/{id}/versions',
  '/api/v1/aggregates/{id}/versions/{versionId}',
  '/api/v1/aggregates/{id}/versions/diff',
  '/api/v1/aggregates/{id}/versions/{versionId}/actions/restore',
  '/api/v1/ai/pricing/preview',
  '/api/v1/auth/login',
  '/api/v1/auth/login/2fa',
  '/api/v1/auth/logout',
  '/api/v1/auth/me',
  '/api/v1/auth/setup',
  '/api/v1/ai/models/actions/fetch',
  '/api/v1/ai/models/actions/test',
  '/api/v1/ai/usage',
  '/api/v1/book-source-checks',
  '/api/v1/book-source-checks/aggregate-preview',
  '/api/v1/book-source-checks/estimate',
  '/api/v1/book-source-checks/{hash}',
  '/api/v1/book-source-checks/{hash}/actions/check',
  '/api/v1/check-runs',
  '/api/v1/check-runs/{id}',
  '/api/v1/check-runs/{id}/actions/cancel',
  '/api/v1/check-runs/{id}/export',
  '/api/v1/subscription-checks/overview',
  '/api/v1/subscription-checks/{id}',
  '/api/v1/tvbox-checks/summary',
  '/api/v1/tvbox/preview',
  '/api/v1/logs/access',
  '/api/v1/logs/access/summary',
  '/api/v1/logs/access/{id}/attribution',
  '/api/v1/logs/audit',
  '/api/v1/logs/audit/export',
  '/api/v1/notification-channels',
  '/api/v1/notification-channels/actions/test',
  '/api/v1/notification-channels/{id}',
  '/api/v1/notification-channels/{id}/actions/test',
  '/api/v1/notification-channels/{id}/enabled',
  '/api/v1/notification-deliveries',
  '/api/v1/resources',
  '/api/v1/resources/import',
  '/api/v1/resources/validation',
  // 批次 6（01 §4.1 #1）：规则审计只读端点（+1 路径 / +1 操作，193/247）。
  '/api/v1/resources/rules-audit',
  '/api/v1/resources/{id}',
  '/api/v1/resources/{id}/actions/sync',
  '/api/v1/resources/{id}/ai-upstream-keys',
  '/api/v1/resources/{id}/ai-upstream-keys/order',
  '/api/v1/resources/{id}/ai-upstream-keys/{keyId}',
  '/api/v1/resources/{id}/ai-upstream-keys/{keyId}/actions/test',
  '/api/v1/resources/{id}/availability',
  '/api/v1/resources/{id}/duplicate',
  '/api/v1/resources/{id}/secrets/ai-key/reveal',
  '/api/v1/resources/{id}/tvbox-templates',
  '/api/v1/resources/{id}/tvbox-templates/preview',
  '/api/v1/resources/{id}/versions',
  '/api/v1/resources/{id}/versions/diff',
  '/api/v1/resources/{id}/versions/{versionId}/actions/restore',
  '/api/v1/rule-formats/preview',
  '/api/v1/settings',
  '/api/v1/settings/backup/export',
  '/api/v1/settings/2fa',
  '/api/v1/settings/2fa/setup',
  '/api/v1/settings/2fa/enable',
  '/api/v1/settings/2fa/disable',
  '/api/v1/settings/ai-holidays',
  '/api/v1/settings/ai-holidays/cache',
  '/api/v1/settings/ai-holidays/refresh',
  '/api/v1/settings/ai-holidays/reset',
  '/api/v1/settings/ai-holidays/source',
  // 批次 5：settings/ai/test 与 settings/secrets/ai-key/reveal 随旧助手下线删除
  '/api/v1/settings/password',
  '/api/v1/stats/traffic',
  '/api/v1/subscriptions',
  '/api/v1/subscriptions/overview',
  '/api/v1/subscriptions/preview',
  '/api/v1/subscriptions/{id}',
  '/api/v1/subscriptions/{id}/actions/create-link',
  '/api/v1/subscriptions/{id}/enabled',
  // B5b MCP 管理面（24 路径 / 37 操作）
  '/api/v1/mcp/aggregations',
  '/api/v1/mcp/aggregations/{id}',
  '/api/v1/mcp/aggregations/{id}/actions/check',
  '/api/v1/mcp/aggregations/{id}/servers',
  '/api/v1/mcp/aggregations/{id}/servers/{sid}',
  '/api/v1/mcp/aggregations/{id}/servers/{sid}/actions/check',
  '/api/v1/mcp/aggregations/{id}/tokens',
  '/api/v1/mcp/aggregations/{id}/versions',
  '/api/v1/mcp/aggregations/{id}/versions/{versionId}',
  '/api/v1/mcp/aggregations/{id}/versions/diff',
  '/api/v1/mcp/aggregations/{id}/versions/{versionId}/actions/restore',
  '/api/v1/mcp/aggregations/{id}/tools',
  '/api/v1/mcp/export',
  '/api/v1/mcp/preview',
  '/api/v1/mcp/profiles',
  '/api/v1/mcp/public-url',
  '/api/v1/mcp/servers',
  '/api/v1/mcp/servers/{id}',
  '/api/v1/mcp/servers/{id}/actions/check',
  '/api/v1/mcp/servers/{id}/actions/test-call',
  '/api/v1/mcp/servers/{id}/tokens',
  '/api/v1/mcp/servers/{id}/tools',
  '/api/v1/mcp/tokens',
  '/api/v1/mcp/tokens/{id}',
  '/api/v1/mcp/tokens/{id}/actions/rotate',
  '/api/v1/mcp/tokens/{id}/tools',
  '/api/v1/mcp/tools',
  '/api/v1/mcp/tools/actions/reset',
  // AI 工作台运行时端点（8 路径 / 10 操作，并行批次）
  // 插件系统 L1（7 路径 / 10 操作）
  // 插件系统 L2（17 路径 / 20 操作）
  '/api/v1/extensions/plugins',
  '/api/v1/extensions/plugins/preview',
  '/api/v1/extensions/plugins/check-updates',
  '/api/v1/extensions/plugins/{id}',
  '/api/v1/extensions/plugins/{id}/actions/start',
  '/api/v1/extensions/plugins/{id}/actions/stop',
  '/api/v1/extensions/plugins/{id}/actions/restart',
  '/api/v1/extensions/plugins/{id}/actions/enable',
  '/api/v1/extensions/plugins/{id}/actions/disable',
  '/api/v1/extensions/plugins/{id}/config',
  '/api/v1/extensions/plugins/{id}/upgrade',
  '/api/v1/extensions/plugins/{id}/rollback',
  '/api/v1/extensions/plugins/{id}/settings',
  '/api/v1/extensions/plugins/{id}/display-name',
  '/api/v1/extensions/plugins/{id}/logs',
  '/api/v1/extensions/plugins/{id}/logs/download',
  '/api/v1/extensions/plugins/{id}/ui-token',
];

let tempDirs: string[] = [];
let runs: GeneratorRun[] = [];

function runGenerator(outDir: string) {
  return spawnSync(process.execPath, ['scripts/contract/generate.ts', '--out', outDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function readText(file: string) {
  return fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
}

before(() => {
  tempDirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-contract-')));
  runs = tempDirs.map((dir) => {
    const result = runGenerator(dir);
    assert.equal(result.status, 0, result.stderr);
    const typesFiles = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.ts'))
      .sort();
    return {
      openApiText: fs.readFileSync(path.join(dir, 'openapi.json'), 'utf8'),
      typesText: typesFiles.map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n'),
      typesFiles,
      apiReferenceText: fs.readFileSync(path.join(dir, 'api-reference.md'), 'utf8'),
    };
  });
});

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('两次生成产物逐字节一致且与 committed 产物一致', () => {
  const [first, second] = runs;
  assert.equal(sha256(first.openApiText), sha256(second.openApiText));
  assert.equal(sha256(first.typesText), sha256(second.typesText));
  assert.equal(sha256(first.apiReferenceText), sha256(second.apiReferenceText));
  assert.equal(
    first.openApiText,
    readText('contracts/openapi.json'),
    'contracts/openapi.json 与重新生成不一致，请运行 npm run contract:generate',
  );
  assert.equal(
    first.typesText,
    readText('web/src/lib/contracts/generated.ts'),
    'generated.ts 与重新生成不一致，请运行 npm run contract:generate',
  );
  assert.equal(
    first.apiReferenceText,
    readText('docs/api-reference.md'),
    'docs/api-reference.md 与重新生成不一致，请运行 npm run contract:generate',
  );
  for (const run of runs) {
    assert.ok(run.openApiText.endsWith('\n'), 'openapi.json 需以换行结尾');
    assert.ok(run.typesText.endsWith('\n'), 'generated.ts 需以换行结尾');
    assert.ok(run.apiReferenceText.endsWith('\n'), 'api-reference.md 需以换行结尾');
    assert.ok(!/"servers"\s*:/.test(run.apiReferenceText), 'API 参考不得含 servers 字段');
    assert.ok(!run.apiReferenceText.includes('--insecure-ignore-tlog'));
  }
});

function assertOpenApiPaths(doc: OpenApiDocument) {
  assert.match(doc.openapi, /^3\.1/);
  const pkg = JSON.parse(readText('package.json'));
  assert.equal(doc.info.title, 'Subdeck API (v1)');
  assert.equal(doc.info.version, pkg.version);
  assert.equal(doc.servers, undefined);
  assert.deepEqual(Object.keys(doc.paths).sort(), [...B3_PATHS].sort());
  const operationCount = Object.values(doc.paths).reduce(
    (sum, pathItem) => sum + Object.keys(pathItem).length,
    0,
  );
  assert.equal(
    operationCount,
    OPENAPI_OPERATIONS,
    `B3a+B3b+B3c+B4+B5a+B5b+L2 必须恰有 ${OPENAPI_OPERATIONS} 条操作（${B3_PATHS.length} 条路径）`,
  );
  assert.equal(
    Object.keys(doc.paths).some((path) => path.startsWith('/deck')),
    false,
  );
  for (const legacy of LEGACY_ROUTE_MARKERS) {
    assert.equal(doc.paths[legacy], undefined, `不应生成旧业务/PoC 路由 ${legacy}`);
  }
  const setup = doc.paths['/api/v1/auth/setup'].post;
  assert.equal(setup.operationId, 'authSetup');
  assert.deepEqual(setup.requestBody.content['application/json'].schema, {
    $ref: '#/components/schemas/SetupRequest',
  });
  assert.deepEqual(setup.responses['201'].content['application/json'].schema, {
    $ref: '#/components/schemas/AuthUserResponse',
  });
  assert.deepEqual(setup.responses['409'].content['application/json'].schema, {
    $ref: '#/components/schemas/ApiError',
  });
  const logout = doc.paths['/api/v1/auth/logout'].post;
  assert.equal(logout.responses['204'].content, undefined, 'logout 204 不得有响应体');
  const me = doc.paths['/api/v1/auth/me'].get;
  assert.deepEqual(me.responses['200'].content['application/json'].schema, {
    $ref: '#/components/schemas/MeResponse',
  });
}

function assertApiErrorSchema(doc: OpenApiDocument) {
  const apiError = doc.components.schemas.ApiError.properties.error;
  assert.deepEqual(apiError.required, ['code', 'message', 'fieldErrors', 'requestId']);
  assert.equal(apiError.properties.fieldErrors.type, 'array');
  assert.deepEqual(apiError.properties.fieldErrors.items, {
    $ref: '#/components/schemas/FieldError',
  });
  assert.deepEqual(Object.keys(apiError.properties.details.properties).sort(), [
    'action',
    'activeRunId',
    'currentVersion',
    'fromVersion',
    'index',
    'length',
    'limit',
    'missing',
    'nextAllowedAt',
    'parameter',
    'period',
    'previousVersion',
    'reason',
    'reasons',
    'requiresConfirmation',
    'requiresDataLossConfirm',
    'requiresPermissionConfirm',
    'resetAt',
    'rolledBack',
    'status',
    'toVersion',
    'tool',
    'type',
    'used',
  ]);
}

function assertQuotaSchema(doc: OpenApiDocument) {
  const quotaError = doc.components.schemas.AiGatewayQuotaError;
  assert.ok(quotaError, '缺少 AiGatewayQuotaError schema');
  assert.deepEqual(quotaError.properties.code.enum, [...QUOTA_ERROR_CODE_LIST]);
  assert.deepEqual(quotaError.required, ['code', 'retryAfter']);
  assert.equal(quotaError.properties.retryAfter.type, 'integer');
  assert.equal(quotaError.properties.retryAfter.minimum, 1);
  assert.equal(quotaError.properties.retryAfter.maximum, 60);
}

function assertOpenApiComponents(doc: OpenApiDocument) {
  for (const name of SCHEMA_NAMES) {
    assert.ok(doc.components.schemas[name], `缺少 components.schemas.${name}`);
  }
  assertApiErrorSchema(doc);
  const meData = doc.components.schemas.MeResponse.properties.data;
  assert.ok(meData.required.includes('icpNumber'));
  assert.ok(meData.required.includes('policeNumber'));
  for (const name of [
    'SetupRequest',
    'LoginRequest',
    'AuthUserResponse',
    'MeResponse',
    'SettingsResponse',
    'HolidayCalendar',
    'AccessLogsResponse',
    'TrafficResponse',
  ]) {
    assert.ok(doc.components.schemas[name], `缺少 schema ${name}`);
  }
  const settings = doc.paths['/api/v1/settings'];
  assert.deepEqual(settings.get.responses['200'].content['application/json'].schema, {
    $ref: '#/components/schemas/SettingsResponse',
  });
  assert.deepEqual(settings.get.responses['401'].content['application/json'].schema, {
    $ref: '#/components/schemas/ApiError',
  });
  assert.equal(
    settings.put.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/SettingsUpdate',
  );
  const cache = doc.paths['/api/v1/settings/ai-holidays/cache'];
  assert.equal(cache.delete.responses['204'].content, undefined, 'DELETE cache 204 不得有响应体');
  // AC-12：公开 AI 网关配额错误码与 retryAfter 进入契约（公开 /ai 路径不在管理面 OpenAPI）。
  assertQuotaSchema(doc);
}

test('OpenAPI 3.1 只包含 B3a+B3b+B3c+B4+B5a+B5b+L2 全部路由与错误契约', () => {
  const doc = JSON.parse(runs[0].openApiText);
  assertOpenApiPaths(doc);
  assertOpenApiComponents(doc);
});

test('前端类型由 OpenAPI 生成并覆盖全部管理面 schema', () => {
  const types = runs[0].typesText;
  assert.match(types, /contracts\/openapi\.json/);
  assert.match(types, /npm run contract:generate/);
  for (const name of SCHEMA_NAMES) {
    assert.ok(
      types.includes(`export interface ${name} `) || types.includes(`export type ${name} `),
      `缺少类型 ${name}`,
    );
  }
  assert.match(types, /username: string/);
  assert.match(types, /password: string/);
  assert.match(types, /username: string \| null;/);
  assert.match(types, /icpNumber: string;/);
  assert.match(types, /policeNumber: string;/);
  assert.match(types, /index\?: number;/);
  assert.match(types, /hasMore: boolean/);
  assert.match(types, /fieldErrors: Array<FieldError>;/);
  assert.match(types, /requestId: string;/);
  for (const legacy of LEGACY_ROUTE_MARKERS) {
    assert.ok(!types.includes(legacy), `前端类型不应含旧业务/PoC 路由 ${legacy}`);
  }
});

test('产物不含疑似密钥模式', () => {
  for (const run of runs) {
    for (const text of [run.openApiText, run.typesText]) {
      for (const pattern of SECRET_PATTERNS) {
        assert.ok(!text.includes(pattern), `产物命中疑似密钥模式 ${pattern}`);
      }
    }
    for (const pattern of [
      /sk-[A-Za-z0-9]{20,}/,
      /\bpat_[A-Za-z0-9]{48}\b/,
      /hk_[A-Za-z0-9]{20,}/,
      /spt_[A-Za-z0-9]{20,}/,
      /BEGIN [A-Z ]*PRIVATE KEY/,
    ]) {
      assert.ok(!pattern.test(run.apiReferenceText), `API 参考命中疑似密钥模式 ${pattern}`);
    }
  }
});

test('web tsconfig 的 include 覆盖生成类型目录', () => {
  const tsconfig = JSON.parse(readText('web/tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  assert.ok(tsconfig.include.includes('src'));
});

test('生产依赖符合依赖治理约束', () => {
  const pkg = JSON.parse(readText('package.json'));
  const lock = JSON.parse(readText('package-lock.json'));
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
});

test('契约生成 --out 拒绝符号链接输出目录与父目录', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-contract-symlink-'));
  const real = path.join(base, 'real');
  fs.mkdirSync(real);
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link);
  try {
    const direct = runGenerator(link);
    assert.notEqual(direct.status, 0);
    assert.match(direct.stderr, /符号链接/);
    assert.deepEqual(fs.readdirSync(real), []);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('contract:check --root 在临时副本检测 API 参考/OpenAPI 漂移', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-api-check-'));
  try {
    for (const rel of [
      'contracts/openapi.json',
      'web/src/lib/contracts/generated.ts',
      'docs/api-reference.md',
    ]) {
      const target = path.join(dir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(REPO_ROOT, rel), target);
    }
    const run = () =>
      spawnSync(process.execPath, ['--no-warnings', 'scripts/contract/check.ts', '--root', dir], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(ok.stdout, /API 参考/);
    const docPath = path.join(dir, 'docs/api-reference.md');
    const original = fs.readFileSync(docPath);
    fs.writeFileSync(docPath, Buffer.concat([original, Buffer.from('\n漂移\n')]));
    const docFail = run();
    assert.notEqual(docFail.status, 0);
    assert.match(`${docFail.stdout}${docFail.stderr}`, /docs\/api-reference\.md/);
    fs.writeFileSync(docPath, original);
    const apiPath = path.join(dir, 'contracts/openapi.json');
    fs.writeFileSync(apiPath, Buffer.concat([fs.readFileSync(apiPath), Buffer.from('\n')]));
    const apiFail = run();
    assert.notEqual(apiFail.status, 0);
    assert.match(`${apiFail.stdout}${apiFail.stderr}`, /contracts\/openapi\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
