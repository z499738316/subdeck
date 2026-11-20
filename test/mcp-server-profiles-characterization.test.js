/*
 * 内置 MCP profile/偏好域特征测试（S4-12）：拆分前锁定 profile 定义与开关矩阵、
 * getEffectiveTools / builtinToolDisabledReason / builtinToolStats 的输出、
 * toolDependencyStatus 判定与 mcp-server 导出面。
 *
 * - 只 import base（95c16a8）上已有的 src/mcp-server.js、src/db.js 与 Node 内置
 *   模块，保证同一文件能在拆分前后（含 git archive 裸树，无 node_modules）跑通；
 *   不 import src/modules/mcp-server/**。
 * - isToolEnabled / categoryEnabled / getCategoryPrefs / toolDefaultEnabled /
 *   profileToolNames / toolPermission / TOOL_RISK_* / lastToolUseMap 是私有函数，
 *   经 getEffectiveTools 行集、getMcpToolConfigForClient 字段（permission/risk/
 *   riskNotes/lastUsedAt）间接锁定；SQL 与文案不变由字面量多重集比对
 *   （prep/s412-parity.mjs）另行保证。
 * - 工具对象含函数（label/describe/summarize），一律映射 name 或挑选序列化
 *   字段，不整对象快照；getBuiltinToolState 同理映射 { name, reason }。
 * - 期望值 test/fixtures/mcp-server-profiles-characterization.json 由 base 实现
 *   生成（每个用例一行编码字符串，undefined 用 {"$undef":true} 占位，锁 key
 *   顺序）；本文件不提供重新生成开关，快照缺失时只把草稿写到系统临时目录并
 *   让测试失败。
 * - 合成数据带 s412- 前缀（audit target_name/username），URL 用 *.example.test；
 *   临时 DATA_DIR 用后清理，不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s412mp-'));
process.env.DATA_DIR = dataDir;

const { db, deleteSetting, setSetting } = await import('../src/db.js');
const mcpServer = await import('../src/mcp-server.js');

const {
  MCP_PROFILE_DEFS,
  PROFILE_KEYS,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getBuiltinToolRecord,
  getBuiltinToolState,
  getEffectiveTools,
  getMcpToolConfigForClient,
  getToolPrefs,
  listMcpProfiles,
  profileAllows,
  profileExists,
  resetMcpToolPrefs,
  toolDependencyAvailable,
  toolDependencyStatus,
  updateMcpToolPrefs,
} = mcpServer;

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'mcp-server-profiles-characterization.json',
);
const EXPECTED = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const DRAFT = {};
const USED = new Set();

test.after(() => {
  if (!EXPECTED) {
    const draft = path.join(os.tmpdir(), 'mcp-server-profiles-characterization.draft.json');
    fs.writeFileSync(draft, `${JSON.stringify(DRAFT, null, 2)}\n`);
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function encode(value) {
  return JSON.stringify(value, (_key, item) => (item === undefined ? { $undef: true } : item));
}

function expectSnapshot(id, value) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  const text = encode(value);
  if (!EXPECTED) {
    DRAFT[id] = text;
    return;
  }
  assert.equal(text, EXPECTED[id], `${id} 与 base 快照不一致`);
}

const names = (tools) => tools.map((tool) => tool.name);
const PROFILES = ['readonly', 'builder', 'full', 'admin'];

/** 快照含 toolsVersion/version 字段前钉住读数（updateMcpToolPrefs 会自增）。 */
function pinToolsVersion() {
  setSetting('mcp_tools_version', '7');
}

function clearProvider() {
  deleteSetting('web_search_provider');
  deleteSetting('web_search_endpoint');
}

function applyProvider(provider, endpoint) {
  setSetting('web_search_provider', provider);
  if (endpoint === undefined) deleteSetting('web_search_endpoint');
  else setSetting('web_search_endpoint', endpoint);
}

/* ------------------------------------------------------------------ */
/* M1 profile 域直接矩阵                                               */
/* ------------------------------------------------------------------ */

test('M1 profile 定义与键集合全量快照', () => {
  expectSnapshot('m1/profile-defs', MCP_PROFILE_DEFS);
  expectSnapshot('m1/profile-keys', [...PROFILE_KEYS].sort());
});

