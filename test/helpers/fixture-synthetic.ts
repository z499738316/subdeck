// 合成 68 表源库：只使用固定假哨兵，不包含任何真实数据。
// 表集合为迁移 001..021 全链重放结果（initDb 无上限）；schema_migrations 由 runner 写入真实簿记，不造数。
import crypto from 'node:crypto';
import { Database } from 'node:sqlite';
import { encryptWithKey, sha256Hex, stableStringify } from '../../tools/fixture/crypto.ts';
import { insert } from './fixture-synthetic-insert.ts';
import { populateSyntheticRest } from './fixture-synthetic-rest.ts';

export const MARKERS = [
  '真实资源名',
  '真实资源slug',
  '真实描述',
  'https://real.example.com/source?token=REALTOKEN123',
  '真实站点名',
  'https://real-site.example.com/api?token=REALTOKEN456',
  '真实订阅',
  '真实策略组',
  '真实合集',
  'REAL_HIDDEN_AGG_TOKEN',
  'REAL_SUB_TOKEN',
  'realadmin',
  'scrypt$realsalt$realhash',
  'REAL_AI_KEY_VALUE',
  'REAL_UPSTREAM_KEY',
  'REAL_HEADER',
  'REALSIGN',
  'https://real-mcp.example.com/mcp',
  '198.51.100.53',
  'Mozilla/5.0 RealBrowser',
  '私有模型-中文',
  'real-request-id',
  // A1 元数据与簿记
  'REAL_SESSION_ID',
  'REAL_SOURCE_SHA256',
  'migrated-2.10.2',
  '1.0.0-migrator',
  // A3 凭据
  '真实访问密钥',
  '访问密钥备注',
  'REAL_AGG_KEY_VALUE',
  'sk-real…abcd',
  'REAL_AGG_KEY_DIGEST',
  'REAL_BUDGET_RPM',
  '真实PAT',
  'REAL_PAT_DIGEST',
  'REAL_MCP_AGG_PAYLOAD',
  'REAL_MCP_AGG_HASH',
  // A4 统计与测速
  'REAL_MEMBER_SEQUENCE',
  '真实节点',
  'shadowsocks',
  // A5 维护窗口与状态页
  '真实维护窗口',
  '真实分组',
  '真实窗口备注',
  '真实状态事件',
  '真实事件更新',
  // A6 采样（request_id 三表同映射）
  '真实整包',
  // A7 插件
  'real-plugin',
  '真实插件',
  '真实显示名',
  'REAL_PLUGIN_DESCRIPTION',
  'REAL_PLUGIN_MANIFEST',
  'https://git.real.example.com/org/repo.git',
  'src/plugin',
  'main-branch-ref',
  'REAL_PLUGIN_COMMIT',
  'REAL_PLUGIN_ARCHIVE_SHA',
  'REAL_PLUGIN_LOCKFILE_SHA',
  'REAL_PLUGIN_SNAPSHOT',
  'REAL_PLUGIN_ERROR',
  '1.2.3',
  '1.2.2',
  'REAL_PLUGIN_CONFIG',
  // A8 AI 工作台
  'deck_resources_list',
  'list_resources',
  '真实自定义角色',
  '真实提示词',
  '真实会话',
  '真实输入',
  '真实运行',
  '真实消息内容',
  '真实提案',
  'REAL_TARGET_ID',
  'REAL_PROPOSAL_PAYLOAD',
  'REAL_PROPOSAL_DIFF',
  '真实提案摘要',
  'REAL_PROPOSAL_ORIGIN',
  'REAL_PROPOSAL_SNAPSHOT',
  'REAL_PROPOSAL_CAPABILITY_HASH',
  'REAL_PROPOSAL_FINGERPRINT',
  'REAL_PROPOSAL_FAILURE_KIND',
  'REAL_PROPOSAL_EXEC_RESULT',
  '真实文档标题',
  '真实文档内容',
  'docs/README.md',
  'v4.31.0',
  'REAL_KNOWLEDGE_HASH',
  // A8 产出（Phase 3 批 1，迁移 022）
  '真实产出标题',
  '真实产出正文',
  'REAL_OUTPUT_DEFINITION',
  'REAL_OUTPUT_DELIVERY',
];

