/**
 * S6-6b-1 根门面/归属静态断言（AC-01/02/05/06/07 + H-1/H-4/H-5/H-6/M-2/M-3）。
 *
 * - 8 个根文件 ≤100 行且顶层语句仅 import / re-export / export const 字面量；
 * - 导出名称/typeof/arity 与 base 冻结表一致；src/db.js 仅新增 7 个聚合行级 re-export；
 * - src/db/aggregates.js 恰 7 处 SQL，归一化文本与 base 逐字一致；
 * - resources/aggregates 域 0 SQL / 0 fetch / 0 console / 0 跨域 / 0 反向 server.js；
 * - PRIVATE_DIRS 64 条（S6-6b-2 后；本批 7 个 core 目录 owner 根门面、11 个既有目录 owner 移交桥接不变）；
 * - 新 core 目录只被 owner 与目录内部引用；桥接文件只有 import/re-export；
 * - 本批新目录函数 ≤60；启动副作用/单例/版部位点唯一。
 *
 * 只读源码 + 临时 DATA_DIR 动态 import，不碰仓库 data/、不外呼。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';
import { PRIVATE_DIRS, privateDirViolation } from '../scripts/lib/layer-check.js';
import { parseFunctions } from '../scripts/lib/function-size.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FACADE_FILES = [
  'src/db.js',
  'src/mcp-server.js',
  'src/resources.js',
  'src/aggregates.js',
  'src/logs.js',
  'src/substore.js',
  'src/notifications.js',
  'src/settings.js',
];

// base 84f88c1 导出面冻结（名称 → typeof / 函数 arity）。
const BASE_EXPORTS = {
  db: {
    DB_PATH: { type: 'string' },
    MCP_SCHEMA_VERSION: { type: 'string' },
    MCP_TABLES: { type: 'array' },
    applyResourceSync: { type: 'function', arity: 3 },
    countAggregateVersionRows: { type: 'function', arity: 1 },
    db: { type: 'object' },
    deleteAggregateVersionRowsByIds: { type: 'function', arity: 1 },
    deleteResource: { type: 'function', arity: 1 },
    deleteSetting: { type: 'function', arity: 1 },
    deleteSubscriptionAccessToken: { type: 'function', arity: 1 },
    deleteSubscriptionState: { type: 'function', arity: 1 },
    findAggregateVersionRow: { type: 'function', arity: 2 },
    findAggregateVersionRowByHash: { type: 'function', arity: 2 },
    findLatestAggregateVersionRow: { type: 'function', arity: 1 },
    findResourceById: { type: 'function', arity: 1 },
    findResourceBySlug: { type: 'function', arity: 1 },
    findResourceRowById: { type: 'function', arity: 1 },
    getSetting: { type: 'function', arity: 1 },
    getSubscriptionAccessToken: { type: 'function', arity: 1 },
    hasSubscriptionAccessToken: { type: 'function', arity: 1 },
    insertAggregateVersionRow: { type: 'function', arity: 1 },
    insertResource: { type: 'function', arity: 1 },
    isSubscriptionEnabled: { type: 'function', arity: 1 },
    listAggregateVersionAggregateIds: { type: 'function', arity: 0 },
    listAggregateVersionRows: { type: 'function', arity: 3 },
    listAggregateVersionRowsForCleanup: { type: 'function', arity: 1 },
    listAggregateVersionRowsForDiff: { type: 'function', arity: 1 },
    listResourceRows: { type: 'function', arity: 0 },
    listResourcesByKind: { type: 'function', arity: 1 },
    listResourcesDueForSync: { type: 'function', arity: 0 },
    listSubscriptionStates: { type: 'function', arity: 0 },
    markResourceSyncChecked: { type: 'function', arity: 1 },
    migrateAiEndpoints: { type: 'function', arity: 0 },
    migrateAiModelTypes: { type: 'function', arity: 0 },
    migrateTtsResources: { type: 'function', arity: 0 },
    recordResourceSyncFailure: { type: 'function', arity: 2 },
    renameSubscriptionAccessToken: { type: 'function', arity: 2 },
    renameSubscriptionState: { type: 'function', arity: 2 },
    rowToResource: { type: 'function', arity: 1 },
    setSetting: { type: 'function', arity: 2 },
    setSubscriptionAccessToken: { type: 'function', arity: 2 },
    setSubscriptionEnabled: { type: 'function', arity: 2 },
    updateResource: { type: 'function', arity: 2 },
    updateResourceAiBudget: { type: 'function', arity: 2 },
    updateResourceAiKeyStrategy: { type: 'function', arity: 2 },
    updateResourceTvboxTemplates: { type: 'function', arity: 1 },
  },
  'mcp-server': {
    BUILTIN_SERVER_ID: { type: 'number' },
    MCP_PROFILE_DEFS: { type: 'array' },
    MCP_PROTOCOL_VERSION: { type: 'string' },
    MCP_SERVER_NAME: { type: 'string' },
    MCP_SERVER_VERSION: { type: 'string' },
    MCP_TOOLS_PAGE_SIZE: { type: 'number' },
    MCP_TOOL_CALL_MAX_TIMEOUT_MS: { type: 'number' },
    MCP_TOOL_CALL_TIMEOUT_MS: { type: 'number' },
    PROFILE_KEYS: { type: 'object' },
    builtinMcpServerItem: { type: 'function', arity: 0 },
    builtinToolDescriptor: { type: 'function', arity: 1 },
    builtinToolDisabledReason: { type: 'function', arity: 5 },
    builtinToolStats: { type: 'function', arity: 0 },
    ensureMcpProfiles: { type: 'function', arity: 0 },
    getBuiltinToolRecord: { type: 'function', arity: 1 },
    getBuiltinToolState: { type: 'function', arity: 1 },
    getEffectiveTools: { type: 'function', arity: 0 },
    getMcpBuiltinEnabled: { type: 'function', arity: 0 },
    getMcpToolConfigForClient: { type: 'function', arity: 0 },
    getPublicBaseUrlSetting: { type: 'function', arity: 0 },
    getToolPrefs: { type: 'function', arity: 0 },
    listMcpProfiles: { type: 'function', arity: 0 },
    profileAllows: { type: 'function', arity: 2 },
    profileExists: { type: 'function', arity: 1 },
    resetMcpToolPrefs: { type: 'function', arity: 0 },
    setMcpBuiltinEnabled: { type: 'function', arity: 1 },
    toolDependencyAvailable: { type: 'function', arity: 1 },
    toolDependencyStatus: { type: 'function', arity: 1 },
    updateMcpToolPrefs: { type: 'function', arity: 0 },
  },
  resources: {
    AI_AUTH_MODES: { type: 'array' },
    AI_MAX_KEY_LENGTH: { type: 'number' },
    AI_PROTOCOLS: { type: 'array' },
    AI_PROTOCOL_INFO: { type: 'object' },
    AI_THINKING_POLICIES: { type: 'array' },
    BEHAVIORS: { type: 'array' },
    FORMATS: { type: 'array' },
    KINDS: { type: 'array' },
    KIND_INFO: { type: 'object' },
    LEGADO_RULE_TYPE_REPLACE: { type: 'string' },
    LEGADO_RULE_TYPE_TOC: { type: 'string' },
    RULE_TYPES: { type: 'array' },
    RULE_TYPE_INFO: { type: 'object' },
    RULE_TYPE_PROXY: { type: 'string' },
    SOURCE_SYNC_DEFAULT_INTERVAL: { type: 'number' },
    SOURCE_SYNC_MAX_INTERVAL: { type: 'number' },
    SOURCE_SYNC_MIN_INTERVAL: { type: 'number' },
    TTS_LEGACY_TYPE_CONFIG_KEYS: { type: 'array' },
    allocateResourceSlug: { type: 'function', arity: 0 },
    buildResourceContext: { type: 'function', arity: 2 },
    computeStats: { type: 'function', arity: 1 },
    isRuleLine: { type: 'function', arity: 1 },
    nextResourceId: { type: 'function', arity: 0 },
    normalizeAiBaseUrl: { type: 'function', arity: 1 },
    normalizeAiModelConfig: { type: 'function', arity: 0 },
    normalizeInterval: { type: 'function', arity: 1 },
    normalizeResourceInput: { type: 'function', arity: 1 },
    normalizeRuleType: { type: 'function', arity: 1 },
    normalizeSourceInterval: { type: 'function', arity: 1 },
    renderPublicContent: { type: 'function', arity: 1 },
    resourcePublicPath: { type: 'function', arity: 1 },
    resourceSlugTaken: { type: 'function', arity: 1 },
    splitLines: { type: 'function', arity: 1 },
  },
  aggregates: {
    AGGREGATE_FORMATS: { type: 'array' },
    AGGREGATE_GROUPS: { type: 'object' },
    AGGREGATE_KINDS: { type: 'array' },
    AGGREGATE_POLICIES: { type: 'array' },
    DEFAULT_AGGREGATE_OPTIONS: { type: 'object' },
    DEFAULT_RULES_AGGREGATE_CONFIG: { type: 'object' },
    aggregatePublicPath: { type: 'function', arity: 1 },
    aggregateSubscriptionNames: { type: 'function', arity: 1 },
    buildBookSourceAggregateContent: { type: 'function', arity: 1 },
    buildRulesAggregateContent: { type: 'function', arity: 1 },
    deleteAggregate: { type: 'function', arity: 1 },
    fetchAggregateFormat: { type: 'function', arity: 2 },
    findAggregateById: { type: 'function', arity: 1 },
    findAggregateBySlug: { type: 'function', arity: 1 },
    findAggregateBySlugAndKind: { type: 'function', arity: 2 },
    generateAggregateConfig: { type: 'function', arity: 1 },
    getAggregateFormats: { type: 'function', arity: 0 },
    insertAggregate: { type: 'function', arity: 1 },
    listAggregates: { type: 'function', arity: 0 },
    normalizeAggregateInput: { type: 'function', arity: 0 },
    normalizeAiStrategy: { type: 'function', arity: 1 },
    previewAggregateConfig: { type: 'function', arity: 2 },
    renderAggregateContent: { type: 'function', arity: 2 },
    resolveAggregateFormat: { type: 'function', arity: 1 },
    rowToAggregate: { type: 'function', arity: 1 },
    serializeAggregate: { type: 'function', arity: 1 },
    updateAggregate: { type: 'function', arity: 2 },
  },
  logs: {
    ACCESS_KINDS: { type: 'array' },
    ACCESS_LOG_RANGES: { type: 'array' },
    ACCESS_RETENTION_DAYS: { type: 'number' },
    AUDIT_RANGES: { type: 'array' },
    AUDIT_RETENTION_DAYS: { type: 'number' },
    TRAFFIC_RANGES: { type: 'array' },
    buildBuckets: { type: 'function', arity: 1 },
    flushAccessLogs: { type: 'function', arity: 0 },
    getResourceAvailability: { type: 'function', arity: 0 },
    getTrafficStats: { type: 'function', arity: 0 },
    listAccessLogs: { type: 'function', arity: 0 },
    listAuditLogs: { type: 'function', arity: 0 },
    pruneLogs: { type: 'function', arity: 0 },
    recordAccessLog: { type: 'function', arity: 0 },
    recordAuditLog: { type: 'function', arity: 0 },
    setAccessContext: { type: 'function', arity: 1 },
    setAccessLifecycle: { type: 'function', arity: 2 },
    startLogRetention: { type: 'function', arity: 0 },
    trackAccess: { type: 'function', arity: 2 },
  },
  substore: {
    SUBSCRIPTION_ACCESS_TOKEN_MAX: { type: 'number' },
    SUBSCRIPTION_ACCESS_TOKEN_MIN: { type: 'number' },
    aggregateCollectionName: { type: 'function', arity: 1 },
    assertSubscriptionUrls: { type: 'function', arity: 1 },
    createCollection: { type: 'function', arity: 1 },
    createSubscription: { type: 'function', arity: 1 },
    deleteAggregateCollection: { type: 'function', arity: 1 },
    deleteCollection: { type: 'function', arity: 1 },
    deleteSubscription: { type: 'function', arity: 1 },
    ensureAggregateCollection: { type: 'function', arity: 2 },
    fetchCollectionContent: { type: 'function', arity: 1 },
    fetchCollectionProxies: { type: 'function', arity: 1 },
    findHiddenSubscriptionLink: { type: 'function', arity: 1 },
    getSubStoreApiUrl: { type: 'function', arity: 0 },
    getSubStoreOverview: { type: 'function', arity: 0 },
    getSubscription: { type: 'function', arity: 1 },
    getSubscriptionAuditSnapshot: { type: 'function', arity: 1 },
    isSubStoreConfigured: { type: 'function', arity: 0 },
    listCollectionSummaries: { type: 'function', arity: 0 },
    listCollections: { type: 'function', arity: 0 },
    listSubscriptionDetails: { type: 'function', arity: 0 },
    listSubscriptionSummaries: { type: 'function', arity: 0 },
    listSubscriptions: { type: 'function', arity: 0 },
    previewSubscription: { type: 'function', arity: 1 },
    setSubStoreApiUrl: { type: 'function', arity: 1 },
    setSubscriptionEnabled: { type: 'function', arity: 2 },
    subscriptionAccessInfo: { type: 'function', arity: 1 },
    subscriptionAccessTokenForLink: { type: 'function', arity: 1 },
    syncHiddenLinkAccessToken: { type: 'function', arity: 2 },
    updateCollection: { type: 'function', arity: 2 },
    updateSubscription: { type: 'function', arity: 2 },
  },
  notifications: {
    BARK_DEFAULT_SERVER: { type: 'string' },
    FEISHU_WEBHOOK_PREFIX: { type: 'string' },
    LEGACY_TYPE_LABEL: { type: 'string' },
    NOTIFICATION_EVENTS: { type: 'array' },
    NOTIFICATION_MAX_CHANNELS: { type: 'number' },
    NOTIFICATION_TYPES: { type: 'array' },
    NTFY_DEFAULT_SERVER: { type: 'string' },
    PUSHPLUS_ENDPOINT: { type: 'string' },
    SIGNATURE_HEADER: { type: 'string' },
    SIGNING_SECRET_MAX: { type: 'number' },
    SIGNING_SECRET_MIN: { type: 'number' },
    TEST_NOTIFICATION_PAYLOAD: { type: 'object' },
    TIMESTAMP_HEADER: { type: 'string' },
    buildChannelRequest: { type: 'function', arity: 2 },
    cancelPendingNotifications: { type: 'function', arity: 2 },
    channelAuditState: { type: 'function', arity: 1 },
    clearNotificationEventState: { type: 'function', arity: 2 },
    createChannel: { type: 'function', arity: 0 },
    deleteChannel: { type: 'function', arity: 1 },
    deliverOnce: { type: 'function', arity: 1 },
    dispatchEvent: { type: 'function', arity: 0 },
    errorReason: { type: 'function', arity: 1 },
    getChannel: { type: 'function', arity: 1 },
    isOfficialChannelHost: { type: 'function', arity: 2 },
    isSupportedType: { type: 'function', arity: 1 },
    listChannels: { type: 'function', arity: 0 },
    listDeliveries: { type: 'function', arity: 0 },
    maskChannelTarget: { type: 'function', arity: 1 },
    normalizeChannelInput: { type: 'function', arity: 0 },
    publicChannel: { type: 'function', arity: 1 },
    renameNotificationEventState: { type: 'function', arity: 4 },
    resetNotificationTimingForTest: { type: 'function', arity: 0 },
    setChannelEnabled: { type: 'function', arity: 2 },
    setNotificationTimingForTest: { type: 'function', arity: 0 },
    testDraftChannel: { type: 'function', arity: 0 },
    testSavedChannel: { type: 'function', arity: 1 },
    updateChannel: { type: 'function', arity: 1 },
    waitForNotificationsIdle: { type: 'function', arity: 0 },
  },
  settings: {
    AI_THINKING_MODES: { type: 'array' },
    AI_THINKING_OVERRIDES: { type: 'array' },
    BOOK_SOURCE_CHECK_INTERVAL_HOURS: { type: 'array' },
    CHECK_EXPIRE_DAYS_DEFAULT: { type: 'number' },
    CHECK_FLOW_THRESHOLD_DEFAULT: { type: 'number' },
    CHECK_INTERVAL_HOURS: { type: 'array' },
    DEFAULT_AI_BASE_URL: { type: 'string' },
    FILING_NUMBER_MAX_LENGTH: { type: 'number' },
    LOG_RETENTION_DAYS_DEFAULT: { type: 'number' },
    NOTIFY_DEDUPE_MINUTES_DEFAULT: { type: 'number' },
    VERSION_RETENTION_COUNT_DEFAULT: { type: 'number' },
    VERSION_RETENTION_COUNT_MAX: { type: 'number' },
    VERSION_RETENTION_COUNT_MIN: { type: 'number' },
    VERSION_RETENTION_DAYS_DEFAULT: { type: 'number' },
    VERSION_RETENTION_DAYS_MAX: { type: 'number' },
    VERSION_RETENTION_DAYS_MIN: { type: 'number' },
    getIcpNumber: { type: 'function', arity: 0 },
    getPoliceNumber: { type: 'function', arity: 0 },
    getPublicBaseUrl: { type: 'function', arity: 0 },
    getSettingsForClient: { type: 'function', arity: 0 },
    readAiConfig: { type: 'function', arity: 0 },
    readAiThinkingMinMaxTokens: { type: 'function', arity: 0 },
    readAiThinkingMode: { type: 'function', arity: 0 },
    readAiThinkingOverride: { type: 'function', arity: 0 },
    readBookSourceCheckSettings: { type: 'function', arity: 0 },
    readCheckSettings: { type: 'function', arity: 0 },
    readLogRetentionDays: { type: 'function', arity: 0 },
    readNotificationDedupeMinutes: { type: 'function', arity: 0 },
    readStoredAiThinkingMinMaxTokens: { type: 'function', arity: 0 },
    readStoredAiThinkingMode: { type: 'function', arity: 0 },
    readStoredLogRetentionDays: { type: 'function', arity: 0 },
    readVersionRetention: { type: 'function', arity: 0 },
    updateSettings: { type: 'function', arity: 0 },
    validateVersionRetention: { type: 'function', arity: 0 },
  },
};

/*
 * 发布口径收口任务新增的门面导出（名 → 函数 arity）：文件聚合公开响应需要
 * 与预览共用同一生成函数，由 src/aggregates.js 门面新增
 * buildFileAggregateContent。除此外各根门面仍不得出现新增导出。
 */
