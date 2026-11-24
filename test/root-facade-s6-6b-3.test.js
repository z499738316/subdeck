/**
 * S6-6b-3 根门面/归属静态断言（AC-01/02/03/04/05/07/08）。
 *
 * - 8 个根文件 ≤100 行且顶层语句仅 import / re-export / export const 字面量；
 * - 导出名称/typeof/arity/常量值与 base 1bef0c1 冻结表一致（140 项，逐根对账）；
 * - 14 处 .prepare SQL 归一化文本与 base 逐字一致，根门面与 p2cd 三域 0 SQL；
 * - family 三处 db.exec 事务与 holiday 多语句清缓存的文本/次数不变；
 * - PRIVATE_DIRS 69 条：5 个新目录 owner 根门面、7 个既有目录 owner 移交桥接；
 * - 新目录只被 owner 与目录内部引用；core 不反向 import 本域根门面；桥接仅转发；
 * - 本批新建/修改目录函数 ≤60；src/*.js 根文件数 30。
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
import {
  COMPOSITION_ROOTS,
  PRIVATE_DIRS,
  privateDirViolation,
} from '../scripts/lib/layer-check.js';
import { parseFunctions } from '../scripts/lib/function-size.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FACADE_FILES = [
  'src/family.js',
  'src/holiday-fetch.js',
  'src/app.js',
  'src/profile.js',
  'src/legado-rules.js',
  'src/legado.js',
  'src/mcp-upstream.js',
  'src/errors.js',
];

// base 1bef0c1 导出面冻结（名称 → 值 / 'fn:arity' / { arr } / { obj } / { json }）。
const BASE_EXPORTS = {
  family: {
    FAMILY_CHECK_ALL_COOLDOWN_MS: 60000,
    FAMILY_CHECK_CONCURRENCY: 5,
    FAMILY_CHECK_MAX_BYTES: 65536,
    FAMILY_CHECK_MAX_REDIRECTS: 3,
    FAMILY_CHECK_TIMEOUT_MS: 5000,
    FAMILY_GROUP_MAX: 40,
    FAMILY_HISTORY_DAYS: 30,
    FAMILY_HISTORY_LIMIT: 100,
    FAMILY_INTERVAL_DEFAULT: 300,
    FAMILY_INTERVAL_MAX: 3600,
    FAMILY_INTERVAL_MIN: 60,
    FAMILY_NAME_MAX: 60,
    FAMILY_STATUSES: { arr: ['online', 'auth', 'error', 'offline', 'unknown'] },
    FAMILY_STATUS_LABELS: {
      obj: { online: '在线', auth: '需登录', error: '异常', offline: '离线', unknown: '未检查' },
    },
    FAMILY_URL_MAX: 1000,
    STATUS_PAGE_DEFAULT_SLUG: 'status',
    checkAllFamilyServices: 'fn:0',
    checkFamilyService: 'fn:1',
    clearFamilyStatusPageToken: 'fn:0',
    createFamilyService: 'fn:1',
    deleteFamilyService: 'fn:1',
    familyMetadataHostname: 'fn:1',
    familyStatusPageData: 'fn:0',
    getFamilyService: 'fn:1',
    getFamilyServiceRow: 'fn:1',
    getFamilyServiceWithUrl: 'fn:1',
    getFamilyStatusPageConfig: 'fn:0',
    getFamilyStatusPageLink: 'fn:0',
    getPublicFamilyStatusPage: 'fn:2',
    isFamilyProbeEnabled: 'fn:0',
    listFamilyChecks: 'fn:1',
    listFamilyServices: 'fn:0',
    normalizeFamilyServiceInput: 'fn:1',
    probeFamilyUrl: 'fn:1',
    recordFamilyCheck: 'fn:2',
    renderFamilyStatusPageHtml: 'fn:0',
    resetFamilyCheckAllLimitForTest: 'fn:0',
    runDueFamilyChecks: 'fn:0',
    serializeFamilyService: 'fn:1',
    setFamilyProbeEnabled: 'fn:1',
    startFamilyChecks: 'fn:0',
    stopFamilyChecks: 'fn:0',
    updateFamilyService: 'fn:2',
    updateFamilyStatusPage: 'fn:0',
    validateFamilyStatusPageToken: 'fn:2',
  },
  'holiday-fetch': {
    HOLIDAY_BACKUP_HOST: 'timor.tech',
    HOLIDAY_BACKUP_SOURCE: 'timor',
    HOLIDAY_FETCH_TIMEOUT_MS: 10000,
    HOLIDAY_LAST_MANUAL_SETTING: 'ai_holiday_last_manual_refresh_at',
    HOLIDAY_MANUAL_COOLDOWN_MS: 60000,
    HOLIDAY_MAX_BYTES: 1048576,
    HOLIDAY_MAX_REDIRECTS: 3,
    HOLIDAY_PRIMARY_HOSTS: { arr: ['cdn.jsdelivr.net', 'raw.githubusercontent.com'] },
    HOLIDAY_PRIMARY_SOURCE: 'holiday-cn',
    HOLIDAY_REFRESH_HOURS_DEFAULT: 24,
    HOLIDAY_REFRESH_HOURS_MAX: 168,
    HOLIDAY_REFRESH_HOURS_MIN: 6,
    HOLIDAY_REFRESH_HOURS_SETTING: 'ai_holiday_refresh_hours',
    HOLIDAY_REFRESH_TOTAL_MS: 30000,
    HOLIDAY_REMOTE_ENABLED_SETTING: 'ai_holiday_remote_enabled',
    HOLIDAY_RETRY_MS: 3600000,
    HOLIDAY_UA: 'Sub-Deck-HolidayFetcher/1.0',
    HOLIDAY_WINDOW_AFTER: 2,
    HOLIDAY_WINDOW_BEFORE: 1,
    __holidayFetchTest: {
      obj: {
        parseDateText: 'fn:1',
        validateFetchedDocument: 'fn:3',
        sourceUrls: 'fn:2',
        autoRefreshTick: 'fn:0',
        resetState: 'fn:0',
      },
    },
    clearHolidayRemoteCache: 'fn:0',
    getHolidayCacheVersion: 'fn:0',
    holidayWindowYears: 'fn:0',
    listHolidayFetchStates: 'fn:0',
    readHolidayCacheSnapshot: 'fn:0',
    readHolidayRemoteConfig: 'fn:0',
    refreshHolidayCalendar: 'fn:0',
    refreshHolidayWindow: 'fn:0',
    saveHolidayRemoteConfig: 'fn:0',
    startHolidayRefreshScheduler: 'fn:0',
    stopHolidayRefreshScheduler: 'fn:0',
  },
  app: {
    createApp: 'fn:0',
    createLogErrorAdapter: 'fn:0',
  },
  profile: {
    PROFILE_BUILTIN_POLICIES: { arr: ['DIRECT', 'REJECT'] },
    PROFILE_DEFAULT_FINAL: 'PROXY',
    PROFILE_DEFAULT_TEST_URL: 'https://www.gstatic.com/generate_204',
    PROFILE_GROUP_TYPES: { arr: ['select', 'url-test', 'fallback', 'load-balance'] },
    PROFILE_KIND: 'profile',
    PROFILE_LIMITS: { obj: { subscriptions: 20, rules: 50, groups: 20, membersPerGroup: 50 } },
    PROFILE_SETTINGS: {
      obj: {
        'mixed-port': { json: '{"type":"port","default":7890}' },
        'allow-lan': { json: '{"type":"bool","default":false}' },
        mode: { json: '{"type":"enum","values":["rule","global","direct"],"default":"rule"}' },
        'log-level': {
          json: '{"type":"enum","values":["silent","error","warning","info","debug"],"default":"info"}',
        },
        ipv6: { json: '{"type":"bool","default":false}' },
        'unified-delay': { json: '{"type":"bool","default":true}' },
        'tcp-concurrent': { json: '{"type":"bool","default":true}' },
      },
    },
    buildProfileContent: 'fn:1',
    createDefaultProfileConfig: 'fn:0',
    defaultProfileGroups: 'fn:0',
    defaultProfileSettings: 'fn:0',
    ensureProfileSubscriptionLink: 'fn:1',
    ensureProfileSubscriptionLinks: 'fn:1',
    normalizeProfileConfig: 'fn:0',
    profileVersionHash: 'fn:1',
    profileVersionText: 'fn:1',
    renderProfileContent: 'fn:2',
    summarizeProfileVersion: 'fn:2',
  },
  'legado-rules': {
    LEGADO_RULE_CONTENT_TYPE: 'application/json; charset=utf-8',
    LEGADO_RULE_FALLBACK_ID_BASE: 9000000000000,
    LEGADO_RULE_MAX: 5000,
    LEGADO_RULE_TYPES: { arr: ['replace', 'toc'] },
    LEGADO_RULE_TYPE_REPLACE: 'replace',
    LEGADO_RULE_TYPE_TOC: 'toc',
    RULE_TYPES: { arr: ['proxy', 'replace', 'toc'] },
    RULE_TYPE_PROXY: 'proxy',
    ensureUniqueRuleIds: 'fn:1',
    isLegadoRuleType: 'fn:1',
    legadoRuleKey: 'fn:2',
    legadoRuleLabel: 'fn:1',
    mergeLegadoRules: 'fn:2',
    normalizeRuleType: 'fn:1',
    parseLegadoRuleDocument: 'fn:2',
    stringifyLegadoRules: 'fn:1',
  },
  legado: {
    LEGADO_BOOK_SOURCE_CONTENT_TYPE: 'application/json; charset=utf-8',
    LEGADO_BOOK_SOURCE_KIND: 'legado_book_source',
    LEGADO_BOOK_SOURCE_MAX: 5000,
    mergeBookSources: 'fn:1',
    parseBookSourceDocument: 'fn:1',
    stringifyBookSources: 'fn:1',
  },
  'mcp-upstream': {
    MCP_CALL_TIMEOUT_DEFAULT_MS: 60000,
    MCP_CALL_TIMEOUT_MAX_MS: 300000,
    MCP_INIT_TIMEOUT_MS: 10000,
    MCP_REDIRECT_LIMIT: 3,
    MCP_SSE_ENDPOINT_WAIT_MS: 3000,
    MCP_SSE_MAX_RECONNECTS: 2,
    MCP_SSE_RECONNECT_BACKOFF_MS: 100,
    MCP_STDIO_MAX_CONCURRENCY: 8,
    MCP_STDIO_MAX_RESTARTS: 3,
    MCP_STDIO_OUTPUT_LIMIT: 1048576,
    MCP_STDIO_RESTART_COOLDOWN_MS: 30000,
    MCP_UPSTREAM_BODY_LIMIT: 4194304,
    MCP_UPSTREAM_MAX_TOOLS: 1000,
    MCP_UPSTREAM_SSE_EVENT_LIMIT: 1048576,
    SseSession: 'fn:3',
    UpstreamError: 'fn:2',
    callUpstreamTool: 'fn:3',
    checkUpstream: 'fn:1',
    fetchUpstreamTools: 'fn:1',
    normalizeUpstreamTools: 'fn:1',
    toUpstreamError: 'fn:1',
  },
  errors: {
    HttpError: 'fn:2',
  },
};
const BASE_EXPORT_TOTAL = 140;

// PRIVATE_DIRS 目标（64→69）。
const NEW_PRIVATE_DIRS = {
  'src/modules/family/core/': 'src/family.js',
  'src/modules/holidays/core/': 'src/holiday-fetch.js',
  'src/modules/profile/core/': 'src/profile.js',
  'src/modules/legado/core/': 'src/legado.js',
  'src/composition/': 'src/app.js',
};

// 7 条 owner 移交：既有私有目录 → 本域桥接。
const TRANSFERRED_PRIVATE_DIRS = {
  'src/modules/family/normalize/': 'src/modules/family/core/shared-deps.js',
  'src/modules/family/probe/': 'src/modules/family/core/shared-deps.js',
  'src/modules/family/render/': 'src/modules/family/core/shared-deps.js',
  'src/modules/holidays/parse/': 'src/modules/holidays/core/shared-deps.js',
  'src/modules/holidays/fetch/': 'src/modules/holidays/core/shared-deps.js',
  'src/modules/holidays/window/': 'src/modules/holidays/core/shared-deps.js',
  'src/modules/legado/parse/': 'src/modules/legado/core/shared-deps.js',
};

const BRIDGE_FILES = [
  'src/modules/family/core/shared-deps.js',
  'src/modules/holidays/core/shared-deps.js',
  'src/modules/legado/core/shared-deps.js',
];

const BATCH_DIRS = [
  'src/modules/family/core/',
  'src/modules/holidays/core/',
  'src/modules/profile/core/',
  'src/modules/legado/core/',
  'src/composition/',
];

const BATCH_FILES = [
  'src/modules/legado/rules/merge.js',
  'src/modules/mcp/upstream/constants.js',
  'src/modules/mcp/upstream/bind.js',
  'src/infra/errors.js',
  'test/root-facade-s6-6b-3.test.js',
];

const FACADE_FOR_DIR = [
  ['src/family.js', 'src/modules/family/core/'],
  ['src/holiday-fetch.js', 'src/modules/holidays/core/'],
  ['src/profile.js', 'src/modules/profile/core/'],
  ['src/legado.js', 'src/modules/legado/core/'],
  ['src/app.js', 'src/composition/'],
  ['src/legado-rules.js', 'src/modules/legado/rules/'],
  ['src/mcp-upstream.js', 'src/modules/mcp/upstream/'],
];

const P2CD_DIRS = ['src/modules/resources', 'src/modules/aggregates', 'src/modules/subscriptions'];

const BASE_SQL_BY_FILE = {
  'src/modules/family/core/crud.js': [
    'SELECT family_services.*, c.status AS last_status, c.elapsed_ms AS last_elapsed_ms, c.error_code AS last_error_code, c.checked_at AS last_checked_at FROM family_services LEFT JOIN family_service_checks c ON c.id = ${latestCheckSubquery()} ORDER BY family_services.group_name COLLATE NOCASE, family_services.name COLLATE NOCASE, family_services.id ASC',
    'SELECT * FROM family_services WHERE id = ?',
    'INSERT INTO family_services (name, group_name, url_cipher, url_host, allow_private, enabled, interval_seconds, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    'UPDATE family_services SET name = ?, group_name = ?, url_cipher = ?, url_host = ?, allow_private = ?, enabled = ?, interval_seconds = ?, updated_at = ? WHERE id = ?',
    'DELETE FROM family_services WHERE id = ?',
    'DELETE FROM family_service_checks WHERE service_id = ? AND id NOT IN ( SELECT id FROM family_service_checks WHERE service_id = ? ORDER BY checked_at DESC, id DESC LIMIT ${FAMILY_HISTORY_LIMIT} )',
    'DELETE FROM family_service_checks WHERE service_id = ? AND checked_at < ?',
    'INSERT INTO family_service_checks (service_id, status, http_status, elapsed_ms, error_code, checked_at) VALUES (?, ?, ?, ?, ?, ?)',
    'SELECT status, http_status, elapsed_ms, error_code, checked_at FROM family_service_checks WHERE service_id = ? AND checked_at >= ? ORDER BY checked_at DESC, id DESC LIMIT ?',
  ],
  'src/modules/family/core/checks.js': [
    'SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC',
    'SELECT * FROM family_services WHERE enabled = 1 ORDER BY id ASC',
    'SELECT checked_at FROM family_service_checks WHERE service_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1',
  ],
  'src/modules/family/core/status-page.js': ['SELECT 1 AS present FROM settings WHERE key = ?'],
  'src/modules/holidays/core/index.js': ['SELECT COUNT(*) AS count FROM holiday_cache'],
};

function lineCount(source) {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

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

function extractSql(source) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module', range: true });
  const prepare = [];
  const exec = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression') {
      const name = node.callee.property?.name;
      const arg = node.arguments[0];
      let text = null;
      if (arg?.type === 'TemplateLiteral') text = source.slice(arg.range[0] + 1, arg.range[1] - 1);
      else if (arg?.type === 'Literal' && typeof arg.value === 'string') text = arg.value;
      if (text !== null && name === 'prepare') prepare.push(text.replace(/\s+/g, ' ').trim());
      if (text !== null && name === 'exec') exec.push(text.replace(/\s+/g, ' ').trim());
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object' && value.type) visit(value);
    }
  };
  visit(ast);
  return { prepare, exec };
}

function assertShape(actual, expected, label) {
  if (typeof expected === 'string' && expected.startsWith('fn:')) {
    assert.equal(typeof actual, 'function', label + ' typeof');
    assert.equal(actual.length, Number(expected.slice(3)), label + ' arity');
    return;
  }
  if (expected && typeof expected === 'object' && 'arr' in expected) {
    assert.ok(Array.isArray(actual), label + ' array');
    assert.deepEqual(actual, expected.arr, label + ' 元素');
    return;
  }
  if (expected && typeof expected === 'object' && 'json' in expected) {
    assert.equal(typeof actual, 'object', label + ' object');
    assert.equal(JSON.stringify(actual), expected.json, label + ' JSON/键序');
    return;
  }
  if (expected && typeof expected === 'object' && 'obj' in expected) {
    assert.equal(typeof actual, 'object', label + ' object');
    assert.deepEqual(Object.keys(actual), Object.keys(expected.obj), label + ' 键序');
    for (const [key, shape] of Object.entries(expected.obj)) {
      assertShape(actual[key], shape, label + '.' + key);
    }
    return;
  }
  assert.deepEqual(actual, expected, label + ' 值');
}

function compareExports(mod, expected, name) {
  const names = Object.keys(mod).sort();
  assert.deepEqual(names, Object.keys(expected).sort(), name + ' 导出名称集合');
  for (const key of names) {
    assertShape(mod[key], expected[key], name + '.' + key);
    if (typeof mod[key] === 'function')
      assert.equal(mod[key].name, key, name + '.' + key + ' name');
  }
}

function externalImporters(dir) {
  const absDir = path.resolve(ROOT, dir);
  const importers = new Set();
  const sources = [...listJsFiles(path.join(ROOT, 'src')), path.join(ROOT, 'server.js')];
  for (const file of sources) {
    const from = path.relative(ROOT, file).split(path.sep).join('/');
    if (file.startsWith(absDir + path.sep)) continue;
    for (const spec of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      if (path.resolve(path.dirname(file), spec).startsWith(absDir)) importers.add(from);
    }
  }
  return [...importers].sort();
}

test('AC-01：8 根 ≤100 行，顶层语句仅 import / re-export / export const 字面量', () => {
  for (const rel of FACADE_FILES) {
    const source = read(rel);
    assert.ok(lineCount(source) <= 100, rel + ' ' + lineCount(source) + ' 行 > 100');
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
    assert.deepEqual(offenders, [], rel + ' 非白名单语句');
    assert.doesNotMatch(source, /\bexport\s+\*/, rel + ' 不得 export *');
    assert.doesNotMatch(
      source,
      /\b(function|class)\s|=>|\bif\s*\(|\bfor\s*\(|\bwhile\s*\(|\btry\s*\{|\bnew\s+/,
      rel + ' 含实现语句',
    );
  }
  const rootFiles = fs.readdirSync(path.join(ROOT, 'src')).filter((name) => name.endsWith('.js'));
  assert.equal(rootFiles.length, 30, 'src/*.js 根文件数');
});

test('AC-02：8 根导出面与 base 1bef0c1 完全一致（140 项，含 __holidayFetchTest）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s66b3-facade-'));
  const previousDataDir = process.env.DATA_DIR;
  const previousScheduler = process.env.SUB_DECK_HOLIDAY_SCHEDULER;
  process.env.DATA_DIR = dataDir;
  process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
  try {
    let total = 0;
    for (const rel of FACADE_FILES) {
      const name = rel.slice('src/'.length, -'.js'.length);
      const expected = BASE_EXPORTS[name];
      assert.ok(expected, name + ' 缺少冻结表');
      const mod = await import(path.join(ROOT, rel));
      compareExports(mod, expected, name);
      total += Object.keys(mod).length;
    }
    assert.equal(total, BASE_EXPORT_TOTAL, '导出总数');
  } finally {
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    if (previousScheduler === undefined) delete process.env.SUB_DECK_HOLIDAY_SCHEDULER;
    else process.env.SUB_DECK_HOLIDAY_SCHEDULER = previousScheduler;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('AC-04：14 处 SQL 归属与归一化文本与 base 逐字一致；根门面与 p2cd 三域 0 SQL', () => {
  const found = {};
  for (const rel of Object.keys(BASE_SQL_BY_FILE)) found[rel] = extractSql(read(rel)).prepare;
  assert.deepEqual(found, BASE_SQL_BY_FILE, 'SQL 文本/顺序/归属');
  const total = Object.values(found).reduce((sum, list) => sum + list.length, 0);
  assert.equal(total, 14, 'SQL 总数');
  for (const rel of FACADE_FILES) {
    assert.doesNotMatch(read(rel), /\.prepare\(/, rel + ' 不得含 SQL');
  }
  for (const dir of P2CD_DIRS) {
    for (const file of listJsFiles(path.join(ROOT, dir))) {
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\.prepare\(/, file + ' 含 SQL');
    }
  }
});

test('AC-04：family 事务与 holiday 多语句 db.exec 文本/次数不变', () => {
  const family = extractSql(read('src/modules/family/core/status-page.js')).exec;
  assert.deepEqual(family, ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'], 'family 事务边界');
  const holiday = extractSql(read('src/modules/holidays/core/index.js')).exec;
  assert.deepEqual(
    holiday,
    ['DELETE FROM holiday_cache; DELETE FROM holiday_fetch_state;'],
    'holiday 清缓存多语句',
  );
  for (const rel of FACADE_FILES) assert.doesNotMatch(read(rel), /db\.exec\(/, rel);
});

test('AC-07：PRIVATE_DIRS 69 条，5 个新目录与 7 个移交 owner 正确', () => {
  assert.equal(PRIVATE_DIRS.length, 69);
  const byDir = new Map(PRIVATE_DIRS.map((item) => [item.dir, item.owner]));
  for (const [dir, owner] of [
    ...Object.entries(NEW_PRIVATE_DIRS),
    ...Object.entries(TRANSFERRED_PRIVATE_DIRS),
  ]) {
    assert.equal(byDir.get(dir), owner, dir + ' owner');
    assert.equal(privateDirViolation(owner, dir + 'index.js'), null, dir + ' owner 引用');
  }
  for (const dir of Object.keys(NEW_PRIVATE_DIRS)) {
    // composition 的 owner 就是 src/app.js，非 owner 反例必须换 server.js（prep §0.3-6）。
    const outsider = dir === 'src/composition/' ? 'server.js' : 'src/app.js';
    assert.equal(privateDirViolation(outsider, dir + 'index.js')?.private, true, dir + ' 非 owner');
  }
  for (const dir of Object.keys(TRANSFERRED_PRIVATE_DIRS)) {
    assert.equal(
      privateDirViolation('src/app.js', dir + 'index.js')?.private,
      true,
      dir + ' 非 owner',
    );
  }
  assert.equal(byDir.get('src/modules/legado/rules/'), 'src/legado-rules.js', 'rules owner 不变');
  assert.equal(
    byDir.get('src/modules/mcp/upstream/'),
    'src/mcp-upstream.js',
    'upstream owner 不变',
  );
  const dirs = PRIVATE_DIRS.map((item) => item.dir);
  assert.equal(new Set(dirs).size, dirs.length, 'PRIVATE_DIRS 重复条目');
  assert.equal(COMPOSITION_ROOTS.has('src/composition/app.js'), true, '装配根登记');
});

test('AC-03/07：新目录只被 owner 与目录内部引用；core 不反向 import 本域根门面', () => {
  for (const [owner, dir] of [
    ['src/family.js', 'src/modules/family/core/'],
    ['src/holiday-fetch.js', 'src/modules/holidays/core/'],
    ['src/profile.js', 'src/modules/profile/core/'],
    ['src/legado.js', 'src/modules/legado/core/'],
    ['src/app.js', 'src/composition/'],
  ]) {
    assert.deepEqual(externalImporters(dir), [owner], dir + ' importer');
  }
  for (const [facade, dir] of FACADE_FOR_DIR) {
    for (const file of listJsFiles(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      for (const spec of importSpecifiers(fs.readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        assert.notEqual(resolveFrom(rel, spec), facade, rel + ' 反向 import ' + facade);
      }
    }
  }
});

test('AC-03/07：既有私有目录只被对应桥接引用；桥接只做 import/re-export', () => {
  for (const [dir, owner] of Object.entries(TRANSFERRED_PRIVATE_DIRS)) {
    assert.deepEqual(externalImporters(dir), [owner], dir + ' importer');
  }
  const nodesByFile = new Map();
  for (const rel of [...BRIDGE_FILES, 'src/modules/legado/core/index.js']) {
    const source = read(rel);
    assert.ok(lineCount(source) <= 100, rel + ' 过长');
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const node of ast.body) {
      assert.ok(
        ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type),
        rel + ' 含逻辑语句 ' + node.type,
      );
      if (node.type === 'ExportNamedDeclaration') assert.ok(node.source, rel + ' 不得本地导出');
    }
    nodesByFile.set(rel, ast.body.length);
  }
  assert.equal(nodesByFile.size, 4);
});

test('AC-05：本批新建/修改目录函数 ≤60；新测试文件函数 ≤60', () => {
  const files = [
    ...BATCH_DIRS.flatMap((dir) => listJsFiles(path.join(ROOT, dir))),
    ...BATCH_FILES.map((rel) => path.join(ROOT, rel)),
  ];
  assert.ok(files.length >= 12, '本批文件数 ' + files.length + ' 过少');
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const parsed = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
    assert.ok(parsed.ok, rel + ' 函数解析失败');
    for (const fn of parsed.functions) {
      assert.ok(
        fn.length <= 60,
        rel + ':' + fn.startLine + ' ' + fn.key + ' ' + fn.length + ' > 60',
      );
    }
  }
});

test('AC-08：根目录无 >800 行文件，size/layer 豁免为 0', () => {
  const tooLarge = listJsFiles(path.join(ROOT, 'src'))
    .map((file) => ({
      rel: path.relative(ROOT, file),
      lines: lineCount(fs.readFileSync(file, 'utf8')),
    }))
    .filter((item) => item.lines > 800);
  assert.deepEqual(tooLarge, [], 'src 下不得有 >800 行文件');
  const size = JSON.parse(read('.quality/size-exempt.json'));
  assert.deepEqual(Object.keys(size.files || {}), [], 'size-exempt 必须 0 条');
  const layer = JSON.parse(read('.quality/layer-allowlist.json'));
  assert.deepEqual(layer.entries || [], [], 'layer-allowlist 必须 0 条');
});
