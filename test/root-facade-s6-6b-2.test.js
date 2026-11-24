/**
 * S6-6b-2 根门面/归属静态断言（AC-01/02/04/05/07/08）。
 *
 * - 8 个根文件 ≤100 行且顶层语句仅 import / re-export / export const 字面量；
 * - 导出名称/typeof/arity 与 base 21104a1 冻结表一致（234 项，逐根对账）；
 * - 18 处 .prepare SQL 归一化文本与 base 逐字一致，根门面 0、aggregates 域 0；
 * - PRIVATE_DIRS 64 条：4 个新 core owner 根门面、22 个既有目录 owner 移交桥接；
 * - 新 core 只被 owner 与目录内部引用；core 不反向 import 本域根门面；桥接仅转发；
 * - 本批 8 个 core 目录（含迁入的 tvbox-aggregates/index）函数 ≤60。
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
  'src/tvbox.js',
  'src/book-source-checks.js',
  'src/versions.js',
  'src/mcp.js',
  'src/audit-detail.js',
  'src/subscription-checks.js',
  'src/tvbox-checks.js',
  'src/tvbox-aggregates.js',
];

// base 21104a1 导出面冻结（名称 → typeof / 函数 arity / 常量形状）。
const BASE_EXPORTS = {
  tvbox: {
    TVBOX_DEFAULT_OPTIONS: { type: 'object', keys: 3 },
    TVBOX_FETCH_TIMEOUT_MS: { type: 'number' },
    TVBOX_MAX_BYTES: { type: 'number' },
    TVBOX_MAX_EXPANDED_SOURCES: { type: 'number' },
    TVBOX_MAX_SOURCES: { type: 'number' },
    TVBOX_SPEC_VERSION: { type: 'number' },
    assertSafeUrl: { type: 'function', arity: 1 },
    buildTvboxConfig: { type: 'function', arity: 1 },
    collectTvboxWarnings: { type: 'function', arity: 1 },
    decodeTvboxPayload: { type: 'function', arity: 1 },
    fetchRemoteText: { type: 'function', arity: 1 },
    isBlockedHostname: { type: 'function', arity: 1 },
    isPrivateIp: { type: 'function', arity: 1 },
    isTvboxMultiRepo: { type: 'function', arity: 1 },
    normalizeTvboxMultiRepoUrls: { type: 'function', arity: 1 },
    normalizeTvboxSpec: { type: 'function', arity: 0 },
    parseJsonDocument: { type: 'function', arity: 1 },
    parseTvboxJson: { type: 'function', arity: 1 },
    parseTvboxSpecContent: { type: 'function', arity: 1 },
    resolveRelativeTvboxUrls: { type: 'function', arity: 2 },
    validateTvboxConfig: { type: 'function', arity: 1 },
  },
  'book-source-checks': {
    BOOK_SOURCE_CHECK_HISTORY_LIMIT: { type: 'number' },
    BOOK_SOURCE_CHECK_MAX_REQUESTS: { type: 'number' },
    BOOK_SOURCE_CHECK_MAX_SOURCES: { type: 'number' },
    BOOK_SOURCE_CHECK_STATUSES: { type: 'array', length: 3 },
    BOOK_SOURCE_EXPIRE_DAYS: { type: 'number' },
    BOOK_SOURCE_KEY_PLACEHOLDER: { type: 'string' },
    DEFAULT_BOOK_SOURCE_UA: { type: 'string' },
    REASON_META: { type: 'object', keys: 25 },
    __test: {
      type: 'object',
      testKeys: {
        analyzeBookSourceTarget: { type: 'function', arity: 1 },
        analyzeL1: { type: 'function', arity: 1 },
        analyzeL2: { type: 'function', arity: 1 },
        buildBookSourceNotification: { type: 'function', arity: 1 },
        buildBookSourceUniverse: { type: 'function', arity: 0 },
        combineBookSourceProbes: { type: 'function', arity: 1 },
        detectBookSourceChallenge: { type: 'function', arity: 3 },
        exportHost: { type: 'function', arity: 1 },
        finalizeSourceTimeout: { type: 'function', arity: 6 },
        hashOf: { type: 'function', arity: 1 },
        insertCheckRow: { type: 'function', arity: 1 },
        latestRows: { type: 'function', arity: 0 },
        notifyCompletedRun: { type: 'function', arity: 1 },
        parseBookSourceUserAgent: { type: 'function', arity: 1 },
        resetBookSourceCheckTimingForTest: { type: 'function', arity: 0 },
        runLimitState: { type: 'function', arity: 0 },
        setBookSourceCheckTimingForTest: { type: 'function', arity: 0 },
        shouldNotifyBookSourceRun: { type: 'function', arity: 0 },
        singleLimitState: { type: 'function', arity: 1 },
      },
    },
    analyzeBookSourceTarget: { type: 'function', arity: 1 },
    buildBookSourceNotification: { type: 'function', arity: 1 },
    buildBookSourceUniverse: { type: 'function', arity: 0 },
    cancelBookSourceCheckRun: { type: 'function', arity: 1 },
    collectBookSourceUrls: { type: 'function', arity: 2 },
    combineBookSourceProbes: { type: 'function', arity: 1 },
    detectBookSourceChallenge: { type: 'function', arity: 3 },
    estimateBookSourceCheckScope: { type: 'function', arity: 0 },
    exportBookSourceCheckCsv: { type: 'function', arity: 0 },
    getActiveSuspectHashes: { type: 'function', arity: 0 },
    getBookSourceCheckDetail: { type: 'function', arity: 1 },
    getBookSourceCheckOverview: { type: 'function', arity: 0 },
    getBookSourceCheckRun: { type: 'function', arity: 1 },
    getBookSourceHealthMap: { type: 'function', arity: 0 },
    listBookSourceCheckRuns: { type: 'function', arity: 0 },
    markInterruptedBookSourceRuns: { type: 'function', arity: 0 },
    parseBookSourceUserAgent: { type: 'function', arity: 1 },
    previewBookSourceHealthAggregate: { type: 'function', arity: 0 },
    probeBookSourceEntry: { type: 'function', arity: 1 },
    probeBookSourceUrl: { type: 'function', arity: 1 },
    purgeBookSourceCheckData: { type: 'function', arity: 0 },
    reasonLabel: { type: 'function', arity: 1 },
    resetBookSourceCheckTimingForTest: { type: 'function', arity: 0 },
    runBookSourceAutoTickForTest: { type: 'function', arity: 0 },
    runSingleBookSourceCheck: { type: 'function', arity: 1 },
    setBookSourceCheckTimingForTest: { type: 'function', arity: 0 },
    startBookSourceCheckRun: { type: 'function', arity: 0 },
    startBookSourceChecks: { type: 'function', arity: 0 },
    statusLabel: { type: 'function', arity: 1 },
    stopBookSourceChecks: { type: 'function', arity: 0 },
    summarizeBookSourceHealthForUrls: { type: 'function', arity: 1 },
  },
  versions: {
    VERSIONED_KINDS: { type: 'object', keys: 0 },
    VERSION_NOTE: { type: 'string' },
    VERSION_PAYLOAD_VERSION: { type: 'number' },
    VERSION_SOURCES: { type: 'array', length: 4 },
    VERSION_SOURCE_LABELS: { type: 'object', keys: 4 },
    aiFlagsForPayload: { type: 'function', arity: 1 },
    buildVersionPayload: { type: 'function', arity: 1 },
    cleanupAllResourceVersions: { type: 'function', arity: 0 },
    cleanupResourceVersions: { type: 'function', arity: 1 },
    computeVersionSummary: { type: 'function', arity: 2 },
    diffResourceVersions: { type: 'function', arity: 3 },
    listResourceVersions: { type: 'function', arity: 1 },
    recordResourceVersion: { type: 'function', arity: 1 },
    recordVersionSafe: { type: 'function', arity: 1 },
    redactUrlsInText: { type: 'function', arity: 1 },
    restoreResourceVersion: { type: 'function', arity: 2 },
    startVersionRetention: { type: 'function', arity: 0 },
    stopVersionRetention: { type: 'function', arity: 0 },
    versionContentBytes: { type: 'function', arity: 1 },
    versionPayloadHash: { type: 'function', arity: 1 },
  },
  mcp: {
    MCP_ARGS_MAX: { type: 'number' },
    MCP_ARGS_TOTAL_MAX: { type: 'number' },
    MCP_ARG_MAX: { type: 'number' },
    MCP_CACHE_BUDGET_MS: { type: 'number' },
    MCP_CACHE_TTL_MS: { type: 'number' },
    MCP_COMMAND_MAX: { type: 'number' },
    MCP_ENV_MAX: { type: 'number' },
    MCP_EXPORT_FORMATS: { type: 'array', length: 2 },
    MCP_HEADER_MAX: { type: 'number' },
    MCP_NAME_MAX: { type: 'number' },
    MCP_TIMEOUT_DEFAULT: { type: 'number' },
    MCP_TIMEOUT_MAX: { type: 'number' },
    MCP_TIMEOUT_MIN: { type: 'number' },
    MCP_TRANSPORTS: { type: 'array', length: 4 },
    MCP_URL_MAX: { type: 'number' },
    MCP_VALUE_MAX: { type: 'number' },
    aggregationSlugExists: { type: 'function', arity: 1 },
    assertAggregationExists: { type: 'function', arity: 1 },
    createAggregationServer: { type: 'function', arity: 2 },
    createMcpAggregation: { type: 'function', arity: 1 },
    createMcpServer: { type: 'function', arity: 1 },
    decodeMcpConfig: { type: 'function', arity: 1 },
    deleteAggregationServer: { type: 'function', arity: 2 },
    deleteMcpAggregation: { type: 'function', arity: 1 },
    deleteMcpServer: { type: 'function', arity: 1 },
    deleteToolCache: { type: 'function', arity: 2 },
    ensureAggregationServerTools: { type: 'function', arity: 2 },
    ensureResourceTools: { type: 'function', arity: 1 },
    exportMcpConfig: { type: 'function', arity: 0 },
    getAggregationBySlug: { type: 'function', arity: 1 },
    getAggregationRow: { type: 'function', arity: 1 },
    getAggregationServerBySlug: { type: 'function', arity: 2 },
    getAggregationServerRow: { type: 'function', arity: 2 },
    getAggregationToolsConfig: { type: 'function', arity: 1 },
    getMcpAggregation: { type: 'function', arity: 1 },
    getMcpResource: { type: 'function', arity: 1 },
    getMcpResourceBySlug: { type: 'function', arity: 1 },
    getMcpResourceRow: { type: 'function', arity: 1 },
    getResourceToolsConfig: { type: 'function', arity: 1 },
    getToolCache: { type: 'function', arity: 2 },
    isToolCacheStale: { type: 'function', arity: 1 },
    listAggregationRows: { type: 'function', arity: 0 },
    listAggregationServerRows: { type: 'function', arity: 1 },
    listMcpAggregations: { type: 'function', arity: 0 },
    listMcpResourceRows: { type: 'function', arity: 0 },
    listMcpResources: { type: 'function', arity: 0 },
    normalizeAggregationInput: { type: 'function', arity: 1 },
    normalizeMcpServerInput: { type: 'function', arity: 1 },
    refreshAggregationServerTools: { type: 'function', arity: 2 },
    refreshResourceTools: { type: 'function', arity: 1 },
    resourceSlugExists: { type: 'function', arity: 1 },
    saveAggregationToolPrefs: { type: 'function', arity: 1 },
    saveResourceToolPrefs: { type: 'function', arity: 1 },
    saveToolCache: { type: 'function', arity: 2 },
    serializeAggregation: { type: 'function', arity: 1 },
    serializeAggregationMember: { type: 'function', arity: 1 },
    serializeMcpResource: { type: 'function', arity: 1 },
    updateAggregationServer: { type: 'function', arity: 3 },
    updateMcpAggregation: { type: 'function', arity: 2 },
    updateMcpServer: { type: 'function', arity: 2 },
    upstreamRow: { type: 'function', arity: 1 },
    validateMcpSlug: { type: 'function', arity: 1 },
  },
  'audit-detail': {
    AUDIT_DETAIL_BUDGET: { type: 'number' },
    AUDIT_DETAIL_MAX: { type: 'number' },
    AUDIT_DETAIL_VERSION: { type: 'number' },
    aggregateCreateAudit: { type: 'function', arity: 1 },
    aggregateDeleteAudit: { type: 'function', arity: 1 },
    aggregateToggleAudit: { type: 'function', arity: 2 },
    aggregateUpdateAudit: { type: 'function', arity: 2 },
    buildAuditDetail: { type: 'function', arity: 0 },
    credentialsUpdateAudit: { type: 'function', arity: 0 },
    maskHost: { type: 'function', arity: 1 },
    maskHostList: { type: 'function', arity: 1 },
    maskUrl: { type: 'function', arity: 1 },
    notificationCreateAudit: { type: 'function', arity: 1 },
    notificationDeleteAudit: { type: 'function', arity: 1 },
    notificationToggleAudit: { type: 'function', arity: 2 },
    notificationUpdateAudit: { type: 'function', arity: 2 },
    resourceCreateAudit: { type: 'function', arity: 1 },
    resourceDeleteAudit: { type: 'function', arity: 1 },
    resourceDuplicateAudit: { type: 'function', arity: 2 },
    resourceImportAudit: { type: 'function', arity: 1 },
    resourceRestoreAudit: { type: 'function', arity: 2 },
    resourceSyncAudit: { type: 'function', arity: 2 },
    resourceUpdateAudit: { type: 'function', arity: 2 },
    settingsUpdateAudit: { type: 'function', arity: 2 },
    setupAudit: { type: 'function', arity: 0 },
    subscriptionCreateAudit: { type: 'function', arity: 1 },
    subscriptionDeleteAudit: { type: 'function', arity: 1 },
    subscriptionToggleAudit: { type: 'function', arity: 3 },
    subscriptionUpdateAudit: { type: 'function', arity: 2 },
  },
  'subscription-checks': {
    DEFAULT_SUBSCRIPTION_UA: { type: 'string' },
    PROBE_ERROR_CODES: { type: 'object', keys: 0 },
    __test: {
      type: 'object',
      testKeys: {
        CHECK_INTERVAL_HOURS: { type: 'array', length: 3 },
        CONCURRENCY: { type: 'number' },
        HISTORY_DAYS: { type: 'number' },
        HISTORY_LIMIT: { type: 'number' },
        MANUAL_COOLDOWN_MS: { type: 'number' },
        RUN_ALL_BUDGET_MS: { type: 'number' },
        expireInfo: { type: 'function', arity: 2 },
        flowPercent: { type: 'function', arity: 1 },
        signatureOf: { type: 'function', arity: 1 },
        usedBytes: { type: 'function', arity: 1 },
      },
    },
    classifyProbeError: { type: 'function', arity: 1 },
    errorKindLabel: { type: 'function', arity: 1 },
    evaluateThreshold: { type: 'function', arity: 1 },
    getRun: { type: 'function', arity: 1 },
    getSubscriptionCheckDetail: { type: 'function', arity: 1 },
    getSubscriptionCheckOverview: { type: 'function', arity: 0 },
    parseSubscriptionUserInfo: { type: 'function', arity: 1 },
    probeSubscriptionUrl: { type: 'function', arity: 1 },
    purgeSubscriptionCheckData: { type: 'function', arity: 1 },
    renameSubscriptionCheckData: { type: 'function', arity: 2 },
    runAllLimitState: { type: 'function', arity: 0 },
    runAutoTickForTest: { type: 'function', arity: 0 },
    runSubscriptionCheck: { type: 'function', arity: 1 },
    startRunAll: { type: 'function', arity: 0 },
    startSubscriptionChecks: { type: 'function', arity: 0 },
    statusLabel: { type: 'function', arity: 1 },
    stopSubscriptionChecks: { type: 'function', arity: 0 },
  },
  'tvbox-checks': {
    DEFAULT_TVBOX_UA: { type: 'string' },
    TVBOX_CHANNEL_STORE_LIMIT: { type: 'number' },
    TVBOX_CHECK_HISTORY_LIMIT: { type: 'number' },
    TVBOX_CHECK_MAX_REQUESTS: { type: 'number' },
    TVBOX_CHECK_MAX_RESOURCES: { type: 'number' },
    TVBOX_CHECK_MAX_TARGETS: { type: 'number' },
    TVBOX_CHECK_RETENTION_DAYS: { type: 'number' },
    TVBOX_CHECK_STATUSES: { type: 'array', length: 3 },
    TVBOX_LIVE_CACHE_TTL_MS: { type: 'number' },
    TVBOX_REASON_META: { type: 'object', keys: 24 },
    TVBOX_SAMPLE_MAX: { type: 'number' },
    TVBOX_SAMPLE_PER_LIST: { type: 'number' },
    __test: {
      type: 'object',
      testKeys: {
        analyzeTvboxTargetUrl: { type: 'function', arity: 1 },
        extractTvboxTargets: { type: 'function', arity: 1 },
        getResourceChannels: { type: 'function', arity: 1 },
        judgeJsonTarget: { type: 'function', arity: 1 },
        judgeLiveTarget: { type: 'function', arity: 1 },
        notifyCompletedRun: { type: 'function', arity: 1 },
        parseM3u: { type: 'function', arity: 1 },
        parseTxt: { type: 'function', arity: 1 },
        probeChannel: { type: 'function', arity: 4 },
        shouldNotifyTvboxRun: { type: 'function', arity: 0 },
      },
    },
    analyzeTvboxTargetUrl: { type: 'function', arity: 1 },
    buildTvboxNotification: { type: 'function', arity: 1 },
    buildTvboxUniverse: { type: 'function', arity: 0 },
    cancelTvboxCheckRun: { type: 'function', arity: 1 },
    extractTvboxTargets: { type: 'function', arity: 1 },
    getTvboxCheckDetail: { type: 'function', arity: 1 },
    getTvboxCheckRun: { type: 'function', arity: 1 },
    getTvboxCheckSummary: { type: 'function', arity: 0 },
    invalidateTvboxLiveChannels: { type: 'function', arity: 1 },
    listTvboxCheckRuns: { type: 'function', arity: 0 },
    markInterruptedTvboxRuns: { type: 'function', arity: 0 },
    parseTvboxLiveList: { type: 'function', arity: 1 },
    previewTvboxTemplates: { type: 'function', arity: 1 },
    probeTvboxTarget: { type: 'function', arity: 1 },
    purgeTvboxCheckData: { type: 'function', arity: 0 },
    resetTvboxCheckTimingForTest: { type: 'function', arity: 0 },
    setTvboxCheckTimingForTest: { type: 'function', arity: 0 },
    startTvboxCheckRun: { type: 'function', arity: 0 },
    startTvboxChecks: { type: 'function', arity: 0 },
    stopTvboxChecks: { type: 'function', arity: 0 },
    tvboxReasonLabel: { type: 'function', arity: 1 },
    tvboxStatusLabel: { type: 'function', arity: 1 },
    tvboxTargetTypeLabel: { type: 'function', arity: 1 },
  },
  'tvbox-aggregates': {
    buildTvboxAggregateBody: { type: 'function', arity: 1 },
    buildTvboxIndex: { type: 'function', arity: 1 },
    buildTvboxMergedBody: { type: 'function', arity: 1 },
    clearTvboxCache: { type: 'function', arity: 1 },
    getTvboxCacheInfo: { type: 'function', arity: 1 },
    previewTvboxAggregate: { type: 'function', arity: 1 },
  },
};

// PRIVATE_DIRS 目标（60→64）。
const NEW_CORE_DIRS = [
  ['src/modules/tvbox/core/', 'src/tvbox.js'],
  ['src/modules/book-source-checks/core/', 'src/book-source-checks.js'],
  ['src/modules/tvbox-checks/core/', 'src/tvbox-checks.js'],
  ['src/modules/tvbox-aggregates/core/', 'src/tvbox-aggregates.js'],
];

// 22 条 owner 移交：既有私有目录 → 本域桥接（mcp normalize/export 经 p5 唯一入口 service.js）。
const TRANSFERRED_PRIVATE_DIRS = {
  'src/modules/tvbox/config/': 'src/modules/tvbox/core/shared-deps.js',
  'src/modules/tvbox/normalize/': 'src/modules/tvbox/core/shared-deps.js',
  'src/modules/tvbox/merge/': 'src/modules/tvbox/core/shared-deps.js',
  'src/modules/book-source-checks/fetch/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/run/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/overview/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/export/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/detail/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/maintenance/':
    'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/book-source-checks/auto/': 'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/mcp-server/normalize/': 'src/modules/mcp-server/service.js',
  'src/modules/mcp-server/export/': 'src/modules/mcp-server/service.js',
  'src/modules/audit-detail/resources/': 'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/audit-detail/aggregates/': 'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/audit-detail/subscriptions/': 'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/audit-detail/notifications/': 'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/audit-detail/ai/': 'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/subscription-checks/probe/': 'src/modules/subscription-checks/core/shared-deps.js',
  'src/modules/subscription-checks/run/': 'src/modules/subscription-checks/core/shared-deps.js',
  'src/modules/tvbox-checks/fetch/': 'src/modules/tvbox-checks/core/shared-deps.js',
  'src/modules/tvbox-checks/run/': 'src/modules/tvbox-checks/core/shared-deps.js',
  'src/modules/tvbox-aggregates/index/': 'src/modules/tvbox-aggregates/core/shared-deps.js',
};

// base 21104a1 的 18 处 SQL（去换行/多余空白后冻结；位置按 HEAD 归属文件列出）。
const BASE_SQL_BY_FILE = {
  'src/modules/book-source-checks/core/health.js': [
    'INSERT INTO book_source_checks (run_id, source_hash, source_name, source_group, host, l2_host, status, reason_code, stage, probe_level, http_status_l1, http_status_l2, attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated, trigger, checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    'SELECT c.* FROM book_source_checks c JOIN (SELECT source_hash, MAX(id) AS id FROM book_source_checks GROUP BY source_hash) m ON m.id = c.id',
    "SELECT c.* FROM book_source_checks c JOIN ( SELECT source_hash, MAX(id) AS id FROM book_source_checks WHERE trigger = 'single' GROUP BY source_hash ) m ON m.id = c.id",
  ],
  'src/modules/versions/core/list.js': [
    'SELECT id, version_no FROM resource_versions WHERE resource_id = ? AND content_hash = ? AND payload_version = ? ORDER BY version_no DESC LIMIT 1',
    'SELECT COUNT(*) AS count FROM resource_versions WHERE resource_id = ?',
    'SELECT * FROM resource_versions WHERE resource_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?',
  ],
  'src/modules/versions/core/diff.js': [
    'SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?',
  ],
  'src/modules/tvbox-checks/core/queries.js': [
    'DELETE FROM tvbox_live_channels WHERE resource_id = ?',
    'SELECT run_id FROM tvbox_live_channels WHERE resource_id = ? AND checked_at >= ? ORDER BY checked_at DESC, id DESC LIMIT 1',
    'SELECT * FROM tvbox_live_channels WHERE resource_id = ? AND run_id = ? AND checked_at >= ? ORDER BY target_hash ASC, channel_index ASC, id ASC',
  ],
  'src/modules/tvbox-checks/core/detail.js': [
    'SELECT * FROM tvbox_check_runs WHERE run_id = ?',
    'SELECT * FROM tvbox_checks WHERE run_id = ? ORDER BY id ASC',
    'SELECT * FROM tvbox_live_channels WHERE run_id = ? AND resource_id = ? AND target_hash = ? ORDER BY channel_index ASC, id ASC LIMIT ?',
  ],
  'src/modules/tvbox-aggregates/core/cache.js': [
    'SELECT revision FROM aggregates WHERE id = ?',
    'SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?',
    'INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature, last_error) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(aggregate_id) DO UPDATE SET content = excluded.content, cached_at = excluded.cached_at, signature = excluded.signature, last_error = NULL',
    'UPDATE aggregate_tvbox_cache SET last_error = ? WHERE aggregate_id = ?',
    'DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?',
  ],
};

const CORE_DIRS = [
  'src/modules/tvbox/core/',
  'src/modules/book-source-checks/core/',
  'src/modules/versions/core/',
  'src/modules/mcp/core/',
  'src/modules/audit-detail/core/',
  'src/modules/subscription-checks/core/',
  'src/modules/tvbox-checks/core/',
  'src/modules/tvbox-aggregates/core/',
  'src/modules/tvbox-aggregates/index/',
];

const BRIDGE_FILES = [
  'src/modules/tvbox/core/shared-deps.js',
  'src/modules/book-source-checks/core/shared-deps.js',
  'src/modules/mcp/core/shared-deps.js',
  'src/modules/audit-detail/core/shared-deps.js',
  'src/modules/subscription-checks/core/shared-deps.js',
  'src/modules/tvbox-checks/core/shared-deps.js',
  'src/modules/tvbox-aggregates/core/shared-deps.js',
  'src/modules/mcp-server/service.js',
];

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

function literalSql(node) {
  if (!node) return null;
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((quasi) => quasi.value.raw).join(' ? ');
  }
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  return null;
}

function extractSql(source) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const sql = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      node.callee.property?.name === 'prepare'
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
  return sql;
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
  const rootFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((name) => name.endsWith('.js'));
  assert.equal(rootFiles.length, 30, 'src/*.js 根文件数');
});

test('AC-02：8 根导出面与 base 21104a1 完全一致（234 项，含 __test 键集）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s66b2-facade-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    let total = 0;
    for (const rel of FACADE_FILES) {
      const name = rel.slice('src/'.length, -'.js'.length);
      const expected = BASE_EXPORTS[name];
      assert.ok(expected, `${name} 缺少冻结表`);
      const mod = await import(path.join(ROOT, rel));
      const actualNames = Object.keys(mod).sort();
      assert.deepEqual(actualNames, Object.keys(expected).sort(), `${name} 导出名称集合`);
      total += actualNames.length;
      for (const [key, shape] of Object.entries(expected)) {
        const value = mod[key];
        const actualType = Array.isArray(value) ? 'array' : typeof value;
        assert.equal(actualType, shape.type, `${name}.${key} typeof`);
        if (shape.arity !== undefined) {
          assert.equal(value.length, shape.arity, `${name}.${key} arity`);
        }
        if (shape.length !== undefined) {
          assert.equal(value.length, shape.length, `${name}.${key} 元素数`);
        }
        if (shape.keys !== undefined) {
          assert.equal(Object.keys(value).length, shape.keys, `${name}.${key} 键数`);
        }
        if (shape.testKeys !== undefined) {
          const innerNames = Object.keys(value).sort();
          assert.deepEqual(innerNames, Object.keys(shape.testKeys).sort(), `${name}.__test 键集`);
          for (const [inner, innerShape] of Object.entries(shape.testKeys)) {
            const innerValue = value[inner];
            const innerType = Array.isArray(innerValue) ? 'array' : typeof innerValue;
            assert.equal(innerType, innerShape.type, `${name}.__test.${inner} typeof`);
            if (innerShape.arity !== undefined) {
              assert.equal(innerValue.length, innerShape.arity, `${name}.__test.${inner} arity`);
            }
            if (innerShape.length !== undefined) {
              assert.equal(innerValue.length, innerShape.length, `${name}.__test.${inner} 元素数`);
            }
          }
        }
      }
    }
    assert.equal(total, 234, '导出总数');
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('AC-07：PRIVATE_DIRS 64 条，4 个新 core 与 22 个移交 owner 正确', () => {
  assert.equal(PRIVATE_DIRS.length, 64);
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
    assert.equal(privateDirViolation(owner, `${dir}index.js`), null, `${dir} owner 引用`);
    assert.equal(
      privateDirViolation('src/app.js', `${dir}index.js`)?.private,
      true,
      `${dir} 非 owner`,
    );
  }
  assert.equal(byDir.get('src/modules/versions/'), 'src/versions.js', '父条目覆盖 versions/core');
  assert.equal(byDir.get('src/modules/mcp/core/'), 'src/mcp.js', 'mcp core owner 保持根门面');
  for (const [dir] of [
    ...NEW_CORE_DIRS,
    ...Object.keys(TRANSFERRED_PRIVATE_DIRS).map((dir) => [dir]),
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, dir)), `${dir} 不存在`);
    assert.ok(listJsFiles(path.join(ROOT, dir)).length > 0, `${dir} 无文件`);
  }
  const dirs = PRIVATE_DIRS.map((item) => item.dir);
  assert.equal(new Set(dirs).size, dirs.length, 'PRIVATE_DIRS 重复条目');
});

test('AC-03/07：新 core 只被 owner 与目录内部引用；core 不反向 import 本域根门面', () => {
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
        const inside = file.startsWith(`${absDir}${path.sep}`);
        if (!inside) importers.add(from);
      }
    }
    assert.deepEqual([...importers].sort(), [owner], `${dir} importer`);
  }
  const reverse = [
    ['src/tvbox.js', 'src/modules/tvbox/core/'],
    ['src/book-source-checks.js', 'src/modules/book-source-checks/core/'],
    ['src/versions.js', 'src/modules/versions/core/'],
    ['src/mcp.js', 'src/modules/mcp/core/'],
    ['src/audit-detail.js', 'src/modules/audit-detail/core/'],
    ['src/subscription-checks.js', 'src/modules/subscription-checks/core/'],
    ['src/tvbox-checks.js', 'src/modules/tvbox-checks/core/'],
    ['src/tvbox-aggregates.js', 'src/modules/tvbox-aggregates/core/'],
  ];
  for (const [rootFacade, dir] of reverse) {
    for (const file of listJsFiles(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      for (const spec of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        assert.notEqual(resolveFrom(rel, spec), rootFacade, `${rel} 反向 import ${rootFacade}`);
      }
    }
  }
});

test('AC-03/07：既有私有目录只被对应桥接引用；桥接只做 import/re-export', () => {
  const sources = [...listJsFiles(path.join(ROOT, 'src')), path.join(ROOT, 'server.js')];
  for (const [dir, owner] of Object.entries(TRANSFERRED_PRIVATE_DIRS)) {
    const absDir = path.resolve(ROOT, dir);
    const importers = new Set();
    for (const file of sources) {
      const from = path.relative(ROOT, file).split(path.sep).join('/');
      for (const spec of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        if (!target.startsWith(absDir)) continue;
        const inside = file.startsWith(`${absDir}${path.sep}`);
        if (!inside) importers.add(from);
      }
    }
    assert.deepEqual([...importers].sort(), [owner], `${dir} importer`);
  }
  for (const rel of BRIDGE_FILES) {
    const source = read(rel);
    assert.ok(lineCount(source) <= 100, `${rel} 过长`);
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const node of ast.body) {
      assert.ok(
        ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type),
        `${rel} 含逻辑语句 ${node.type}`,
      );
      if (node.type === 'ExportNamedDeclaration') assert.ok(node.source, `${rel} 不得本地导出`);
    }
  }
});

test('AC-04：18 处 SQL 归属与归一化文本与 base 逐字一致；根门面与 aggregates 域 0 SQL', () => {
  const found = {};
  for (const rel of Object.keys(BASE_SQL_BY_FILE)) {
    found[rel] = extractSql(read(rel));
  }
  assert.deepEqual(found, BASE_SQL_BY_FILE, 'SQL 文本/顺序/归属');
  const total = Object.values(found).reduce((sum, list) => sum + list.length, 0);
  assert.equal(total, 18, 'SQL 总数');
  for (const rel of FACADE_FILES) {
    assert.doesNotMatch(read(rel), /\.prepare\(/, `${rel} 不得含 SQL`);
  }
  for (const file of listJsFiles(path.join(ROOT, 'src/modules/aggregates'))) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\.prepare\(/, `${file} aggregates 域 SQL`);
  }
});

test('AC-05：本批 8 个 core 目录（含迁入 index）函数 ≤60；新测试文件函数 ≤60', () => {
  const files = CORE_DIRS.flatMap((dir) => listJsFiles(path.join(ROOT, dir)));
  assert.ok(files.length >= 30, `core 目录文件数 ${files.length} 过少`);
  files.push(path.join(ROOT, 'test/root-facade-s6-6b-2.test.js'));
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const parsed = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
    assert.ok(parsed.ok, `${rel} 函数解析失败`);
    for (const fn of parsed.functions) {
      assert.ok(fn.length <= 60, `${rel}:${fn.startLine} ${fn.key} ${fn.length} > 60`);
    }
  }
});

test('AC-08：豁免清单为空、src 无 >800 行文件', () => {
  const size = JSON.parse(read('.quality/size-exempt.json'));
  assert.deepEqual(Object.keys(size.files || {}), [], 'size-exempt 必须 0 条');
  const layer = JSON.parse(read('.quality/layer-allowlist.json'));
  assert.deepEqual(layer.entries || [], [], 'layer-allowlist 必须 0 条');
  const tooLarge = listJsFiles(path.join(ROOT, 'src'))
    .map((file) => ({
      rel: path.relative(ROOT, file),
      lines: lineCount(fs.readFileSync(file, 'utf8')),
    }))
    .filter((item) => item.lines > 800);
  assert.deepEqual(tooLarge, [], 'src 下不得有 >800 行文件');
});