const FACADE_ADDED_EXPORTS = {
  aggregates: {
    buildFileAggregateContent: 1,
    clearAggregateContentCache: 1,
    getAggregateContentCacheInfo: 1,
    inspectAggregateContentCache: 3,
    isAllMembersDisabledError: 1,
    markAggregateContentCacheFailure: 1,
    saveAggregateContentCache: 1,
  },
};

// src/db.js 本批唯一允许新增的 re-export（名 → 函数 arity）；不得与 base 重名。
const DB_AGGREGATE_EXPORTS = {
  listAggregateRows: 0,
  findAggregateRowById: 1,
  findAggregateRowBySlug: 1,
  findAggregateRowBySlugAndKind: 2,
  insertAggregateRow: 2,
  updateAggregateRow: 3,
  deleteAggregateRow: 1,
  // 2.6.6 功能批：到期兜底扫描/条件改写（只服务于 aggregates + mcp_aggregations）。
  listEnabledExpiringAggregateRows: 1,
  disableExpiredAggregateRow: 3,
  // 2.7.0 内容快照：行级 SQL 归 db 私有子域，aggregates 域只经门面读写。
  readSubscriptionContentCacheRow: 2,
  writeSubscriptionContentCacheRow: 1,
  markSubscriptionContentCacheFailure: 1,
  listSubscriptionContentCacheInfo: 1,
  deleteSubscriptionContentCacheRows: 1,
  countSubscriptionContentCacheRows: 0,
  deleteAllSubscriptionContentCacheRows: 0,
};

