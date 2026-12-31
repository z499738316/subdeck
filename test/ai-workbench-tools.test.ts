/*
 * 只读工具层测试（Phase 1 批次 2，AC-08 / AC-09 前置，T7-01～T7-07）：
 * - 16 工具逐个分发成功：结果键集合 == 声明白名单（深比较、递归）；结果做敏感样式
 *   扫描（除 get_resource.content）0 命中；F23 点名字段（last.ip/tokenHint、审计
 *   ip/userAgent/username、AI 用量 keyMask/keyName/keyId、AI 模型上游地址）不出现在结果中；
 * - 负面：未注册名 / enabled=0 / stale=1 / risk=write（直改库）/ 不在策略 / 未知键 /
 *   类型不符 / 路径注入样式 / 负数 / 小数 / 超长 / 非 ASCII，各记一次失败且不产生业务调用；
 * - 近似名不分发；执行器抛错 → execution_failed；signal 已中止 → AbortError；
 * - 静态负面断言：tools/ 内无出站 / 子进程 / 设置读取 / 解密 / overview 汇总调用；
 * - 零变化断言：带待清理订阅与体检记录的夹具调用全部 16 工具，逐表行数不变。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  capabilitySchemaHash,
  syncCapabilityRegistry,
  type DeclaredCapability,
} from '../src/modules/ai-workbench/registry.js';
import {
  isReadonlyListTool,
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_NAMES,
  TOOL_OPERATIONS,
  type ToolName,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  TOOL_TEMPLATES,
  createToolDispatcher,
} from '../src/modules/ai-workbench/tools/dispatcher.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';
import type { ToolDispatcherDeps } from '../src/modules/ai-workbench/tools/ports.js';
import type { PlatformDatabase, SqlRow } from '../src/types/db.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_DIR = path.join(REPO_ROOT, 'src', 'modules', 'ai-workbench', 'tools');
const NOW = 1_766_600_000_000;
const ISO = (ms: number): string => new Date(ms).toISOString();
const ALL_TOOLS: readonly string[] = TOOL_NAMES;

/** 由冻结契约构造能力声明（toolName/身份/描述/schema/risk 全部取自 schemas.ts）。 */
function declaredCapabilities(): DeclaredCapability[] {
  return TOOL_NAMES.map((name) => {
    const operation = TOOL_OPERATIONS[name];
    const declaration = {
      tool: name,
      description: TOOL_DESCRIPTIONS[name],
      risk: 'read' as const,
      elevated: false,
      inputSchema: TOOL_INPUT_SCHEMAS[name],
    };
    return {
      toolName: name,
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      description: declaration.description,
      inputSchemaJson: JSON.stringify(TOOL_INPUT_SCHEMAS[name]),
      risk: 'read' as const,
      elevated: false,
      schemaHash: capabilitySchemaHash(declaration),
      // 批次 3（T-L-02）+ Phase 3 批 1：只读特例集合（list_triggers / list_outputs）
      // 为非路由来源（source='tool'，伪方法 PUT）。
      source: isReadonlyListTool(name, 'read', 'tool') ? ('tool' as const) : ('route' as const),
    };
  });
}

interface World {
  db: PlatformDatabase;
  deps: ToolDispatcherDeps;
  calls: Record<string, number>;
}

let throwOnAggregates = false;

type Calls = Record<string, number>;
/** 端口最后一次收到的查询参数（批次 6：锁定能力侧传参）。 */
const lastPortArgs: Record<string, Record<string, unknown>> = {};

function hitOf(calls: Calls): (key: string) => void {
  return (key: string) => {
    calls[key] = (calls[key] ?? 0) + 1;
  };
}

function recordArgs(key: string, args: Record<string, unknown>): void {
  lastPortArgs[key] = args;
}

/** 聚合端口替身夹具：名字/描述含地址语义，config/publicPath/slug 均不应出现在结果中。 */
const AGGREGATE_LIST_FIXTURE: unknown = {
  items: [
    {
      id: 3,
      slug: 'agg-secret-slug',
      name: '主聚合（含 https://agg.example.com 地址语义）',
      kind: 'substore',
      collection: 'col-3',
      config: {
        subscriptions: ['机场A', { name: '机场B' }],
        accessTokenHint: 'pat_should_not_leak',
      },
      ruleIds: [1],
      options: {},
      enabled: true,
      hidden: false,
      expiresAt: ISO(NOW + 86_400_000),
      revision: 4,
      createdAt: ISO(NOW - 1000),
      updatedAt: ISO(NOW - 500),
      subscriptions: ['机场A', '机场B'],
      publicPath: '/sub/agg-secret-slug',
      hasAccessToken: true,
      keyCount: 1,
      enabledKeyCount: 1,
    },
  ],
  pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
  meta: { formats: [], stats: {} },
};

/** 聚合详情夹具：config 含成员 id 与引用，用于断言成员名称投影。 */
const AGGREGATE_GET_FIXTURE: unknown = {
  aggregate: {
    id: 3,
    slug: 'agg-secret-slug',
    name: '主聚合',
    kind: 'substore',
    collection: 'col-3',
    config: {
      subscriptions: ['机场A', '机场B'],
      resourceIds: [11],
      customResourceIds: [12],
      rules: [{ name: 'r1', resourceId: 13 }],
    },
    ruleIds: [1],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    expiresAt: null,
    revision: 4,
    createdAt: ISO(NOW - 1000),
    updatedAt: ISO(NOW - 500),
    subscriptions: ['机场A', '机场B'],
  },
  revision: 4,
};

/** 主机夹具：name/last 内含 IP 与 tokenHint/series，均不应出现在结果中。 */
const HOSTS_LIST_FIXTURE: unknown = {
  items: [
    {
      id: 7,
      name: '网关主机 192.0.2.10',
      group: 'core',
      status: 'online',
      tokenHint: 'hk_should_not_leak',
      expiresAt: null,
      tags: ['edge'],
      lastSeenAt: ISO(NOW - 60_000),
      agentVersion: '1.2.3',
      last: {
        cpuPct: 12.5,
        cpuCores: 4,
        memTotalBytes: 16_000_000_000,
        memUsedBytes: 8_000_000_000,
        diskTotalBytes: 100_000_000_000,
        diskUsedBytes: 40_000_000_000,
        load1: 0.5,
        uptimeSeconds: 7200,
        ip: '198.51.100.42',
        os: 'debian',
      },
      series: [{ ts: NOW }],
    },
  ],
  total: 1,
  summary: {},
  agentLatestVersion: '1.2.3',
  tags: [],
  groups: [],
};