interface SyntheticTokens {
  hiddenToken: string;
  resourceSlug: string;
  subscription: string;
  runId: string;
  tvRunId: string;
  targetHash: string;
}

function insertSettings(db: Database, prodKey: Buffer): void {
  insert(db, 'settings', { key: 'log_retention_days', value: '30' });
  insert(db, 'settings', { key: 'password_hash', value: 'scrypt$realsalt$realhash' });
  insert(db, 'settings', { key: 'admin_username', value: 'realadmin' });
  insert(db, 'settings', {
    key: 'ai_api_key',
    value: encryptWithKey(prodKey, 'REAL_AI_KEY_VALUE'),
  });
  insert(db, 'settings', {
    key: 'family_status_page_token_cipher',
    value: encryptWithKey(prodKey, 'REAL_STATUS_TOKEN'),
  });
  insert(db, 'settings', { key: 'family_status_page_slug', value: 'realstatuspage' });
  insert(db, 'settings', { key: 'monitor_status_page_slug', value: 'real-monitor-slug' });
  insert(db, 'settings', {
    key: 'monitor_status_page_token_cipher',
    value: encryptWithKey(prodKey, 'REAL_MONITOR_STATUS_TOKEN'),
  });
  insert(db, 'settings', { key: 'monitor_status_page_token_hint', value: 'REAL_MONITOR_HINT' });
  insert(db, 'settings', { key: 'speedtest_target', value: 'https://probe.real.example.com/204' });
  insert(db, 'settings', { key: 'public_base_url', value: 'https://subdeck.example.com' });
  insert(db, 'settings', { key: 'ai_base_url', value: 'https://ai.real.example.com/v1' });
  insert(db, 'settings', { key: 'web_search_endpoint', value: 'https://search.real.example.com' });
  insert(db, 'settings', { key: 'icp_number', value: '京ICP备12345678号-1' });
  insert(db, 'settings', { key: 'police_number', value: '京公网安备11010502000000号' });
  insert(db, 'settings', { key: 'ai_thinking_mode', value: '' });
}

function insertAppMeta(db: Database): void {
  const now = '2026-11-01T00:00:00.000Z';
  // 固定产品键：代次计数（数字保留）与迁移簿记。
  insert(db, 'app_meta', { key: 'subscription_host_meta_gen_v1', value: '3', updated_at: now });
  insert(db, 'app_meta', { key: 'schema_origin', value: 'migrated-2.10.2', updated_at: now });
  insert(db, 'app_meta', { key: 'source_sha256', value: 'REAL_SOURCE_SHA256', updated_at: now });
  insert(db, 'app_meta', { key: 'migrated_at', value: now, updated_at: now });
  insert(db, 'app_meta', { key: 'baseline_version', value: '001', updated_at: now });
  insert(db, 'app_meta', { key: 'source_table_count', value: '41', updated_at: now });
  insert(db, 'app_meta', { key: 'migrator_version', value: '1.0.0-migrator', updated_at: now });
  insert(db, 'app_meta', { key: 'app_version', value: '4.31.0', updated_at: now });
  // 待清理元数据：含明文订阅名（与 subscription_states.name 同一映射）。
  insert(db, 'app_meta', {
    key: 'subscription_engine_cleanup_v1',
    value: JSON.stringify({ names: ['真实订阅'], hiddenIds: [2] }),
    updated_at: now,
  });
  // 订阅名派生键：sha256 → base64url（host-model.ts metaKey 同形状）。
  const digest = crypto.createHash('sha256').update('真实订阅', 'utf8').digest('base64url');
  insert(db, 'app_meta', {
    key: `subscription_host_meta_v1:${digest}`,
    value: JSON.stringify({ gen: 2, updatedAt: now }),
    updated_at: now,
  });
}