// base src/aggregates.js 的 7 处 SQL（去换行/多余空白后冻结）。
const BASE_AGGREGATE_SQL = [
  'SELECT * FROM aggregates WHERE hidden = 0 ORDER BY updated_at DESC, id DESC',
  'SELECT * FROM aggregates WHERE id = ?',
  'SELECT * FROM aggregates WHERE slug = ?',
  'SELECT * FROM aggregates WHERE slug = ? AND kind = ?',
  'INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config, access_token, enabled, hidden, revision, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
  'UPDATE aggregates SET slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?, options = ?, config = ?, access_token = ?, enabled = ?, hidden = ?, revision = revision + 1, cached_content = NULL, cached_at = NULL, expires_at = ?, updated_at = ? WHERE id = ?',
  'DELETE FROM aggregates WHERE id = ?',
  'SELECT id, slug, name, expires_at FROM ? WHERE enabled = 1 AND expires_at IS NOT NULL',
  'UPDATE ? SET enabled = 0, updated_at = ? WHERE id = ? AND enabled = 1',
];

const NEW_CORE_DIRS = [
  ['src/modules/mcp-server/core/', 'src/mcp-server.js'],
  ['src/modules/resources/core/', 'src/resources.js'],
  ['src/modules/aggregates/core/', 'src/aggregates.js'],
  ['src/modules/logs/core/', 'src/logs.js'],
  ['src/modules/substore/core/', 'src/substore.js'],
  ['src/modules/settings/core/', 'src/settings.js'],
  ['src/modules/notifications/core/', 'src/notifications.js'],
];