test('M1 profileExists：4 合法键 true，未知/空/null/undefined false', () => {
  expectSnapshot('m1/profile-exists', {
    readonly: profileExists('readonly'),
    builder: profileExists('builder'),
    full: profileExists('full'),
    admin: profileExists('admin'),
    unknown: profileExists('unknown'),
    empty: profileExists(''),
    null: profileExists(null),
    undefined: profileExists(undefined),
  });
});

test('M1 profileAllows 合成工具矩阵（唯一可注入分支）', () => {
  const probes = {
    readExposed: { name: 's412_probe_read', risk: 'read', mcpExposed: true },
    networkExposed: { name: 's412_probe_net', risk: 'network', mcpExposed: true },
    writeExposed: { name: 's412_probe_write', risk: 'write', mcpExposed: true },
    readHidden: { name: 's412_probe_hidden', risk: 'read', mcpExposed: false },
  };
  const matrix = {};
  for (const profile of [...PROFILES, 'unknown', '']) {
    matrix[profile || 'empty'] = {};
    for (const [id, tool] of Object.entries(probes)) {
      matrix[profile || 'empty'][id] = profileAllows(profile, tool);
    }
  }
  expectSnapshot('m1/profile-allows', matrix);
});

test('M1 ensureMcpProfiles 幂等：import 副作用播种后再调用不增行', () => {
  const count = (table) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  const before = { profiles: count('mcp_profiles'), profileTools: count('mcp_profile_tools') };
  ensureMcpProfiles();
  const after = { profiles: count('mcp_profiles'), profileTools: count('mcp_profile_tools') };
  expectSnapshot('m1/ensure-idempotent', { before, after });
});

test('M1 listMcpProfiles 全量行快照（含 toolCount）', () => {
  expectSnapshot('m1/list-profiles', listMcpProfiles());
});

/* ------------------------------------------------------------------ */
/* M2 工具开关矩阵（经公共 API 驱动私有开关链）                        */
/* ------------------------------------------------------------------ */

test('M2 基线有效集：无 prefs、无 Provider 时 4 profile 的有效工具名', () => {
  resetMcpToolPrefs();
  clearProvider();
  const result = {};
  for (const profile of PROFILES) result[profile] = names(getEffectiveTools({ profile }));
  expectSnapshot('m2/baseline-effective', result);
});

test('M2 7 分类 × on/off 全格：非 admin 回默认，admin 显式 true 仍无管理工具', () => {
  const categories = ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin'];
  const matrix = {};
  for (const category of categories) {
    for (const enabled of [false, true]) {
      resetMcpToolPrefs();
      clearProvider();
      updateMcpToolPrefs({ categories: { [category]: enabled } });
      const config = getMcpToolConfigForClient();
      matrix[`${category}:${enabled ? 'on' : 'off'}`] = {
        effective: names(getEffectiveTools({ profile: 'full' })),
        triState: config.categories.find((row) => row.id === category).triState,
        adminEnabled: config.tools
          .filter((row) => row.category === 'admin' && row.enabled)
          .map((row) => row.name),
      };
    }
  }
  resetMcpToolPrefs();
  expectSnapshot('m2/category-matrix', matrix);
});

test('M2 工具级 prefs：显式关剔除、默认 on 工具显式开 no-op、分类关覆盖工具开', () => {
  resetMcpToolPrefs();
  clearProvider();
  updateMcpToolPrefs({ tools: { list_resources: false } });
  const off = names(getEffectiveTools({ profile: 'full' }));

  resetMcpToolPrefs();
  updateMcpToolPrefs({ tools: { list_resources: true } });
  const onDefaultOn = names(getEffectiveTools({ profile: 'full' }));

  resetMcpToolPrefs();
  updateMcpToolPrefs({ categories: { resource: false }, tools: { list_resources: true } });
  const categoryOffToolOn = names(getEffectiveTools({ profile: 'full' }));

  resetMcpToolPrefs();
  expectSnapshot('m2/tool-level-prefs', { off, onDefaultOn, categoryOffToolOn });
});