function insertAuthSession(db: Database): void {
  const now = '2026-11-01T00:00:00.000Z';
  insert(db, 'auth_sessions', {
    id: 'REAL_SESSION_ID',
    token_hash: 'e'.repeat(64),
    username: 'realadmin',
    created_at: now,
    expires_at: '2026-12-01T00:00:00.000Z',
    last_seen_at: now,
  });
}

function insertResources(db: Database, prodKey: Buffer, now: string): void {
  const tvboxContent = JSON.stringify({
    sites: [{ name: '真实站点名', api: 'https://real-site.example.com/api?token=REALTOKEN456' }],
    lives: [],
    urls: [],
  });
  const aiEndpoints = JSON.stringify([
    { type: 'openai', path: '/tenant-real/v1/messages', method: 'POST' },
  ]);
  insert(db, 'resources', {
    id: 1,
    slug: '真实资源slug',
    name: '真实资源名',
    kind: 'tvbox_json',
    description: '真实描述',
    content: tvboxContent,
    source_url: 'https://real.example.com/source?token=REALTOKEN123',
    source_error: 'https://real-error.example.com/fail',
    ai_base_url: 'https://ai.real.example.com/v1',
    ai_endpoints: aiEndpoints,
    ai_type_config: JSON.stringify({ resourceId: 'tenant-real', cluster: 'prod-real' }),
    ai_limits: JSON.stringify({ rpm: 60 }),
    ai_model: 'gpt-4o',
    tvbox_epg_template: 'https://epg.real.example.com/{name}.xml',
    tvbox_logo_template: 'https://logo.real.example.com/{id}.png',
    interval: 3600,
    created_at: now,
    updated_at: now,
  });
  insert(db, 'resources', {
    id: 2,
    slug: 'real-empty-resource',
    name: 'Empty Resource',
    kind: 'tvbox_json',
    content: '',
    created_at: now,
    updated_at: now,
  });
}

function insertResourceVersion(db: Database, prodKey: Buffer, now: string): void {
  const realPayload = {
    v: 1,
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ name: '真实站点名', api: 'https://real-site.example.com' }],
    }),
  };
  insert(db, 'resource_versions', {
    id: 1,
    resource_id: 1,
    version_no: 1,
    created_at: now,
    actor: 'realadmin',
    source: 'manual',
    content_bytes: Buffer.byteLength(realPayload.content, 'utf8'),
    content_hash: sha256Hex(stableStringify(realPayload)),
    payload_version: 1,
    payload_encrypted: encryptWithKey(prodKey, JSON.stringify(realPayload)),
  });
}

function insertCore(db: Database, prodKey: Buffer, tokens: SyntheticTokens): void {
  const now = '2026-11-01T00:00:00.000Z';
  insertSettings(db, prodKey);
  insertAppMeta(db);
  insertAuthSession(db);
  insertResources(db, prodKey, now);
  insertResourceVersion(db, prodKey, now);
  tokens.hiddenToken = 'REAL_HIDDEN_AGG_TOKEN';
  tokens.resourceSlug = '真实资源slug';
  tokens.subscription = '真实订阅';
  tokens.runId = 'real-book-run';
  tokens.tvRunId = 'real-tv-run';
  tokens.targetHash = 'a'.repeat(64);
}

function buildProfile() {
  return {
    subscriptions: [{ name: '真实订阅', interval: 3600 }],
    rules: [{ type: 'resource', id: 1, name: '真实资源名', interval: 86400 }],
    groups: [
      {
        name: '真实策略组',
        type: 'select',
        builtin: false,
        members: [
          { type: 'subscription', name: '真实订阅' },
          { type: 'builtin', name: 'DIRECT' },
        ],
        testUrl: 'https://real-test.example.com/generate_204',
        interval: 300,
      },
    ],
    settings: { 'mixed-port': 7890, mode: 'rule' },
    final: '真实策略组',
  };
}

type AggregateProfile = ReturnType<typeof buildProfile>;