// S6-6b-1 移交 owner 的既有私有目录（原 owner 根门面 → core 桥接文件）。
const TRANSFERRED_PRIVATE_DIRS = {
  'src/modules/resources/ai-config/': 'src/modules/resources/core/shared-deps.js',
  'src/modules/resources/normalize/': 'src/modules/resources/core/shared-deps.js',
  'src/modules/aggregates/normalize/': 'src/modules/aggregates/core/shared-deps.js',
  'src/modules/aggregates/config-build/': 'src/modules/aggregates/core/shared-deps.js',
  'src/modules/aggregates/stats/': 'src/modules/aggregates/core/shared-deps.js',
  'src/modules/logs/queries/': 'src/modules/logs/core/shared-deps.js',
  'src/modules/substore/hidden-links/': 'src/modules/substore/core/shared-deps.js',
  'src/modules/settings/update/': 'src/modules/settings/core/shared-deps.js',
  'src/modules/notifications/normalize/': 'src/modules/notifications/core/shared-deps.js',
  'src/modules/notifications/delivery/': 'src/modules/notifications/core/shared-deps.js',
  'src/modules/mcp-server/profiles/': 'src/modules/mcp-server/core/shared-deps.js',
};

function listJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function importSpecifiers(source) {
  const specs = [];
  const pattern = /(?:^|[^\w$.])(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) specs.push(match[1]);
  const bare = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(bare)) specs.push(match[1]);
  return specs;
}