test('M2 getToolPrefs serverId 参数化；非暴露工具键不影响有效集（早退）', () => {
  resetMcpToolPrefs();
  db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES
       (5, 's412-ext-tool', 1, '2026-11-20T00:00:00.000Z'),
       (0, 'propose_create_resource', 1, '2026-11-20T00:00:00.000Z')`,
  ).run();
  const serverFive = [...getToolPrefs(5).entries()];
  const builtin = [...getToolPrefs().entries()];
  const effective = names(getEffectiveTools({ profile: 'full' }));
  resetMcpToolPrefs();
  expectSnapshot('m2/tool-prefs-server-id', { serverFive, builtin, effective });
});

test('M2 未知 profile 的有效集为空', () => {
  expectSnapshot('m2/unknown-profile', names(getEffectiveTools({ profile: 'nope' })));
});

/* ------------------------------------------------------------------ */
/* M3 有效工具 / 禁用原因 / 统计快照                                   */
/* ------------------------------------------------------------------ */

test('M3 builtinToolDisabledReason：五类 reason 与优先级链', () => {
  resetMcpToolPrefs();
  clearProvider();
  const listResources = getBuiltinToolRecord('list_resources');
  const fetchUrl = getBuiltinToolRecord('fetch_url');
  const webSearch = getBuiltinToolRecord('web_search');
  const prefs = new Map();
  const categories = new Map();
  expectSnapshot('m3/disabled-reason-matrix', {
    empty: builtinToolDisabledReason(listResources, prefs, categories, 'full', undefined),
    profile: builtinToolDisabledReason(fetchUrl, prefs, categories, 'readonly', undefined),
    profileOverDependency: builtinToolDisabledReason(
      webSearch,
      prefs,
      categories,
      'readonly',
      undefined,
    ),
    profileOverScope: builtinToolDisabledReason(fetchUrl, prefs, categories, 'readonly', [
      'list_resources',
    ]),
    tokenScope: builtinToolDisabledReason(listResources, prefs, categories, 'full', [
      'get_resource',
    ]),
    tokenScopeEmptyArray: builtinToolDisabledReason(listResources, prefs, categories, 'full', []),
    endpointSwitchTool: builtinToolDisabledReason(
      listResources,
      new Map([['list_resources', false]]),
      categories,
      'full',
      undefined,
    ),
    endpointSwitchCategory: builtinToolDisabledReason(
      listResources,
      prefs,
      new Map([['resource', false]]),
      'full',
      undefined,
    ),
    dependency: builtinToolDisabledReason(webSearch, prefs, categories, 'full', undefined),
  });
});

test('M3 依赖级联：Provider 四态 × profile 有效集、统计与配置行联动', () => {
  const states = [
    ['unset', () => clearProvider()],
    ['searxng-no-endpoint', () => applyProvider('searxng')],
    ['searxng-endpoint', () => applyProvider('searxng', 'https://searxng.example.test/search')],
    ['unknown-provider', () => applyProvider('brave')],
  ];
  const result = {};
  for (const [id, apply] of states) {
    resetMcpToolPrefs();
    apply();
    const config = getMcpToolConfigForClient();
    const webSearchRow = config.tools.find((row) => row.name === 'web_search');
    const contentRow = config.categories.find((row) => row.id === 'content');
    result[id] = {
      effective: {
        builder: names(getEffectiveTools({ profile: 'builder' })),
        full: names(getEffectiveTools({ profile: 'full' })),
      },
      stats: builtinToolStats(),
      webSearch: {
        available: webSearchRow.available,
        dependencyAvailable: webSearchRow.dependencyAvailable,
        unavailableReason: webSearchRow.unavailableReason,
        enabled: webSearchRow.enabled,
      },
      contentCategory: { availableCount: contentRow.availableCount, triState: contentRow.triState },
      counts: {
        effectiveCount: config.effectiveCount,
        availableToolCount: config.availableToolCount,
      },
    };
  }
  clearProvider();
  resetMcpToolPrefs();
  expectSnapshot('m3/dependency-cascade', result);
});

test('M3 toolScope 语义：undefined / 空数组不限制 / 单工具 / web_search × Provider', () => {
  const result = {};
  for (const [id, toolScope] of [
    ['undefined', undefined],
    ['empty', []],
    ['list-only', ['list_resources']],
  ]) {
    resetMcpToolPrefs();
    clearProvider();
    result[id] = names(getEffectiveTools({ profile: 'full', toolScope }));
  }
  for (const [id, apply] of [
    ['web-search/no-provider', () => clearProvider()],
    ['web-search/searxng', () => applyProvider('searxng', 'https://searxng.example.test/search')],
  ]) {
    resetMcpToolPrefs();
    apply();
    result[id] = names(getEffectiveTools({ profile: 'full', toolScope: ['web_search'] }));
  }
  clearProvider();
  resetMcpToolPrefs();
  expectSnapshot('m3/tool-scope', result);
});

test('M3 getMcpToolConfigForClient 全量快照（含 permission/risk/lastUsedAt）', () => {
  resetMcpToolPrefs();
  clearProvider();
  db.exec('DELETE FROM audit_logs');
  const insert = db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_name, detail, username)
     VALUES (?, 'mcp.call', 's412-target', ?, 's412-user')`,
  );
  insert.run('2026-11-20T08:00:00.000Z', '{"tool":"list_resources"}');
  insert.run('2026-11-20T09:30:00.000Z', '{"tool":"list_resources"}');
  pinToolsVersion();
  expectSnapshot('m3/config-full', getMcpToolConfigForClient());
});