/** 监控夹具：name/targetSummary 含地址，不应出现在结果中。 */
const MONITORS_LIST_FIXTURE: unknown = {
  items: [
    {
      id: 9,
      name: '门户监控 https://portal.example.internal/health',
      group: 'prod',
      type: 'http',
      status: 'up',
      targetSummary: 'http://203.0.113.5:8080',
      enabled: true,
      lastCheckedAt: ISO(NOW - 30_000),
      lastResponseMs: 120,
      lastErrorType: '',
      availability24h: 99.5,
      availability30d: 99.9,
    },
  ],
  total: 1,
  summary: {},
  pingSupported: true,
  notifyMissing: false,
  statusPage: {},
};

/** 体检作业夹具：scope 含令牌样式，error.message 含 URL（归零后进结果）。 */
const CHECK_RUNS_FIXTURE: unknown = {
  data: [
    {
      id: 'run-abc123',
      type: 'subscription',
      status: 'finished',
      scope: { target: 'https://sub.example.com/sub?token=leak' },
      createdAt: ISO(NOW - 60_000),
      startedAt: ISO(NOW - 59_000),
      finishedAt: ISO(NOW - 58_000),
      cancelledAt: null,
      progress: { total: 3, checked: 3, percent: 100 },
      partial: false,
      summary: { ok: 2, failed: 1, skipped: 0 },
      error: { code: 'partial_failed', message: '1 个条目失败：见 https://err.example.com/x' },
    },
  ],
  pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
};

/** 审计夹具：ip/userAgent/username/detail/requestId 均不应出现在结果中。 */
const AUDIT_FIXTURE: unknown = {
  data: [
    {
      id: 5,
      createdAt: ISO(NOW - 10_000),
      action: 'resource.update',
      targetType: 'resource',
      targetId: 11,
      targetName: '规则资源（备注 https://wiki.example.com/guide）',
      detail: { secretDetail: 'should_not_leak' },
      username: 'admin',
      ip: '192.0.2.9',
      userAgent: 'Mozilla/5.0',
      requestId: 'req-1',
    },
  ],
  pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
};

/** 归因夹具：密钥掩码/名称/前缀与公开 slug 均不应出现在结果中（F23 / 取舍 3）。 */
const ATTRIBUTION_FIXTURE: unknown = {
  available: true,
  reason: '',
  request: {
    requestId: 'req-1',
    at: ISO(NOW - 5000),
    aggregateId: 3,
    aggregateName: '主聚合',
    aggregateSlug: 'agg-secret-slug',
    clientModel: 'gpt-test',
    protocol: 'anthropic',
    endpointType: 'messages',
    isStream: false,
    accessKeyId: 2,
    accessKeyName: '密钥甲',
    accessKeyMask: 'sk-test****',
    status: 502,
    errorCategory: 'upstream_error',
    durationMs: 900,
    responseType: 'json',
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0.01,
    costUnknown: 0,
  },
  candidates: [
    {
      index: 1,
      resourceId: 11,
      resourceName: 'AI 模型资源',
      resourceSlug: 'res-secret-slug',
      model: 'gpt-test',
      upstreamModel: 'gpt-internal',
      modelType: 'chat',
      targetType: 'resource',
      mode: 'rotate',
      priority: 1,
      weight: null,
      attempted: true,
      skipReason: '',
      attemptIndexes: [1],
    },
  ],
  attempts: [
    {
      index: 1,
      candidateIndex: 1,
      resourceId: 11,
      resourceName: 'AI 模型资源',
      resourceSlug: 'res-secret-slug',
      model: 'gpt-test',
      upstreamModel: 'gpt-internal',
      endpointType: 'messages',
      protocol: 'anthropic',
      upstreamKeyOrdinal: 1,
      upstreamKeyId: 8,
      upstreamKeyName: '上游密钥甲',
      upstreamKeyPrefix: 'sk-live-abcd',
      upstreamStatus: 502,
      errorCategory: 'upstream_error',
      durationMs: 900,
      retry: false,
      failover: false,
      result: 'error',
      streamError: false,
    },
  ],
  final: {
    clientStatus: 502,
    errorCategory: 'upstream_error',
    finalCandidateIndex: 1,
    finalAttemptIndex: 1,
    finalResourceId: 11,
    finalResourceName: 'AI 模型资源',
    finalResourceSlug: 'res-secret-slug',
    finalModel: 'gpt-test',
    finalUpstreamModel: 'gpt-internal',
    finalEndpointType: 'messages',
    finalUpstreamKeyOrdinal: 1,
    finalUpstreamKeyId: 8,
    finalUpstreamKeyName: '上游密钥甲',
    finalUpstreamKeyPrefix: 'sk-live-abcd',
    candidatesTotal: 1,
    attemptsTotal: 1,
    retryCount: 0,
    failoverCount: 0,
    truncated: false,
    streamError: false,
  },
  truncated: false,
  candidatesTotal: 1,
  attemptsTotal: 1,
};