function resolveFrom(rel, spec) {
  return path
    .relative(ROOT, path.resolve(path.dirname(path.join(ROOT, rel)), spec))
    .split(path.sep)
    .join('/');
}

function lineCount(source) {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

test('AC-01：8 根 ≤100 行，顶层语句仅 import / re-export / export const 字面量', () => {
  for (const rel of FACADE_FILES) {
    const source = read(rel);
    assert.ok(lineCount(source) <= 100, `${rel} ${lineCount(source)} 行 > 100`);
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    const offenders = [];
    for (const node of ast.body) {
      if (node.type === 'ImportDeclaration') continue;
      if (node.type === 'ExportNamedDeclaration') {
        if (node.source) continue;
        if (node.declaration?.type === 'VariableDeclaration') {
          const literal = node.declaration.declarations.every(
            (item) =>
              item.init &&
              ['Literal', 'ArrayExpression', 'ObjectExpression', 'UnaryExpression'].includes(
                item.init.type,
              ),
          );
          if (literal) continue;
        }
      }
      if (node.type === 'ExportAllDeclaration') {
        offenders.push([node.loc.start.line, 'export *']);
        continue;
      }
      offenders.push([node.loc.start.line, node.type]);
    }
    assert.deepEqual(offenders, [], `${rel} 非白名单语句`);
    assert.doesNotMatch(source, /\bexport\s+\*/, `${rel} 不得 export *`);
    assert.doesNotMatch(
      source,
      /\b(function|class)\s|=>|\bif\s*\(|\bfor\s*\(|\bwhile\s*\(|\btry\s*\{|\bnew\s+/,
      `${rel} 含实现语句`,
    );
  }
});

test('AC-02：8 根导出面保留 base 名称/typeof/arity；db.js 只新增登记过的 re-export', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s66b1-facade-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    const loaded = {};
    for (const rel of FACADE_FILES) loaded[rel] = await import(path.join(ROOT, rel));
    for (const [rel, expected] of Object.entries(BASE_EXPORTS)) {
      const mod = loaded[`src/${rel}.js`];
      for (const [name, shape] of Object.entries(expected)) {
        assert.ok(name in mod, `${rel} 缺少导出 ${name}`);
        const actualType = Array.isArray(mod[name]) ? 'array' : typeof mod[name];
        assert.equal(actualType, shape.type, `${rel}.${name} typeof`);
        if (shape.arity !== undefined) {
          assert.equal(mod[name].length, shape.arity, `${rel}.${name} arity`);
        }
      }
      const extra = Object.keys(mod).filter((name) => !(name in expected));
      if (rel === 'db') {
        assert.deepEqual([...extra].sort(), Object.keys(DB_AGGREGATE_EXPORTS).sort());
        for (const [name, arity] of Object.entries(DB_AGGREGATE_EXPORTS)) {
          assert.equal(typeof mod[name], 'function', `db.${name} typeof`);
          assert.equal(mod[name].length, arity, `db.${name} arity`);
          assert.ok(!(name in expected), `db.${name} 与 base 导出重名`);
        }
      } else {
        const allowed = Object.keys(FACADE_ADDED_EXPORTS[rel] || {});
        assert.deepEqual([...extra].sort(), [...allowed].sort(), `${rel} 出现未登记的新增导出`);
        for (const [name, arity] of Object.entries(FACADE_ADDED_EXPORTS[rel] || {})) {
          assert.equal(typeof mod[name], 'function', `${rel}.${name} typeof`);
          assert.equal(mod[name].length, arity, `${rel}.${name} arity`);
          assert.ok(!(name in expected), `${rel}.${name} 与 base 导出重名`);
        }
      }
    }
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

function literalSql(node) {
  if (!node) return null;
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((quasi) => quasi.value.raw).join(' ? ');
  }
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  return null;
}

test('AC-06：src/db/aggregates.js 恰 9 处 .prepare（2.6.6 增到期扫描），SQL 归一化与 base 逐字一致', () => {
  const rel = 'src/db/aggregates.js';
  const source = read(rel);
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const sql = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      node.callee.property?.name === 'prepare' &&
      node.callee.object?.name === 'db'
    ) {
      const text = literalSql(node.arguments[0]);
      if (text !== null) sql.push(text.replace(/\s+/g, ' ').trim());
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object' && value.type) visit(value);
    }
  };
  visit(ast);
  assert.equal(sql.length, 9, `db/aggregates.js .prepare 数量 ${sql.length}`);
  assert.deepEqual(sql, BASE_AGGREGATE_SQL, 'SQL 文本/顺序与 base 不一致');
  const dbSpecs = importSpecifiers(source).map((spec) => resolveFrom(rel, spec));
  assert.deepEqual(dbSpecs, ['src/db/connection.js'], 'db 子域只 import ./connection.js');
  for (const spec of importSpecifiers(read('src/db/bootstrap.js'))) {
    const target = resolveFrom('src/db/bootstrap.js', spec);
    assert.ok(target.startsWith('src/db/'), `bootstrap 越界 import：${spec}`);
  }
  assert.doesNotMatch(read('src/aggregates.js'), /\.prepare\(/);
  assert.equal(fs.readdirSync(path.join(ROOT, 'src/modules/aggregates')).includes('core'), true);
  for (const file of listJsFiles(path.join(ROOT, 'src/modules/aggregates'))) {
    assert.doesNotMatch(
      fs.readFileSync(file, 'utf8'),
      /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/,
      `${path.relative(ROOT, file)} 含 SQL`,
    );
  }
});

test('AC-06：resources/aggregates 域 0 SQL/0 fetch/0 console/0 跨域/0 反向 server.js', () => {
  const domains = [
    ['src/modules/resources', /modules\/aggregates/],
    ['src/modules/aggregates', /modules\/resources/],
  ];
  for (const [dir, crossDomain] of domains) {
    const files = listJsFiles(path.join(ROOT, dir));
    assert.ok(files.length >= 5, `${dir} 文件过少`);
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const rel = path.relative(ROOT, file);
      assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/, rel);
      assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${rel} 直接 fetch`);
      assert.doesNotMatch(source, /\bconsole\./, `${rel} 直接 console`);
      assert.doesNotMatch(
        source,
        /from\s+['"][^'"]*server\.js['"]/,
        `${rel} 反向 import server.js`,
      );
      assert.doesNotMatch(source, crossDomain, `${rel} 跨域 import`);
    }
  }
});

test('AC-07/H-4：PRIVATE_DIRS 65 条，7 个 core 目录与 11 个移交 owner 正确', () => {
  assert.equal(PRIVATE_DIRS.length, 65);
  const byDir = new Map(PRIVATE_DIRS.map((item) => [item.dir, item.owner]));
  for (const [dir, owner] of NEW_CORE_DIRS) {
    assert.equal(byDir.get(dir), owner, `${dir} owner`);
    assert.equal(privateDirViolation(owner, `${dir}shared-deps.js`), null, `${dir} owner 引用`);
    assert.equal(
      privateDirViolation('src/app.js', `${dir}index.js`)?.private,
      true,
      `${dir} 非 owner`,
    );
  }
  for (const [dir, owner] of Object.entries(TRANSFERRED_PRIVATE_DIRS)) {
    assert.equal(byDir.get(dir), owner, `${dir} owner`);
  }
  assert.equal(byDir.get('src/db/'), 'src/db.js');
  const dirs = PRIVATE_DIRS.map((item) => item.dir);
  assert.equal(new Set(dirs).size, dirs.length, 'PRIVATE_DIRS 重复条目');
});

test('AC-07/H-4：新 core 目录只被 owner 与目录内部引用；根门面不直接 import 既有私有目录', () => {
  const sources = [...listJsFiles(path.join(ROOT, 'src')), path.join(ROOT, 'server.js')];
  for (const [dir, owner] of NEW_CORE_DIRS) {
    const absDir = path.resolve(ROOT, dir);
    const importers = new Set();
    for (const file of sources) {
      const from = path.relative(ROOT, file).split(path.sep).join('/');
      for (const spec of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        if (!target.startsWith(absDir)) continue;
        const inside = file === absDir || file.startsWith(`${absDir}${path.sep}`);
        if (!inside) importers.add(from);
      }
    }
    // B3a：3.0 组合根显式引用 settings core 的注入实现（旧根门面仍是 owner）。
    const expected =
      dir === 'src/modules/settings/core/'
        ? [owner, 'src/composition/b3a-services.js'].sort()
        : [owner];
    assert.deepEqual([...importers].sort(), expected, `${dir} importer`);
  }
  for (const rel of FACADE_FILES) {
    for (const spec of importSpecifiers(read(rel))) {
      if (!spec.startsWith('.')) continue;
      const target = resolveFrom(rel, spec);
      for (const dir of Object.keys(TRANSFERRED_PRIVATE_DIRS)) {
        assert.ok(!target.startsWith(dir), `${rel} 直接 import 既有私有目录 ${dir}`);
      }
    }
  }
});

test('H-4/H-5：桥接文件只有 import/re-export；本批新目录函数 ≤60', () => {
  for (const rel of new Set(Object.values(TRANSFERRED_PRIVATE_DIRS))) {
    const bridge = path.join(ROOT, rel);
    const source = fs.readFileSync(bridge, 'utf8');
    assert.ok(lineCount(source) <= 100, `${bridge} 过长`);
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const node of ast.body) {
      assert.ok(
        ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type),
        `${path.relative(ROOT, bridge)} 含逻辑语句 ${node.type}`,
      );
      if (node.type === 'ExportNamedDeclaration') assert.ok(node.source, '桥接不得本地导出');
    }
  }
  const files = [
    'src/db/bootstrap.js',
    'src/db/aggregates.js',
    ...NEW_CORE_DIRS.flatMap(([dir]) => listJsFiles(path.join(ROOT, dir))),
  ];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const parsed = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
    assert.ok(parsed.ok, `${rel} 函数解析失败`);
    for (const fn of parsed.functions) {
      assert.ok(fn.length <= 60, `${rel}:${fn.startLine} ${fn.key} ${fn.length} > 60`);
    }
  }
});

test('H-6/M-2/M-3：启动副作用、版部位点与模块级单例唯一', () => {
  const sources = listJsFiles(path.join(ROOT, 'src')).map((file) => ({
    rel: path.relative(ROOT, file).split(path.sep).join('/'),
    source: fs.readFileSync(file, 'utf8'),
  }));
  const countMatches = (pattern) =>
    sources.flatMap(({ rel, source }) => [...source.matchAll(pattern)].map(() => rel));
  assert.deepEqual(countMatches(/runMigrations\(DB_BOOT_DEPS\)/g), ['src/db/bootstrap.js']);
  assert.equal(
    [...read('src/db/bootstrap.js').matchAll(/function migrateAiModelTypes\(/g)].length,
    1,
    'bootstrap 包装函数数量',
  );
  assert.doesNotMatch(read('src/db.js'), /function migrateAiModelTypes\(/);
  assert.deepEqual(countMatches(/^ensureMcpProfiles\(\);$/gm), [
    'src/modules/mcp-server/core/tool-config.js',
  ]);
  const version = JSON.parse(read('package.json')).version;
  const versionSite = new RegExp(`packageInfo\\.version \\|\\| '${version.replace(/\./g, '\\.')}'`);
  assert.deepEqual(countMatches(/packageInfo\.version \|\|/g), [
    'src/modules/mcp-server/core/constants.js',
  ]);
  assert.match(read('src/modules/mcp-server/core/constants.js'), versionSite);
  for (const name of [
    'apiUrlOverride',
    'accessQueue',
    'accessFlushScheduled',
    'accessInsertStmt',
    'accessDropped',
    'aggregateCollectionSync',
    'aggregateCollectionInflight',
  ]) {
    assert.equal(
      countMatches(new RegExp(`(?:^|\\n)(?:const|let)\\s+${name}\\b`, 'g')).length,
      1,
      `${name} 单例数量`,
    );
  }
});