test('M3 getBuiltinToolState 映射快照（tool 含函数，只取 name/reason）', () => {
  resetMcpToolPrefs();
  clearProvider();
  const result = {};
  for (const [id, name, options] of [
    ['missing', 'not_exists', {}],
    ['list-full', 'list_resources', {}],
    ['fetch-readonly', 'fetch_url', { profile: 'readonly' }],
    ['scope', 'list_resources', { profile: 'full', toolScope: ['get_resource'] }],
  ]) {
    const state = getBuiltinToolState(name, options);
    result[id] = state ? { name: state.tool.name, reason: state.reason } : null;
  }
  updateMcpToolPrefs({ tools: { list_resources: false } });
  const state = getBuiltinToolState('list_resources', { profile: 'full' });
  result.prefsOff = state ? { name: state.tool.name, reason: state.reason } : null;
  resetMcpToolPrefs();
  expectSnapshot('m3/builtin-tool-state', result);
});

/* ------------------------------------------------------------------ */
/* M4 toolDependencyStatus 判定                                        */
/* ------------------------------------------------------------------ */

test('M4 非 web_search 工具恒可用（与 Provider 配置无关）', () => {
  clearProvider();
  const result = {};
  for (const name of ['list_resources', 'fetch_url']) {
    result[name] = {
      status: toolDependencyStatus({ name }),
      available: toolDependencyAvailable({ name }),
    };
  }
  applyProvider('searxng', 'https://searxng.example.test/search');
  result.afterProvider = toolDependencyStatus({ name: 'list_resources' });
  clearProvider();
  expectSnapshot('m4/non-web-search', result);
});

test('M4 web_search × Provider 状态全量快照（文案逐字）', () => {
  const cases = [
    ['unset', null, null],
    ['blank', '   ', null],
    ['searxng-no-endpoint', 'searxng', null],
    ['searxng-blank-endpoint', 'searxng', '  '],
    ['searxng-endpoint', 'searxng', 'https://searxng.example.test/search'],
    ['searxng-trim', ' searxng ', ' https://searxng.example.test/s '],
    ['brave', 'brave', null],
    ['google', 'google', null],
  ];
  const result = {};
  for (const [id, provider, endpoint] of cases) {
    if (provider === null) clearProvider();
    else applyProvider(provider, endpoint === null ? undefined : endpoint);
    result[id] = {
      status: toolDependencyStatus({ name: 'web_search' }),
      available: toolDependencyAvailable({ name: 'web_search' }),
    };
  }
  clearProvider();
  expectSnapshot('m4/web-search-providers', result);
});

/* ------------------------------------------------------------------ */
/* M5 导出面 / M6 元测试                                               */
/* ------------------------------------------------------------------ */

test('M5 mcp-server 导出面（运行时枚举，AC-05 证据）', () => {
  expectSnapshot('m5/export-names', Object.keys(mcpServer).sort());
});

test('快照文件存在，且与本文件用到的用例一一对应', () => {
  assert.ok(EXPECTED, `缺少 ${fixturePath}（草稿已写入系统临时目录）`);
  assert.deepEqual([...USED].sort(), Object.keys(EXPECTED).sort());
});