/** 流量统计夹具：targets[].slug、ai.channels[].channelKey 等不应出现在结果中。 */
const TRAFFIC_FIXTURE: unknown = {
  range: '24h',
  since: ISO(NOW - 86_400_000),
  totals: { requests: 10, bytes: 1000, errors: 1, targets: 1, aiRequests: 2 },
  series: [{ bucket: 'b1', label: 'l1', requests: 10, bytes: 1000, errors: 1 }],
  kinds: [{ kind: 'sub', requests: 8, bytes: 800, errors: 0 }],
  variants: [{ kind: 'sub', variant: 'clash', requests: 8, bytes: 800 }],
  targets: [
    {
      kind: 'sub',
      targetType: 'aggregate',
      targetId: 3,
      targetName: '主聚合',
      slug: 'agg-secret-slug',
      requests: 8,
      bytes: 800,
      errors: 0,
      lastAt: ISO(NOW - 1000),
    },
  ],
  ai: {
    requests: 2,
    billableRequests: 2,
    countRequests: 0,
    errors: 0,
    tokens: { input: 10, billableInput: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
    streamRequests: 1,
    streamRatio: 0.5,
    units: {},
    avgFirstByteMs: 200,
    models: [
      {
        model: 'gpt-test',
        requests: 2,
        inputTokens: 10,
        outputTokens: 5,
        errors: 0,
        avgFirstByteMs: 200,
        streamRequests: 1,
      },
    ],
    aggregates: [
      {
        aggregateKey: 'aggregate:3',
        aggregate: '主聚合',
        aggregateId: 3,
        requests: 2,
        errors: 0,
        totalTokens: 15,
        lastAt: ISO(NOW - 1000),
      },
    ],
    channels: [
      { channelKey: 'resource:11', channel: 'AI 模型资源', model: 'gpt-test', requests: 2 },
    ],
    accessChannels: [
      { channelKey: 'resource:11', channel: 'AI 模型资源', model: 'gpt-test', requests: 2 },
    ],
    unattributedAggregateRequests: 0,
    unattributedRequests: 0,
    costStatus: 'known',
    estimatedCost: 0.01,
    costPartial: false,
    holidayData: [],
    series: [
      {
        bucket: 'b1',
        label: 'l1',
        input: 10,
        rawInput: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        total: 15,
      },
    ],
  },
};

function aggregateThrow(): void {
  if (throwOnAggregates) throw new Error('聚合服务故障');
}

function aggregatesPort(calls: Calls): ToolDispatcherDeps['aggregates'] {
  const hit = hitOf(calls);
  return {
    list(query) {
      hit('aggregates.list');
      void query;
      aggregateThrow();
      return AGGREGATE_LIST_FIXTURE;
    },
    get(id) {
      hit('aggregates.get');
      void id;
      aggregateThrow();
      return AGGREGATE_GET_FIXTURE;
    },
  };
}

function hostsPort(calls: Calls): ToolDispatcherDeps['hosts'] {
  const hit = hitOf(calls);
  return {
    list(query) {
      hit('hosts.list');
      recordArgs('hosts.list', query);
      return HOSTS_LIST_FIXTURE;
    },
  };
}

function monitorsPort(calls: Calls): ToolDispatcherDeps['monitors'] {
  const hit = hitOf(calls);
  return {
    list() {
      hit('monitors.list');
      return MONITORS_LIST_FIXTURE;
    },
  };
}

function checkRunsPort(calls: Calls): ToolDispatcherDeps['checkRuns'] {
  const hit = hitOf(calls);
  return {
    list() {
      hit('checkRuns.list');
      return CHECK_RUNS_FIXTURE;
    },
  };
}

function logsPort(calls: Calls): ToolDispatcherDeps['logs'] {
  const hit = hitOf(calls);
  return {
    listAuditLogs(options) {
      hit('logs.audit');
      recordArgs('logs.audit', options ?? {});
      return AUDIT_FIXTURE;
    },
    getAccessLogAttribution(id) {
      hit('logs.attribution');
      void id;
      return ATTRIBUTION_FIXTURE;
    },
  };
}

function trafficPort(calls: Calls): ToolDispatcherDeps['traffic'] {
  const hit = hitOf(calls);
  return {
    computeTrafficStats() {
      hit('traffic.stats');
      return TRAFFIC_FIXTURE;
    },
  };
}

/** 端口替身集合：计数调用并可注入抛错；返回形状与真实服务一致的记录。 */
function stubPorts(): Pick<
  ToolDispatcherDeps,
  'aggregates' | 'hosts' | 'monitors' | 'checkRuns' | 'logs' | 'traffic' | 'notificationChannels'
> & { calls: Calls } {
  const calls: Calls = {};
  return {
    calls,
    aggregates: aggregatesPort(calls),
    hosts: hostsPort(calls),
    monitors: monitorsPort(calls),
    checkRuns: checkRunsPort(calls),
    logs: logsPort(calls),
    traffic: trafficPort(calls),
    notificationChannels: () => [],
  };
}

const COUNT_SQL: ReadonlyArray<string> = [
  'resources',
  'resource_versions',
  'aggregates',
  'aggregate_versions',
  'ai_upstream_keys',
  'ai_usage_counters',
  'subscription_states',
  'subscription_access_tokens',
  'subscription_checks',
  'hosts',
  'host_samples',
  'service_monitors',
  'service_heartbeats',
  'status_page_events',
  'status_page_event_updates',
  'monitor_maintenance_windows',
  'access_logs',
  'audit_logs',
  'app_meta',
  'settings',
];

function tableCounts(db: PlatformDatabase): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of COUNT_SQL) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined;
    counts[table] = Number(row?.n) || 0;
  }
  return counts;
}

interface Fixture {
  db: PlatformDatabase;
  dir: string;
  world: World;
  counts: Record<string, number>;
}