function insertAggregateRows(
  db: Database,
  now: string,
  profile: AggregateProfile,
  tokens: SyntheticTokens,
): void {
  insert(db, 'aggregates', {
    id: 1,
    slug: 'real-profile',
    name: '真实整包',
    kind: 'profile',
    collection: '',
    config: JSON.stringify(profile),
    access_keys_migrated: 1,
    created_at: now,
    updated_at: now,
  });
  insert(db, 'aggregates', {
    id: 2,
    slug: 'real-hidden',
    name: '真实隐藏聚合',
    kind: 'substore',
    collection: '',
    config: JSON.stringify({ subscriptions: ['真实订阅'] }),
    access_token: tokens.hiddenToken,
    hidden: 1,
    created_at: now,
    updated_at: now,
  });
}

function insertAggregateArtifacts(
  db: Database,
  prodKey: Buffer,
  now: string,
  profile: AggregateProfile,
): void {
  insert(db, 'aggregate_versions', {
    id: 1,
    aggregate_id: 1,
    version_no: 1,
    created_at: now,
    actor: 'realadmin',
    source: 'manual',
    content_bytes: 100,
    content_hash: 'b'.repeat(40),
    summary: '{"mode":"initial"}',
    config_json: JSON.stringify(profile),
  });
  insert(db, 'aggregate_access_keys', {
    id: 1,
    aggregate_id: 1,
    name: '真实访问密钥',
    remark: '访问密钥备注',
    key_cipher: encryptWithKey(prodKey, 'REAL_AGG_KEY_VALUE'),
    key_hint: 'sk-real…abcd',
    key_digest: 'REAL_AGG_KEY_DIGEST',
    budget_json: JSON.stringify({ rpm: 'REAL_BUDGET_RPM', tpm: 1000 }),
    created_at: now,
    updated_at: now,
  });
  insert(db, 'ai_upstream_keys', {
    id: 1,
    resource_id: 1,
    name: '真实上游',
    key_cipher: encryptWithKey(prodKey, 'REAL_UPSTREAM_KEY'),
    key_prefix: 'sk-real12…real34',
    created_at: now,
  });
  insert(db, 'ai_usage_counters', {
    scope_type: 'aggregate',
    scope_id: 1,
    period_type: 'day',
    period_key: '2026-11-01',
    tokens_in: 42,
    updated_at: now,
  });
}

function insertCaches(db: Database, now: string): void {
  insert(db, 'aggregate_tvbox_cache', {
    aggregate_id: 1,
    content: JSON.stringify({ lives: [{ name: '真实站点名', url: 'https://real.example.com' }] }),
    cached_at: now,
    signature: 'd'.repeat(40),
    last_error: 'real.example.com',
  });
  insert(db, 'subscription_content_cache', {
    aggregate_id: 2,
    format_id: 'mihomo',
    signature: 'e'.repeat(40),
    content:
      'proxies:\n- name: 真实节点\n  uuid: 11111111-2222-3333-4444-555555555555\n  password: REAL_SUB_TOKEN\n',
    cached_at: now,
    last_error: 'https://real.example.com/sub?token=REALTOKEN456',
    last_failed_at: now,
  });
}

function insertAggregates(db: Database, prodKey: Buffer, tokens: SyntheticTokens): void {
  const now = '2026-11-01T00:00:00.000Z';
  const profile = buildProfile();
  insertAggregateRows(db, now, profile, tokens);
  insertAggregateArtifacts(db, prodKey, now, profile);
  insertCaches(db, now);
}

export function populateSyntheticSource(
  dbPath: string,
  { prodKey }: { prodKey: Buffer },
): SyntheticTokens {
  const db = new Database(dbPath);
  const tokens: SyntheticTokens = {
    hiddenToken: '',
    resourceSlug: '',
    subscription: '',
    runId: '',
    tvRunId: '',
    targetHash: '',
  };
  try {
    db.exec('PRAGMA foreign_keys = ON');
    insertCore(db, prodKey, tokens);
    insertAggregates(db, prodKey, tokens);
    populateSyntheticRest(db, prodKey, tokens);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('PRAGMA journal_mode=DELETE');
  } finally {
    db.close();
  }
  return tokens;
}