function seedResource(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO resources
       (id, slug, name, kind, rule_type, description, content, enabled, revision,
        created_at, updated_at, source_url, ai_protocol, ai_base_url, ai_model,
        ai_model_type, ai_endpoints, ai_models, ai_type_config, ai_limits)
     VALUES (11, 'res-secret-slug', 'TVBox 源（备注 https://src.example.com）', 'tvbox_json', 'proxy',
        '站点说明：访问 https://tv.example.org 配置；备用 203.0.113.3',
        '{"sites":[{"api":"https://api.example.org/x","sub":"https://tv.example.org/s/abcd1234efgh?token=secret1","ext":"hk_9f8e7d6c"}]}',
        1, 2, ?, ?, 'https://source.example.com/list.json', '', '', '', '', '[]', '[]', '{}', '{}')`,
  ).run(ISO(NOW - 2000), ISO(NOW - 1000));
  db.prepare(
    `INSERT INTO resources
       (id, slug, name, kind, ai_protocol, ai_base_url, ai_model, ai_model_type,
        ai_endpoints, ai_models, ai_auth, enabled, revision, created_at, updated_at, description, content)
     VALUES (12, 'ai-model-slug', 'AI 模型资源', 'ai_model', 'anthropic',
        'https://upstream.example.internal/v1', 'gpt-test', 'chat',
        '[{"name":"主端点","type":"messages","path":"/v1/messages","method":"POST"}]',
        '[{"model":"gpt-test","type":"chat"}]', 'key', 1, 1, ?, ?, '模型说明', '不应下发的正文')`,
  ).run(ISO(NOW - 2000), ISO(NOW - 900));
  db.prepare(
    `INSERT INTO ai_upstream_keys (resource_id, name, key_cipher, enabled, created_at)
     VALUES (12, '上游密钥甲', 'cipher', 1, ?)`,
  ).run(ISO(NOW - 2000));
  // 批次 6：规则审计夹具（analyze_mihomo_rules / 关键词推断面负面用例共用）。
  // 内容含 1 组重复（同 type+payload+policy 两行）、1 组策略冲突（同 type+payload 异 policy）、
  // 1 行格式问题与注释/空行；不含任何真实地址。
  const rulesContent = [
    '# 审计夹具规则集',
    'DOMAIN-SUFFIX,example.com,DIRECT',
    '',
    'DOMAIN-SUFFIX,example.com,DIRECT',
    'DOMAIN,example.org,PROXY',
    'DOMAIN,example.org,DIRECT',
    'MALFORMED-LINE-NO-COMMA',
    'DOMAIN-KEYWORD,example,DIRECT',
  ].join('\n');
  db.prepare(
    `INSERT INTO resources
       (id, slug, name, kind, rule_type, content, enabled, revision, created_at, updated_at,
        description)
     VALUES (13, 'rules-audit-slug', '代理规则集（审计夹具）', 'rules', 'proxy',
        ?, 1, 1, ?, ?, '规则审计夹具')`,
  ).run(rulesContent, ISO(NOW - 1500), ISO(NOW - 800));
}

function seedCoreWorld(db: PlatformDatabase): void {
  seedResource(db);
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, enabled, revision, created_at, updated_at,
       kind, config, hidden, expires_at)
     VALUES (3, 'agg-secret-slug', '主聚合', 'col-3', 1, 4, ?, ?, 'substore',
       '{"subscriptions":["机场A","机场B"],"resourceIds":[11]}', 0, ?)`,
  ).run(ISO(NOW - 1000), ISO(NOW - 500), ISO(NOW + 86_400_000));
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, enabled, revision, created_at, updated_at,
       kind, config, hidden)
     VALUES (4, 'ai-agg-slug', 'AI 聚合', 'col-4', 1, 1, ?, ?, 'ai',
       '{"budget":{"enabled":true,"tokens":100000}}', 0)`,
  ).run(ISO(NOW - 900), ISO(NOW - 800));
  db.prepare('INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, 1, ?)').run(
    '机场A',
    ISO(NOW - 3000),
  );
  db.prepare(
    'INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)',
  ).run('机场A', 'cipher-not-readable', ISO(NOW - 3000));
  db.prepare(
    `INSERT INTO subscription_checks
       (subscription_name, display_name, trigger, status, http_status, error_kind, host,
        checked_at, created_at)
     VALUES ('机场A', '机场A', 'manual', 'failed', 502, 'http_error', '198.51.100.66', ?, ?)`,
  ).run(ISO(NOW - 2500), ISO(NOW - 2500));
  db.prepare(
    `INSERT INTO hosts (name, name_key, group_name, token_cipher, token_hash, token_hint, tags,
       last_seen_at, last_seen_ms, last_sample_json, last_agent_version, created_at, updated_at)
     VALUES ('网关主机', 'gateway', 'core', 'cipher', 'hash', 'hint-01', '["edge"]', ?, ?, ?, '1.2.3', ?, ?)`,
  ).run(
    ISO(NOW - 60_000),
    NOW - 60_000,
    JSON.stringify({ cpuPct: 12.5, ip: '198.51.100.42' }),
    ISO(NOW - 5000),
    ISO(NOW - 5000),
  );
  db.prepare(
    `INSERT INTO service_monitors (name, name_key, type, group_name, target_cipher,
       target_summary_cipher, status, last_checked_at, last_response_ms, last_error_type,
       created_at, updated_at)
     VALUES ('门户监控', 'portal', 'http', 'prod', 'cipher', 'sum', 'up', ?, 120, '', ?, ?)`,
  ).run(ISO(NOW - 30_000), ISO(NOW - 5000), ISO(NOW - 5000));
}

function seedLogWorld(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO status_page_events (title, status, scope_type, created_at, updated_at)
     VALUES ('门户抖动（详见 https://status.example.com/e/1）', 'investigating', 'all', ?, ?)`,
  ).run(ISO(NOW - 4000), ISO(NOW - 3500));
  db.prepare(
    `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
     VALUES (1, 'investigating', '已定位到 203.0.113.5 节点', ?)`,
  ).run(ISO(NOW - 3400));
  db.prepare(
    `INSERT INTO monitor_maintenance_windows (title, scope_type, starts_at, ends_at, note,
       created_at, updated_at)
     VALUES ('夜间维护', 'all', ?, ?, '变更备注 https://ops.example.com/t/1', ?, ?)`,
  ).run(ISO(NOW - 1000), ISO(NOW + 3_600_000), ISO(NOW - 2000), ISO(NOW - 2000));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method,
       path, status, detail, model, request_id)
     VALUES (?, 'ai', 'aggregate', 3, '主聚合', 'POST', '/ai/agg-secret-slug/v1/messages', 502,
        '{}', 'gpt-test', 'req-1')`,
  ).run(ISO(NOW - 5000));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method,
       path, status, detail, request_id)
     VALUES (?, 'sub', 'aggregate', 3, '主聚合', 'GET', '/sub/agg-secret-slug', 200, '{}', 'req-2')`,
  ).run(ISO(NOW - 4000));
  db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail,
       username, ip, user_agent, request_id)
     VALUES (?, 'resource.update', 'resource', 11, '规则资源', '{}', 'admin', '192.0.2.9',
       'Mozilla/5.0', 'req-1')`,
  ).run(ISO(NOW - 10_000));
  db.prepare(
    `INSERT INTO ai_usage_counters (scope_type, scope_id, period_type, period_key, tokens_in,
       tokens_out, requests, cost, updated_at)
     VALUES ('aggregate', 4, 'day', '2026-12-25', 100, 50, 2, 0.01, ?)`,
  ).run(ISO(NOW - 1000));
}

/** 全量夹具：业务资产（资源/聚合/订阅/主机/监控）+ 日志（事件/维护/访问/审计/用量）。 */
function seedWorld(db: PlatformDatabase): void {
  seedCoreWorld(db);
  seedLogWorld(db);
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-tools-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  // after 钩子先于造数注册：任何一步抛错都能清理临时目录。
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  syncCapabilityRegistry(db, declaredCapabilities(), NOW);
  // 批次 3（T-L-01）+ Phase 3 批 1：非路由只读特例集合首落库默认停用 → 夹具显式开启
  // （管理员开启并指定角色口径）。
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1 WHERE tool_name IN ('list_triggers','list_outputs')",
  ).run();
  // 批次 3（T-L-02）：list_triggers 为非路由来源——仅特权会话运行（source='conversation' 且
  // conversation_id 非空）可分发；夹具补一条会话运行（id=1，与 dispatch 默认 context 一致）。
  db.prepare(
    "INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at) VALUES (1, '工具夹具会话', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO ai_workbench_runs (id, conversation_id, source, input, title, created_at) VALUES (1, 1, 'conversation', '夹具输入', '夹具运行', 0)",
  ).run();
  const ports = stubPorts();
  const deps: ToolDispatcherDeps = { db, clock: () => NOW, ...ports };
  const world: World = { db, deps, calls: ports.calls };
  seedWorld(db);
  const counts = tableCounts(db);
  return { db, dir, world, counts };
}

function dispatch(
  fixture: Fixture,
  toolName: string,
  args: Record<string, unknown>,
  allowedTools: readonly string[] = ALL_TOOLS,
  signal: AbortSignal = new AbortController().signal,
): Promise<unknown> {
  const { deps } = fixture.world;
  const dispatcher = createToolDispatcher(deps);
  return dispatcher({
    toolName,
    args,
    allowedTools,
    signal,
    context: { runId: 1, actor: 'admin' },
  });
}

async function expectFailure(
  fixture: Fixture,
  toolName: string,
  args: Record<string, unknown>,
  code: string,
  allowedTools: readonly string[] = ALL_TOOLS,
): Promise<void> {
  const callsBefore = { ...fixture.world.calls };
  const countsBefore = tableCounts(fixture.db);
  await assert.rejects(
    () => dispatch(fixture, toolName, args, allowedTools),
    (error: unknown) => {
      assert.ok(
        error instanceof ToolDispatchError,
        `应抛 ToolDispatchError，实际 ${String(error)}`,
      );
      assert.equal(error.code, code, `${toolName} ${JSON.stringify(args)} 应为 ${code}`);
      return true;
    },
  );
  assert.deepEqual(fixture.world.calls, callsBefore, `${toolName} 失败不应产生端口调用`);
  assert.deepEqual(tableCounts(fixture.db), countsBefore, `${toolName} 失败不应产生业务写入`);
}

/** 模板 vs 结果深比较：对象键集合双向相等；数组逐项；叶子按类型。 */
function assertMatchesTemplate(template: unknown, value: unknown, path: string): void {
  if (Array.isArray(template)) {
    assert.ok(Array.isArray(value), `${path} 应为数组`);
    value.forEach((item, index) => assertMatchesTemplate(template[0], item, `${path}[${index}]`));
    return;
  }
  if (template && typeof template === 'object') {
    const node = template as Record<string, unknown>;
    const kind = typeof node.kind === 'string' ? node.kind : 'obj';
    if (kind === 'opt') {
      if (value === null) return;
      assertMatchesTemplate({ kind: 'obj', fields: node.fields }, value, path);
      return;
    }
    if (kind === 'rec') {
      assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${path} 应为对象`);
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        assertMatchesTemplate(node.item, item, `${path}.${key}`);
      }
      return;
    }
    const fields = kind === 'obj' ? node.fields : node;
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${path} 应为对象`);
    const record = value as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(record).sort(),
      Object.keys(fields as Record<string, unknown>).sort(),
      `${path} 键集合应与白名单完全一致`,
    );
    for (const [key, child] of Object.entries(fields as Record<string, unknown>)) {
      assertMatchesTemplate(child, record[key], path ? `${path}.${key}` : key);
    }
    return;
  }
  if (template === 'strArr') {
    assert.ok(Array.isArray(value), `${path} 应为字符串数组`);
    for (const item of value) assert.equal(typeof item, 'string', `${path} 元素应为字符串`);
    return;
  }
  if (template === 'numArr') {
    assert.ok(Array.isArray(value), `${path} 应为数值数组`);
    for (const item of value) assert.equal(typeof item, 'number', `${path} 元素应为数值`);
    return;
  }
  if (template === 'num') {
    assert.equal(typeof value, 'number', `${path} 应为数值`);
    return;
  }
  if (template === 'bool') {
    assert.equal(typeof value, 'boolean', `${path} 应为布尔`);
    return;
  }
  assert.ok(
    typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null,
    `${path} 应为标量`,
  );
}

/** 模板 → 同形状的「类型标记」树，供 assertMatchesTemplate 使用（opt 保留可空语义）。 */
function templateMarkers(tool: ToolName): unknown {
  const mapFields = (fields: unknown): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(fields as Record<string, unknown>).map(([key, child]) => [key, mark(child)]),
    );
  function mark(node: unknown): unknown {
    if (Array.isArray(node)) return [mark(node[0])];
    if (!node || typeof node !== 'object') return 'scalar';
    const record = node as Record<string, unknown>;
    if (typeof record.kind !== 'string') return { kind: 'obj', fields: mapFields(record) };
    switch (record.kind) {
      case 'obj':
      case 'opt':
        return { kind: record.kind, fields: mapFields(record.fields) };
      case 'arr':
        return [mark(record.item)];
      case 'rec':
        return { kind: 'rec', item: mark(record.item) };
      case 'strArr':
        return 'strArr';
      case 'numArr':
        return 'numArr';
      case 'num':
        return 'num';
      case 'bool':
        return 'bool';
      default:
        return 'scalar';
    }
  }
  return mark(TOOL_TEMPLATES[tool]);
}

const SENSITIVE_STYLES =
  /sk-|pat_|hk_|spt_|Bearer\s|token=|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|https?:\/\//;

function assertNoSensitiveStyle(tool: ToolName, result: unknown): void {
  let text = JSON.stringify(result);
  if (tool === 'get_resource') {
    const record = result as Record<string, unknown>;
    const rest = { ...record };
    delete rest.content;
    text = JSON.stringify(rest);
  }
  assert.doesNotMatch(text, SENSITIVE_STYLES, `${tool} 结果含敏感样式`);
}

async function dispatchOk(
  fixture: Fixture,
  tool: ToolName,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await dispatch(fixture, tool, args);
  assert.ok(result && typeof result === 'object', `${tool} 应返回对象`);
  assertMatchesTemplate(templateMarkers(tool), result, tool);
  assertNoSensitiveStyle(tool, result);
  return result;
}

/** 每个工具的正向入参（覆盖全部枚举与分页分支的代表性取值）。 */
const TOOL_ARGS: Record<ToolName, Record<string, unknown>> = {
  list_resources: { kind: 'tvbox_json' },
  get_resource: { id: 11 },
  validate_resource: { page: 1, pageSize: 20 },
  analyze_mihomo_rules: { id: 13 },
  list_aggregates: { enabled: 'on' },
  get_aggregate: { id: 3 },
  list_subscriptions: {},
  get_subscription: { id: 'sub_' + 'a'.repeat(43) },
  list_hosts: { group: 'core' },
  list_monitors: { page: 1, pageSize: 20 },
  get_access_summary: { range: '24h' },
  get_access_attribution: { id: 1 },
  query_audit_logs: { range: '30d' },
  get_ai_usage: { scope: 'aggregate', period: 'day' },
  get_traffic_stats: { range: '24h' },
  list_check_runs: { type: 'subscription', status: 'finished' },
  list_status_events: { page: 1, pageSize: 20 },
  list_maintenance_windows: {},
  search_knowledge: { q: '配置' },
  list_triggers: {},
  list_outputs: {},
  diagnose_issue: { range: '24h' },
  get_access_errors: { range: '24h' },
  get_subscription_checks: { range: '24h' },
  get_ai_failure_timeline: { range: '24h' },
  get_mcp_check_status: {},
  get_object_history: { objectType: 'resource', objectId: 11 },
  get_status_event: { eventId: 1 },
  get_config_changes: { range: '24h' },
  diff_config_version: { objectType: 'resource', id: 11, fromVersionNo: 1, toVersionNo: 2 },
  analyze_config_impact: { objectType: 'resource', id: 11 },
  simulate_mihomo_client: { aggregateId: 1 },
  simulate_tvbox_client: { aggregateId: 1 },
  simulate_legado_client: { aggregateId: 1 },
  simulate_ai_gateway_client: { aggregateId: 1 },
  simulate_mcp_client: { targetType: 'builtin' },
  drill_subscription_fallback: { aggregateId: 1 },
  drill_ai_failover: { aggregateId: 1 },
  drill_notification_retry: { channelId: 1 },
  analyze_ai_usage: { days: 30 },
  detect_ai_spend_anomaly: { days: 30 },
  get_ai_budget_status: { scope: 'all' },
  list_notification_channels: {},
};

async function assertAiResourceShape(fixture: Fixture): Promise<void> {
  const resource = (await dispatch(fixture, 'get_resource', { id: 12 })) as Record<string, unknown>;
  const ai = resource.ai as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(ai).sort(),
    ['hasKey', 'models', 'type'],
    'AI 模型资源只留类型/模型名/密钥布尔',
  );
  assert.equal(ai.hasKey, true);
  assert.equal(resource.content, '', 'AI 模型资源不返回 content');
  assert.equal(
    JSON.stringify(resource).includes('upstream.example.internal'),
    false,
    '不返回上游地址',
  );
}

async function assertAuditAndUsageExclusions(fixture: Fixture): Promise<void> {
  const hosts = (await dispatch(fixture, 'list_hosts', {})) as {
    items: Array<Record<string, unknown>>;
  };
  assert.equal(JSON.stringify(hosts).includes('198.51.100.42'), false, 'list_hosts 不返回 last.ip');
  assert.equal(JSON.stringify(hosts).includes('tokenHint'), false, 'list_hosts 不返回 tokenHint');
  const audit = (await dispatch(fixture, 'query_audit_logs', {})) as {
    items: Array<Record<string, unknown>>;
  };
  const auditKeys = Object.keys(audit.items[0]).sort();
  for (const banned of ['ip', 'userAgent', 'username']) {
    assert.equal(auditKeys.includes(banned), false, `审计不返回 ${banned}`);
  }
  const usage = (await dispatch(fixture, 'get_ai_usage', {
    scope: 'aggregate',
    period: 'day',
  })) as { items: Array<Record<string, unknown>> };
  assert.ok(usage.items.length >= 1, '用量夹具应产出至少一条聚合维度条目');
  const usageKeys = Object.keys(usage.items[0]).sort();
  for (const banned of ['keyId', 'keyName', 'keyMask']) {
    assert.equal(usageKeys.includes(banned), false, `get_ai_usage 不返回 ${banned}`);
  }
}

test('全部只读工具逐个分发成功：键集合等于白名单、敏感样式 0 命中、点名字段剔除', async (t) => {
  const fixture = makeFixture(t);
  for (const tool of TOOL_NAMES.filter((name) => name !== 'search_knowledge')) {
    const result = (await dispatchOk(fixture, tool, TOOL_ARGS[tool])) as Record<string, unknown>;
    if (tool === 'get_resource' && result.found === false) {
      assert.fail('get_resource 对存在的资源应返回 found=true');
    }
  }
  await assertAiResourceShape(fixture);
  await assertAuditAndUsageExclusions(fixture);
});

test('get_resource：非 AI 资源 content 先归零本站受保护链接与令牌字样，第三方地址保留', async (t) => {
  const fixture = makeFixture(t);
  const result = (await dispatch(fixture, 'get_resource', { id: 11 })) as Record<string, unknown>;
  const content = String(result.content);
  assert.match(content, /\/s\/\[已脱敏\]/, '本站受保护订阅链接整段归零');
  assert.equal(content.includes('token=secret1'), false, '受保护链接的查询段一并归零');
  assert.equal(content.includes('hk_9f8e7d6c'), false, '令牌字样归零');
  assert.equal(content.includes('https://api.example.org/x'), true, '第三方地址按取舍 5 保留');
  assert.equal(String(result.description).includes('203.0.113.3'), false, '描述中的 IP 归零');
  assert.ok(content.length <= 20000, 'content 截断在 20000 以内');
});

test('负面：未注册名、覆盖列不一致与策略外工具均不分发且零业务调用', async (t) => {
  const fixture = makeFixture(t);
  await expectFailure(fixture, 'not_a_tool', {}, 'unknown_tool');
  await expectFailure(fixture, 'LIST_RESOURCES', {}, 'unknown_tool');
  await expectFailure(fixture, ' list_resources', {}, 'unknown_tool');
  await expectFailure(fixture, 'list_resourcesx', {}, 'unknown_tool');
  fixture.db
    .prepare("UPDATE ai_workbench_capabilities SET enabled = 0 WHERE tool_name = 'list_hosts'")
    .run();
  await expectFailure(fixture, 'list_hosts', {}, 'not_dispatchable');
  fixture.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1, stale = 1 WHERE tool_name = 'list_hosts'",
    )
    .run();
  await expectFailure(fixture, 'list_hosts', {}, 'not_dispatchable');
  fixture.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET stale = 0, risk = 'write' WHERE tool_name = 'list_hosts'",
    )
    .run();
  await expectFailure(fixture, 'list_hosts', {}, 'not_dispatchable');
  // 迁移 016 以 CHECK 把 source/method 锁定为 route/GET，直改库无法造非 route 样本；
  // 分发器仍断言 source='route' 与 method='GET'（代码路径覆盖，测试以 enabled/stale/risk 为准）。
  fixture.db
    .prepare("UPDATE ai_workbench_capabilities SET risk = 'read' WHERE tool_name = 'list_hosts'")
    .run();
  await expectFailure(fixture, 'list_hosts', { q: 'x' }, 'not_in_policy', ['list_monitors']);
  await expectFailure(fixture, 'list_hosts', { unknownKey: 1 }, 'invalid_args');
  await expectFailure(fixture, 'list_resources', { page: '7' }, 'invalid_args');
  await expectFailure(fixture, 'list_resources', { page: -1 }, 'invalid_args');
  await expectFailure(fixture, 'list_resources', { page: 1.5 }, 'invalid_args');
  await expectFailure(fixture, 'list_monitors', { pageSize: 51 }, 'invalid_args');
  await expectFailure(fixture, 'list_resources', { q: 'a'.repeat(101) }, 'invalid_args');
  await expectFailure(fixture, 'list_resources', { kind: 'nope' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: '7/links' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: '../settings' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: '%2F' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: '1?x=1' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: '含中文' }, 'invalid_args');
  await expectFailure(fixture, 'get_subscription', { id: 'a'.repeat(129) }, 'invalid_args');
  await expectFailure(fixture, 'get_resource', { id: 0 }, 'invalid_args');
});

test('负面：schema 失去 required 后空路径参数触发 shape_mismatch（路径注入兜底）', async (t) => {
  const fixture = makeFixture(t);
  const row = fixture.db
    .prepare(
      "SELECT id, input_schema FROM ai_workbench_capabilities WHERE tool_name = 'get_subscription'",
    )
    .get() as SqlRow;
  const schema = JSON.parse(String(row.input_schema)) as Record<string, unknown>;
  delete schema.required;
  fixture.db
    .prepare('UPDATE ai_workbench_capabilities SET input_schema = ? WHERE id = ?')
    .run(JSON.stringify(schema), Number(row.id));
  await expectFailure(fixture, 'get_subscription', {}, 'shape_mismatch');
});

test('负面：执行器抛错 → execution_failed；signal 已中止 → AbortError', async (t) => {
  const fixture = makeFixture(t);
  throwOnAggregates = true;
  try {
    await assert.rejects(
      () => dispatch(fixture, 'list_aggregates', {}),
      (error: unknown) => error instanceof ToolDispatchError && error.code === 'execution_failed',
    );
  } finally {
    throwOnAggregates = false;
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => dispatch(fixture, 'list_resources', {}, ALL_TOOLS, controller.signal),
    (error: unknown) => (error as Error).name === 'AbortError',
  );
});

test('静态负面断言：tools/ 内无出站、子进程、设置读取、解密与 overview 汇总调用', () => {
  const files = fs
    .readdirSync(TOOLS_DIR, { recursive: true })
    .map((file) => String(file))
    .filter((file) => file.endsWith('.ts'));
  assert.ok(files.length >= 10, 'tools/ 源文件齐全');
  const patterns: ReadonlyArray<[RegExp, string]> = [
    [/overview\(/, 'overview 汇总调用'],
    [/fetch\(|outboundFetch\(|assertSafeUrl\(|resolveSafeTarget\(/, '出站调用'],
    [/allowPrivate/, '私网探测'],
    [/child_process|spawn\(|exec\(/, '子进程'],
    [/decryptSecret|encryptSecret|ai_api_key/, '解密与密钥读取'],
    [/getSetting\(/, '通用设置读取'],
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(TOOLS_DIR, file), 'utf8');
    for (const [pattern, label] of patterns) {
      assert.doesNotMatch(source, pattern, `${file} 不应包含${label}`);
    }
  }
});

test('零变化断言：带本地订阅与体检夹具调用全部只读工具，业务表逐表行数不变', async (t) => {
  const fixture = makeFixture(t);
  const calls: Array<[ToolName, Record<string, unknown>]> = [
    ['list_resources', {}],
    ['get_resource', { id: 11 }],
    ['list_aggregates', {}],
    ['get_aggregate', { id: 3 }],
    ['list_subscriptions', {}],
    ['get_subscription', { id: 'sub_' + 'a'.repeat(43) }],
    ['list_hosts', {}],
    ['list_monitors', {}],
    ['get_access_summary', {}],
    ['get_access_attribution', { id: 1 }],
    ['query_audit_logs', {}],
    ['get_ai_usage', { scope: 'aggregate', period: 'day' }],
    ['get_traffic_stats', {}],
    ['list_check_runs', {}],
    ['list_status_events', {}],
    ['list_maintenance_windows', {}],
  ];
  const before = tableCounts(fixture.db);
  assert.ok(before.subscription_states >= 1, '夹具含本地订阅登记（零变化断言非空）');
  assert.ok(before.subscription_checks >= 1, '夹具含订阅体检历史');
  assert.ok(before.hosts >= 1, '夹具含主机（含未落库指标样本）');
  for (const [tool, args] of calls) {
    await dispatchOk(fixture, tool, args);
  }
  assert.deepEqual(tableCounts(fixture.db), before, '全部只读工具调用后业务表逐表行数不变');
});

test('get_subscription：未知 id 返回 found=false；已知 id 返回登记与体检摘要（不含 host）', async (t) => {
  const fixture = makeFixture(t);
  const missing = (await dispatch(fixture, 'get_subscription', {
    id: 'sub_' + 'b'.repeat(43),
  })) as Record<string, unknown>;
  assert.equal(
    missing.found,
    false,
    '未知 id 返回 found=false（固定形状）；不等于裸 {found:false}',
  );
  const name = String(
    (fixture.db.prepare('SELECT name FROM subscription_states').get() as SqlRow).name,
  );
  const crypto = await import('node:crypto');
  const digest = crypto.createHash('sha256').update(name, 'utf8').digest('base64url');
  const known = (await dispatch(fixture, 'get_subscription', { id: `sub_${digest}` })) as Record<
    string,
    unknown
  >;
  assert.equal(known.found, true);
  assert.equal(
    JSON.stringify(known).includes('198.51.100.66'),
    false,
    '不返回体检记录的 host 字段',
  );
  assert.equal(known.hasAccessToken, true);
  assert.ok(
    Array.isArray(known.checks) && (known.checks as unknown[]).length >= 1,
    '返回体检历史摘要',
  );
});

test('get_access_summary：聚合结果为路由形状，不含原始路径 / IP / User-Agent', async (t) => {
  const fixture = makeFixture(t);
  const summary = (await dispatch(fixture, 'get_access_summary', { range: '24h' })) as Record<
    string,
    unknown
  >;
  const text = JSON.stringify(summary);
  assert.equal(text.includes('/ai/agg-secret-slug'), false, '不返回原始路径');
  assert.equal(text.includes('/sub/agg-secret-slug'), false, '不返回公开订阅链接');
  assert.equal(summary.total, 2, '夹具两条访问日志全部计入');
  assert.ok(Array.isArray(summary.byRoute) && summary.byRoute.length >= 1);
});

test('批次 5 validate_resource：AI 模型行被能力出参排除（区分「过滤」与「无问题」）', async (t) => {
  const f = makeFixture(t);
  // 造数：一个带校验问题的 AI 模型行（bad_config → issues 非空）+ 一个带问题的 rules 行。
  f.db
    .prepare(
      `INSERT INTO resources (id, slug, name, kind, rule_type, description, content, enabled, revision,
         created_at, updated_at, ai_endpoints, ai_limits)
       VALUES (601, 'val-ai-bad', '坏配置 AI 模型', 'ai_model', '', 'desc', '', 1, 1, ?, ?, 'not-an-array', '{}')`,
    )
    .run(ISO(NOW - 2000), ISO(NOW - 1000));
  f.db
    .prepare(
      `INSERT INTO resources (id, slug, name, kind, rule_type, description, content, enabled, revision,
         created_at, updated_at)
       VALUES (602, 'val-rules-bad', '坏规则资源', 'rules', 'proxy', 'desc', '', 1, 1, ?, ?)`,
    )
    .run(ISO(NOW - 2000), ISO(NOW - 1000));

  const result = (await dispatch(f, 'validate_resource', {
    page: 1,
    pageSize: 50,
  })) as {
    items: Array<{ id: number; kind: string; issues: unknown[] }>;
    summary: { resources: number; withIssues: number };
  };

  const ids = result.items.map((item) => item.id);
  // 区断言一：AI 模型行被排除（即使它带校验问题）。
  assert.equal(ids.includes(601), false, 'AI 模型行必须被能力出参排除（裁决 5 / T26-01）');
  // 区断言二：带问题的非 AI 行仍在（证明排除 ≠ 全过滤，管线确实跑了校验）。
  assert.equal(ids.includes(602), true, '带问题的非 AI 行必须出现在结果中');
  const rulesItem = result.items.find((item) => item.id === 602);
  assert.ok(Array.isArray(rulesItem?.issues) && rulesItem.issues.length > 0, 'rules 行带校验问题');
  // 出参模板：无 slug（公开路径）字段；任何行不得为 ai_model（能力侧排除口径）。
  for (const item of result.items) {
    assert.equal('slug' in item, false, '出参不得含 slug');
    assert.notEqual(item.kind, 'ai_model', '出参不得出现 AI 模型行');
  }
});

/* ------- 批次 6：硬前置补齐（01 §4.1 #1 / §4.2 组三） ------- */

test('analyze_mihomo_rules：只回统计、分布与问题位置，不含规则原文/payload/slug/来源地址', async (t) => {
  const fixture = makeFixture(t);
  const result = (await dispatchOk(fixture, 'analyze_mihomo_rules', {
    id: 13,
  })) as {
    found: boolean;
    resource: { id: number; name: string; kind: string; ruleType: string };
    stats: Record<string, number | boolean>;
    typeCounts: Array<{ name: string; count: number }>;
    duplicates: Array<{ type: string; policy: string; count: number; lines: number[] }>;
    conflicts: Array<{ type: string; policies: Array<{ policy: string; lines: number[] }> }>;
    malformedLines: number[];
  };
  assert.equal(result.found, true);
  assert.deepEqual(
    { kind: result.resource.kind, ruleType: result.resource.ruleType },
    { kind: 'rules', ruleType: 'proxy' },
  );
  assert.equal(result.stats.entries, 5, '5 条有效规则');
  assert.equal(result.stats.duplicateLines, 1, '重复行计数');
  assert.equal(result.stats.conflictCount, 1, '冲突组计数');
  assert.equal(result.stats.malformedCount, 1, '格式问题行计数');
  assert.equal(
    result.typeCounts.find((entry) => entry.name === 'DOMAIN')?.count,
    2,
    '类型分布含 DOMAIN=2',
  );
  assert.equal(result.duplicates.length, 1, '重复组只留类型/策略/行号');
  assert.deepEqual(result.duplicates[0].lines.length >= 1, true);
  assert.equal(result.conflicts.length, 1, '冲突组只留类型与策略行号');
  // 脱敏红线（01 §4.1 #1）：序列化全文不得含规则 payload、slug、来源地址与规则原文。
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('example.com'), false, '不含规则 payload（域名）');
  assert.equal(serialized.includes('example.org'), false, '不含冲突行的 payload');
  assert.equal(serialized.includes('rules-audit-slug'), false, '不含 slug（公开路径）');
  assert.equal(serialized.includes('MALFORMED-LINE-NO-COMMA'), false, '不含格式问题行原文');
});

test('analyze_mihomo_rules：非规则类 / 非 proxy / 不存在资源一律 found=false 且不带资源字段', async (t) => {
  const fixture = makeFixture(t);
  for (const [id, reason] of [
    [11, 'not_rules_resource'],
    [12, 'not_rules_resource'],
    [999999, 'resource_not_found'],
  ] as Array<[number, string]>) {
    const result = (await dispatchOk(fixture, 'analyze_mihomo_rules', { id })) as {
      found: boolean;
      reason: string;
      resource: unknown;
      stats: unknown;
    };
    assert.equal(result.found, false, `资源 ${id} 不进入审计`);
    assert.equal(result.reason, reason, `资源 ${id} 原因码正确`);
    assert.equal(result.resource, null, `资源 ${id} 不回资源字段`);
    assert.equal(result.stats, null, `资源 ${id} 不回统计`);
  }
});

test('list_resources 关键词推断面：AI 模型行的上游地址片段不影响命中数（T26-02 终审）', async (t) => {
  const fixture = makeFixture(t);
  // 夹具 AI 模型行（id=12）带 ai_base_url=…upstream.example.internal… 与 ai_model=gpt-test。
  const byAddress = (await dispatchOk(fixture, 'list_resources', {
    q: 'upstream.example.internal',
  })) as { pagination: { total: number } };
  assert.equal(byAddress.pagination.total, 0, '地址片段不命中任何行');
  const byModel = (await dispatchOk(fixture, 'list_resources', {
    q: 'gpt-test',
  })) as { pagination: { total: number } };
  assert.equal(byModel.pagination.total, 0, '模型列（隐藏列）片段不命中');
  // 对照组：非 AI 行按名称仍可命中；AI 行不带关键词仍出现在列表（无 q 路径行为不变）。
  const byName = (await dispatchOk(fixture, 'list_resources', {
    q: 'TVBox',
  })) as { pagination: { total: number } };
  assert.equal(byName.pagination.total, 1, '非 AI 行按名称关键词仍命中');
  const noQuery = (await dispatchOk(fixture, 'list_resources', {})) as {
    pagination: { total: number };
  };
  assert.equal(noQuery.pagination.total, 3, '无关键词路径计数不变（含 AI 模型行）');
  // 命中数不随该行地址变化：改地址后同查询 total 仍为 0。
  fixture.db
    .prepare(
      "UPDATE resources SET ai_base_url = 'https://changed.example.internal/v9' WHERE id = 12",
    )
    .run();
  const afterChange = (await dispatchOk(fixture, 'list_resources', {
    q: 'upstream.example.internal',
  })) as { pagination: { total: number } };
  assert.equal(afterChange.pagination.total, 0, '命中数不随 AI 行地址变化');
});

test('list_hosts / query_audit_logs 能力侧传参：地址与出参外字段不进匹配面（真实行为见 q-scope 模块测试）', async (t) => {
  const fixture = makeFixture(t);
  await dispatchOk(fixture, 'list_hosts', { q: '网关' });
  assert.equal(lastPortArgs['hosts.list']?.qExcludeAddress, true, '主机能力传 qExcludeAddress');
  await dispatchOk(fixture, 'query_audit_logs', { q: 'resource.update', range: '30d' });
  assert.equal(lastPortArgs['logs.audit']?.qScope, 'output', '审计能力传 qScope=output');
});
