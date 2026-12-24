/**
 * 后端 TS-only 类型门禁契约（批次 4b 06-decision-01）：tsconfig、npm 脚本、gate:dev 步骤、
 * 受检范围与 `node:sqlite` 本地声明的必要性。
 *
 * 批次 4b 起 `checkJs:false`：typecheck 只检查已迁移的 `.ts`；未迁移 JS 仍会被
 * `allowJs:true` 作为模块依赖载入 program（`--listFiles` 可见），但不再被类型检查，
 * 也不为传递 JS 补注解。批次 10a/10i/10j 已开后端/scripts/test strict；
 * 批次 10k 起 base 统一 strict 8 项、backend/build `allowJs:false`、CI 禁 JS。
 *
 * 只读仓库文件；末段会实际运行 typecheck:backend（native tsc，约 0.2 秒）与
 * 三次小型探针编译（本地声明不可省略 + checkJs:false 只查 TS 的反证）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GATE_DEV_STEPS, GATE_TEST_STEPS } from '../scripts/lib/gate-steps.ts';
import { PUBLIC_BASELINE } from '../scripts/check-no-new-js.ts';
import { baselineCount, dirTopTs, dirTs, listTsFiles } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TSC = path.join(ROOT, 'node_modules', '.bin', 'tsc');
// 公开树是独立单提交历史：公开快照根提交是 HEAD 的祖先；私有 main 不含该提交。
// 公开树按 open-source-manifest 排除内部流水线 CLI/测试后，scripts/tools/test 计数相应减少。
const PUBLIC_TREE =
  spawnSync('git', ['merge-base', '--is-ancestor', PUBLIC_BASELINE, 'HEAD'], {
    cwd: ROOT,
    stdio: 'ignore',
  }).status === 0;
// 批次 9c：tools/** 41 个 .ts 全部纳入 typecheck:scripts（program 85），tools .mjs 归零。
const STRICT_FAMILY_KEYS: readonly string[] = [
  'strict',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'noImplicitAny',
];
function assertStrictFamily(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
): void {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(config.compilerOptions[key], true, `${label} compilerOptions.${key} 应为 true`);
}
// 批次 10k：strict 家族只在 base 声明（单一事实来源），派生配置不得重复覆盖。
function assertNoStrictOverrides(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
) {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(key in config.compilerOptions, false, `${label} 不应重复声明 ${key}`);
}
function assertBaseStrictFamily(): void {
  assertStrictFamily(readJson('tsconfig.base.json'), 'tsconfig.base');
}
// 批次 10k：--showConfig 有效值确认派生配置继承 base strict 家族且 allowJs:false。
function assertEffectiveStrict(rel: string, label: string): void {
  const shown = runTsc(['-p', rel, '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr);
  const options = JSON.parse(shown.stdout).compilerOptions;
  assertStrictFamily({ compilerOptions: options }, label);
  assert.equal(options.allowJs, false, `${label} allowJs 应为 false`);
}

function assertTestTypecheckContract(config: {
  extends?: string;
  compilerOptions: Record<string, unknown>;
  include: string[];
}): void {
  assert.equal(config.extends, './tsconfig.base.json');
  // 批次 10k：test 继承 base strict 家族，不再重复声明；allowJs:false（checkJs 已移除）。
  assertBaseStrictFamily();
  assertNoStrictOverrides(config, 'tsconfig.test');
  assert.equal(config.compilerOptions.allowJs, false, '批次 10j 起 allowJs:false');
  assert.equal('checkJs' in config.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.equal(config.compilerOptions.noEmit, true);
  assert.ok(config.include.includes('test/**/*.ts'));
}

function assertScriptsStrictConfig(config: { compilerOptions: Record<string, unknown> }): void {
  // 批次 10k：scripts 继承 base strict 家族，不再重复声明；allowJs:false。
  assertBaseStrictFamily();
  assertNoStrictOverrides(config, 'tsconfig.scripts');
  assert.equal(config.compilerOptions.allowJs, false, '批次 10i 起 allowJs:false');
  assert.equal('checkJs' in config.compilerOptions, false, '批次 10k 起移除 checkJs');
}

function assertToolsTypecheckProgram(
  stdout: string,
  scriptsConfig: { include: string[] },
  scriptTsCount: number,
  scriptDiskTsCount: number,
): void {
  assert.ok(scriptsConfig.include.includes('tools/**/*.ts'));
  assert.equal(
    scriptsConfig.include.includes('tools/**/*.mjs'),
    false,
    'tools/**/*.mjs include 已删除',
  );
  const toolFiles = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(path.join(ROOT, 'tools') + path.sep));
  const toolTs = toolFiles.filter((line) => line.endsWith('.ts'));
  const toolDisk = fs
    .readdirSync(path.join(ROOT, 'tools'), { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'));
  const toolDiskTs = toolDisk.filter((name) => name.endsWith('.ts'));
  // 公开树按 open-source-manifest 排除内部流水线工具，不能写死私有计数；
  // 通用断言只用磁盘实际数量校验 program 不缩水/不遗漏，私有树另保留冻结计数。
  assert.ok(toolDiskTs.length > 0);
  assert.equal(toolTs.length, toolDiskTs.length, 'tools/**/*.ts program 必须覆盖磁盘文件');
  assert.equal(
    toolFiles.filter((line) => line.endsWith('.mjs')).length,
    0,
    'tools/** 不得再载入 .mjs',
  );
  assert.equal(scriptTsCount, scriptDiskTsCount, 'scripts/**/*.ts program 必须覆盖磁盘文件');
  if (!PUBLIC_TREE) {
    assert.equal(toolTs.length, dirTs('tools'));
    assert.equal(scriptTsCount, dirTs('scripts'));
    assert.equal(scriptTsCount + toolTs.length, dirTs('scripts') + dirTs('tools'));
  }
  assert.equal(
    toolDisk.filter((name) => name.endsWith('.mjs')).length,
    0,
    '磁盘不得残留 tools .mjs',
  );
  assert.deepEqual(
    toolDisk.filter((name) => /\.(js|cjs)$/.test(name)),
    [],
    'tools/** 不得残留 .js/.cjs',
  );
}

function assertScriptsTypecheckProgram(stdout: string, scriptsConfig: { include: string[] }): void {
  const scriptFiles = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(path.join(ROOT, 'scripts') + path.sep));
  const scriptTs = scriptFiles.filter((line) => line.endsWith('.ts'));
  assert.deepEqual(
    scriptFiles.filter((line) => /\.(js|mjs)$/.test(line)),
    [],
    'tsconfig.scripts.json program 不得含 scripts .js/.mjs',
  );
  const scriptDisk = fs
    .readdirSync(path.join(ROOT, 'scripts'), { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'));
  const scriptDiskTs = scriptDisk.filter((name) => name.endsWith('.ts'));
  assert.ok(scriptDiskTs.length > 0);
  assert.equal(scriptTs.length, scriptDiskTs.length, 'scripts/**/*.ts program 必须覆盖磁盘文件');
  assert.deepEqual(
    scriptDisk.filter((name) => /\.(js|mjs|cjs)$/.test(name)),
    [],
    'scripts/** 不得残留 .js/.mjs/.cjs',
  );
  assertToolsTypecheckProgram(stdout, scriptsConfig, scriptTs.length, scriptDiskTs.length);
}

const PILOT_FILES = ['src/shared/net-guard.ts', 'src/shared/safe-target.ts', 'src/shared/csv.ts'];
const SHARED_TOP_LEVEL_FILES = listTsFiles('src/shared', { top: true }).filter(
  (rel) => !PILOT_FILES.includes(rel),
);
// 批次 3a：src/shared/ai/protocol 18 个文件已迁 .ts 并全部纳入检查。
const SHARED_PROTOCOL_FILES = listTsFiles('src/shared/ai/protocol');
// 批次 3b：src/shared/ai/holidays 4 个文件已迁 .ts 并全部纳入检查。
const SHARED_HOLIDAY_FILES = listTsFiles('src/shared/ai/holidays');
// 批次 3b：src/shared/ai/pricing 9 个文件已迁 .ts 并全部纳入检查。
const SHARED_PRICING_FILES = listTsFiles('src/shared/ai/pricing');
// 批次 3c：src/shared/ai 顶层 6 个文件已迁 .ts 并全部纳入检查。
const SHARED_AI_TOP_LEVEL_FILES = listTsFiles('src/shared/ai', { top: true });
const SHARED_FILES = [
  ...PILOT_FILES,
  ...SHARED_TOP_LEVEL_FILES,
  ...SHARED_PROTOCOL_FILES,
  ...SHARED_HOLIDAY_FILES,
  ...SHARED_PRICING_FILES,
  ...SHARED_AI_TOP_LEVEL_FILES,
];
const PLATFORM_FILES = listTsFiles('src/platform');
// 批次 4a：src/modules auth 10 + settings 9 + audit-detail 6 已迁 .ts 并全部纳入检查。
const MODULES_FILES = listTsFiles('src/modules');
// 批次 4b：src/modules/logs 13 + profile 14 已迁 .ts 并全部纳入检查。
const LOGS_FILES = listTsFiles('src/modules/logs');
const PROFILE_FILES = listTsFiles('src/modules/profile');
// 批次 4c：src/modules/holidays 14 已迁 .ts 并全部纳入检查（modules 基础域收口）。
const HOLIDAY_FILES = listTsFiles('src/modules/holidays');
// 批次 5a：src/modules/b4 21 已迁 .ts 并全部纳入检查。
const B4_FILES = listTsFiles('src/modules/b4');
// 批次 5b：b3b notifications 10 + subscriptions 6 + 顶层 8 已迁 .ts 并全部纳入检查。
// 批次 5c：b3b aggregates 顶层 13 + access-keys 6 + config-build 6 已迁 .ts 并全部纳入检查。
// 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 已迁 .ts；
// 至此 b3b/aggregates 递归 54/54 全部 .ts。
// 批次 5e：b3b/resources 顶层 23 已迁 .ts；批次 5f：子目录 ai-config 10 + normalize 6 + versions 6
// 已迁 .ts，b3b 递归 123/123 全部 .ts。
const B3B_FILES = listTsFiles('src/modules/b3b');
// 批次 5h：b3c 52 个文件全部 .ts（book-source 14 + subscription 9 + tvbox 17 + ai 4 + check-runs 1 + 顶层 6），b3c 收口。
const B3C_FILES = listTsFiles('src/modules/b3c');
// 批次 6a：b5a 10 个文件全部 .ts（ai-chat 2 + gateway 8），b5a 收口。
const B5A_FILES = listTsFiles('src/modules/b5a');
// 批次 6c：b5b/mcp 递归 47 个文件全部 .ts（顶层 23 由 6b 迁移 + gateway 13 + upstream 11 由 6c 迁移）。
const B5B_FILES = listTsFiles('src/modules/b5b/mcp');
// 批次 6d：b6a 顶层 15 个文件全部 .ts。
const B6A_TOP_LEVEL_FILES = listTsFiles('src/modules/b6a', { top: true });
// 批次 6e：b6a/public 7 个文件全部 .ts（b6a 递归 22/22，批次 6 收口）。
const B6A_PUBLIC_FILES = listTsFiles('src/modules/b6a/public');
const B6A_FILES = [...B6A_TOP_LEVEL_FILES, ...B6A_PUBLIC_FILES];
// 批次 10b + 10c：ai-gateway 62 个 .js 全部同路径迁 .ts（收口；62/62 受检）。
const AI_GATEWAY_FILES = listTsFiles('src/modules/ai-gateway');
// 批次 10d：ai-assistant 全部 8 个 .js 同路径迁 .ts（收口）。
const AI_ASSISTANT_FILES = listTsFiles('src/modules/ai-assistant');
// 批次 10d 前 21 + 批次 10e 其余 21：ai-tools 递归 42/42 全部迁 .ts（收口）。
const AI_TOOLS_FILES = listTsFiles('src/modules/ai-tools');
// 批次 10e：ai-tools 余下 21 个 .js 已全部迁 .ts（目录收口，0 个 .js）。
const AI_TOOLS_REMAINING_JS: string[] = [];
// 批次 10f：src/modules/backup 18 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const BACKUP_FILES = listTsFiles('src/modules/backup');
const BACKUP_REMAINING_JS: string[] = [];
// 批次 10g：src/modules/tvbox 17 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const TVBOX_FILES = listTsFiles('src/modules/tvbox');
const TVBOX_REMAINING_JS: string[] = [];
// 批次 10g：src/modules/vm-metrics 9 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const VM_METRICS_FILES = listTsFiles('src/modules/vm-metrics');
const VM_METRICS_REMAINING_JS: string[] = [];
// 批次 10h：monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats 1 + proxy 1
// 同路径迁 .ts（7 目录收口 28/28；mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除，现为 27）。
const MONITOR_SERVICES_FILES = listTsFiles('src/modules/monitor-services');
const LEGADO_FILES = listTsFiles('src/modules/legado');
const NOTIFICATIONS_FILES = listTsFiles('src/modules/notifications');
const MONITOR_HOSTS_FILES = listTsFiles('src/modules/monitor-hosts');
const RULE_FORMATS_FILES = listTsFiles('src/modules/rule-formats');
const PROXY_FILES = listTsFiles('src/modules/proxy');
// mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除（目录已不存在，保持空集合占位）。
const MCP_SERVER_FILES: string[] = [];
const PLUGIN_HOST_FILES = listTsFiles('src/modules/plugin-host');
const MONITOR_BATCH_FILES = [
  ...MONITOR_SERVICES_FILES,
  ...LEGADO_FILES,
  ...NOTIFICATIONS_FILES,
  ...MONITOR_HOSTS_FILES,
  ...RULE_FORMATS_FILES,
  ...PROXY_FILES,
  ...MCP_SERVER_FILES,
];
const MONITOR_BATCH_REMAINING_JS: string[] = [];
// 批次 7a/7b：src/http/fastify/contracts 50/50 全部迁 .ts（7a 前 25 + 7b 其余 24），目录 0 .js。
// contracts 属 src/http，不并入 MODULES_FILES（modules 现为 531）。
const CONTRACTS_FILES = listTsFiles('src/http/fastify/contracts');
// 批次 7c：src/http/fastify/routes 前 21 个（文件名排序）迁 .ts；批次 7d：其余 20 个迁 .ts，
// routes 42/42 收口。不并入 MODULES_FILES（modules 现为 370），与 contracts 50 同属 http 114。
const ROUTES_FILES = listTsFiles('src/http/fastify/routes');
// 批次 7d 后 routes 目录 42 文件全部 .ts、0 个 .js（routes 收口）。
const ROUTES_REMAINING_JS: string[] = [];
// 批次 7e：src/http/fastify 顶层 22 个横切模块全部迁 .ts（fastify 顶层收口，0 个 .js）。
// 与 contracts 50、routes 42 同属 http 114，不并入 modules 370。
const FASTIFY_TOP_FILES = listTsFiles('src/http/fastify', { top: true });
const FASTIFY_TOP_REMAINING_JS: string[] = [];
const HTTP_FILES = [...CONTRACTS_FILES, ...ROUTES_FILES, ...FASTIFY_TOP_FILES];
// 批次 7f：infra 12 + composition 8 + entry 1 独立成组（不并入 HTTP 112 或 modules 370）。
const INFRA_FILES = listTsFiles('src/infra');
const COMPOSITION_FILES = listTsFiles('src/composition');
const ENTRY_FILES = listTsFiles('src/entry');
const INFRA_COMPOSITION_ENTRY_FILES = [...INFRA_FILES, ...COMPOSITION_FILES, ...ENTRY_FILES];
const INFRA_REMAINING_JS: string[] = [];
const COMPOSITION_REMAINING_JS: string[] = [];
const ENTRY_REMAINING_JS: string[] = [];
// 批次 4b 06-decision-01：checkJs:false 期间未迁移 JS 只作为模块依赖载入 program；
// 批次 10h 最后 28 个 modules（monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 +
// rule-formats/proxy/mcp-server 各 1）与 composition 拉入的 monitor-hosts/rate-limiter 全部迁 .ts
// （mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除），
// src/** 递归 0 个 .js；批次 10k 起 allowJs:false，传递加载 JS 归零。
const TRANSITIVE_INFRA_JS: string[] = [];
const TRANSITIVE_MODULE_JS: string[] = [];
const TRANSITIVE_HTTP_JS: string[] = [];
const TRANSITIVE_COMPOSITION_JS: string[] = [];
const TRANSITIVE_JS: string[] = [
  ...TRANSITIVE_INFRA_JS,
  ...TRANSITIVE_MODULE_JS,
  ...TRANSITIVE_HTTP_JS,
  ...TRANSITIVE_COMPOSITION_JS,
];
const SERVER_ENTRY_FILE = 'server.ts';
const CHECKED_FILES = [
  SERVER_ENTRY_FILE,
  ...SHARED_FILES,
  ...PLATFORM_FILES,
  ...MODULES_FILES,
  ...HTTP_FILES,
  ...INFRA_COMPOSITION_ENTRY_FILES,
];
const DECLARATION_FILE = 'types/node-sqlite.d.ts';
const VENDOR_DECLARATION_FILE = 'types/vendor-deps.d.ts';
// 批次 0：共享类型层骨架只含类型，纳入后端类型检查。
const TYPE_SKELETON_FILES = listTsFiles('src/types');
// node26-sqlite-semantics 扫描 src/scripts/tools/test 时禁止旧类名字面量；这里同样拆分拼接。
const DATABASE_SYNC = ['Database', 'Sync'].join('');
// src/platform 已全部纳入检查：排除清单保留为空，并配合下方磁盘扫描断言防止新文件被静默漏检。
const EXCLUDED_PLATFORM_FILES: string[] = [];
// 批次 3c：src/shared 62/62 已全部迁 .ts（含 ai 顶层 6 个），排除清单为空并显式断言 0；
// 不得用「ai 整体前缀排除」掩盖覆盖，新增/删除必须同步 62 总数与 include。
const EXCLUDED_SHARED_AI_FILES: string[] = [];
const EXCLUDED_SHARED_AI_FILE_COUNT = EXCLUDED_SHARED_AI_FILES.length;
// 批次 4a：auth 10 + settings 9 + audit-detail 6 全部纳入，排除清单为空并显式断言 0。
const EXCLUDED_MODULE_FILES: string[] = [];
const EXCLUDED_MODULE_FILE_COUNT = EXCLUDED_MODULE_FILES.length;
const listPlatformSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/platform'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `src/platform/${rel}`)
    .sort();
const listSharedSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/shared'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    // 批次 3c 后 src/shared 62/62 全部为 .ts（25 非 ai 顶层 + 18 protocol + 4 holidays
    // + 9 pricing + 6 ai 顶层）；保留 .js 枚举以锁定「递归 0 .js」口径。
    .filter((rel) => rel.endsWith('.js') || rel.endsWith('.ts'))
    .map((rel) => `src/shared/${rel}`)
    .sort();
const listSharedTopLevelFiles = () =>
  listSharedSourceFiles().filter((rel) => !rel.startsWith('src/shared/ai/'));
const listSharedProtocolFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/protocol/'));
const listSharedHolidayFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/holidays/'));
const listSharedPricingFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/pricing/'));
const listSharedAiTopLevelFiles = () =>
  listSharedSourceFiles().filter(
    (rel) =>
      rel.startsWith('src/shared/ai/') &&
      !rel.startsWith('src/shared/ai/protocol/') &&
      !rel.startsWith('src/shared/ai/holidays/') &&
      !rel.startsWith('src/shared/ai/pricing/'),
  );
const listModuleSourceFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules', dir), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    // 保留 .js 枚举以锁定「递归 0 .js」口径。
    .filter((rel) => rel.endsWith('.js') || rel.endsWith('.ts'))
    .map((rel) => `src/modules/${dir}/${rel}`)
    .sort();
// 批次 5b/5c：b3b 只登记已迁移的 .ts；aggregates 顶层只读第一层，未迁移子目录
// （normalize/stats/node-stats/tvbox-index）与 resources 仍是 .js，不按整目录断言。
function assertB3bAggregateMigratedDirs() {
  // 批次 5d：aggregates 递归 54/54 全部 .ts（顶层 13 + access-keys 6 + config-build 6 +
  // node-stats 12 + normalize 11 + stats 3 + tvbox-index 3），递归 0 个 .js。
  assertTsOnly(
    listModuleSourceFiles('b3b/aggregates'),
    dirTs('src/modules/b3b/aggregates'),
    'src/modules/b3b/aggregates',
  ); // 含 speedtest/ 10 个（015）
  const entries = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/aggregates'), {
    withFileTypes: true,
  });
  let ts = 0;
  let js = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.ts')) ts += 1;
    if (entry.name.endsWith('.js')) js += 1;
  }
  assert.equal(ts, dirTopTs('src/modules/b3b/aggregates'), 'b3b aggregates 顶层必须恰为 18 个 .ts');
  assert.equal(js, 0, 'b3b aggregates 顶层不得残留 .js');
}

function listB3bAggregateMigratedFiles() {
  return listModuleSourceFiles('b3b/aggregates');
}
// 批次 5f：resources 递归 45/45 全部 .ts（顶层 23 + ai-config 10 + normalize 6 + versions 6）。
const listB3bResourcesTs = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `src/modules/b3b/resources/${rel}`)
    .sort();
const listB3bMigratedSourceFiles = () =>
  [
    ...listModuleSourceFiles('b3b/notifications'),
    ...listModuleSourceFiles('b3b/subscriptions'),
    ...fs
      .readdirSync(path.join(ROOT, 'src/modules/b3b'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => `src/modules/b3b/${entry.name}`),
    ...listB3bAggregateMigratedFiles(),
    ...listB3bResourcesTs(),
  ].sort();
// 批次 5h：b3c 递归 51/51 全部 .ts（b3c 收口，无 .js 例外）。
const listB3cMigratedSourceFiles = () => listModuleSourceFiles('b3c').sort();
// 批次 6a：b5a 递归 10/10 全部 .ts（b5a 收口，无 .js 例外）。
const listB5aMigratedSourceFiles = () => listModuleSourceFiles('b5a').sort();
// 批次 6c：b5b/mcp 递归 47/47 全部 .ts（顶层 23 + gateway 13 + upstream 11）。
const listB5bMigratedFiles = () => listModuleSourceFiles('b5b').sort();
// 批次 6e：b6a 递归 22/22 .ts（顶层 15 + public 7）；分项各自读取，不重复计数。
const listB6aTopLevelFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b6a'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/modules/b6a/${entry.name}`)
    .sort();
const listB6aPublicFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b6a/public'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/modules/b6a/public/${entry.name}`)
    .sort();
const listB6aMigratedFiles = () => [...listB6aTopLevelFiles(), ...listB6aPublicFiles()].sort();
// 批次 7a：contracts 顶层第一批 25 个 .ts；7b 其余 24 个 .js 仍存在且不在受检集合。
const listContractsTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/contracts/${entry.name}`)
    .sort();
const listContractsJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7c：routes 目录 21 .ts（本批）+ 20 .js（7d）；分项读取，不得互相掩盖。
const listRoutesTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/routes/${entry.name}`)
    .sort();
const listRoutesJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7e：fastify 顶层 22 .ts / 0 .js；分项读取，不得与 contracts 50/routes 42 混算。
const listFastifyTopTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/${entry.name}`)
    .sort();
const listFastifyTopJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7f：infra/composition/entry 三目录 .ts/.js 逐目录读取，分项断言不混算。
const listDirTsFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `${dir}/${entry.name}`)
    .sort();
const listDirJsFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
const listInfraTsFiles = () => listDirTsFiles('src/infra');
const listInfraJsFiles = () => listDirJsFiles('src/infra');
const listCompositionTsFiles = () => listDirTsFiles('src/composition');
const listCompositionJsFiles = () => listDirJsFiles('src/composition');
const listEntryTsFiles = () => listDirTsFiles('src/entry');
const listEntryJsFiles = () => listDirJsFiles('src/entry');
const listMigratedModuleSourceFiles = () =>
  [
    ...listModuleSourceFiles('auth'),
    ...listModuleSourceFiles('settings'),
    ...listModuleSourceFiles('audit-detail'),
    ...listModuleSourceFiles('logs'),
    ...listModuleSourceFiles('profile'),
    ...listModuleSourceFiles('holidays'),
    ...listModuleSourceFiles('b4'),
    ...listB3bMigratedSourceFiles(),
    ...listB3cMigratedSourceFiles(),
    ...listB5aMigratedSourceFiles(),
    ...listB5bMigratedFiles(),
    ...listB6aMigratedFiles(),
    ...listModuleSourceFiles('backup'),
    ...listModuleSourceFiles('tvbox'),
    ...listModuleSourceFiles('vm-metrics'),
    ...listModuleSourceFiles('monitor-services'),
    ...listModuleSourceFiles('legado'),
    ...listModuleSourceFiles('notifications'),
    ...listModuleSourceFiles('monitor-hosts'),
    ...listModuleSourceFiles('rule-formats'),
    ...listModuleSourceFiles('proxy'),
    ...listModuleSourceFiles('plugin-host'),
  ].sort();
// 批次 10c：ai-gateway 目录独立枚举 .ts/.js（收口后 62 .ts + 0 .js）；
// 不并入 listMigratedModuleSourceFiles（该 helper 被「迁移目录 0 .js」断言复用）。
const listAiGatewayFiles = (ext: string) =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/ai-gateway'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith(ext) && !path.basename(rel).startsWith('__probe'))
    .map((rel) => `src/modules/ai-gateway/${rel}`)
    .sort();
const listAiGatewayTsFiles = () => listAiGatewayFiles('.ts');
const listAiGatewayJsFiles = () => listAiGatewayFiles('.js');
// 批次 10d：ai-assistant/ai-tools 目录独立枚举 .ts/.js（ai-assistant 8/.ts 收口；
// ai-tools 21 .ts + 21 .js 部分迁移）；不并入 listMigratedModuleSourceFiles。
const listModuleDirFiles = (dir: string, ext: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith(ext) && !path.basename(rel).startsWith('__probe'))
    .map((rel) => `${dir}/${rel}`)
    .sort();
const listAiAssistantTsFiles = () => listModuleDirFiles('src/modules/ai-assistant', '.ts');
const listAiAssistantJsFiles = () => listModuleDirFiles('src/modules/ai-assistant', '.js');
const listAiToolsTsFiles = () => listModuleDirFiles('src/modules/ai-tools', '.ts');
const listAiToolsJsFiles = () => listModuleDirFiles('src/modules/ai-tools', '.js');
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const runTsc = (args: string[]) => spawnSync(TSC, args, { cwd: ROOT, encoding: 'utf8' });
const normalize = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const assertTsOnly = (files: string[], expected: number, label: string) => {
  assert.equal(files.length, expected, `${label} 必须恰好 ${expected} 个 .ts`);
  assert.equal(
    files.filter((rel) => !rel.endsWith('.ts')).length,
    0,
    `${label} 不得残留 .js 兼容文件/转出口`,
  );
};

// 批次 5f：resources 递归 45/45 .ts、0 .js（顶层 23 + ai-config 10 + normalize 6 + versions 6）。
function assertB3bResourcesMigratedDirs() {
  assert.deepEqual(
    listB3bResourcesTs(),
    [...B3B_FILES].filter((rel) => rel.startsWith('src/modules/b3b/resources/')).sort(),
    'b3b resources 递归 49 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(
    listB3bResourcesTs(),
    dirTs('src/modules/b3b/resources'),
    'src/modules/b3b/resources',
  );
  const resourceEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), {
    recursive: true,
  });
  assert.equal(
    resourceEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b3b resources 递归不得残留 .js（批次 5f 后全 .ts）',
  );
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), {
    withFileTypes: true,
  });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
    26,
    'b3b resources 顶层必须恰为 26 个 .ts',
  );
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b3b resources 顶层不得残留 .js',
  );
}

// 批次 7a/7b：contracts 顶层 50/50 .ts、0 .js（contracts 收口）；分项断言不得互相掩盖。
function assertContractsCoverage() {
  assert.equal(
    CONTRACTS_FILES.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 受检 TS 必须恰为 54（含 L2 5 个契约文件；L1 plugins-contracts 已于 4.26.0 移除）',
  );
  assert.deepEqual(
    [...CONTRACTS_FILES].sort(),
    listContractsTsFiles(),
    'contracts 54 个 .ts 必须与磁盘一致',
  );
  assertContractsMigratedDirs();
}

function assertContractsMigratedDirs() {
  assert.deepEqual(
    listContractsTsFiles(),
    [...CONTRACTS_FILES].sort(),
    'contracts 54 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(
    listContractsTsFiles(),
    dirTs('src/http/fastify/contracts'),
    'src/http/fastify/contracts',
  );
  const jsFiles = listContractsJsFiles();
  assert.deepEqual(jsFiles, [], 'contracts 目录不得残留 .js（批次 7b 后 49/49 全 .ts）');
  assert.equal(jsFiles.length, 0, 'contracts 目录必须 0 个 .js');
  for (const rel of CONTRACTS_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.equal(
    listContractsTsFiles().length,
    dirTs('src/http/fastify/contracts'),
    'contracts 目录必须恰为 54 个文件',
  );
}

// 批次 7d：routes 42/42 .ts、0 .js（routes 收口）；41 个旧 .js 均不存在。
function assertRoutesCoverage() {
  assert.equal(
    ROUTES_FILES.length,
    dirTs('src/http/fastify/routes'),
    'routes 受检 TS 必须恰为 46（含 L2 4 个路由文件 + 015 测速路由；L1 plugins-routes 已于 4.26.0 移除）',
  );
  assert.deepEqual(
    [...ROUTES_FILES].sort(),
    listRoutesTsFiles(),
    'routes 46 个 .ts 必须与磁盘一致',
  );
  assertTsOnly(listRoutesTsFiles(), dirTs('src/http/fastify/routes'), 'src/http/fastify/routes');
  for (const rel of ROUTES_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  const jsFiles = listRoutesJsFiles();
  assert.deepEqual(
    jsFiles,
    [...ROUTES_REMAINING_JS].sort(),
    'routes 目录不得残留 .js（批次 7d 后 41/41 全 .ts）',
  );
  assert.equal(jsFiles.length, 0, 'routes 目录必须 0 个 .js');
  assert.equal(
    listRoutesTsFiles().length,
    dirTs('src/http/fastify/routes'),
    'routes 目录必须恰为 46 个 .ts 文件',
  );
  assertFastifyTopCoverage();
  assert.equal(
    CONTRACTS_FILES.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 受检 TS 必须恰为 54（不从 routes 计数）',
  );
}

// 批次 7e：fastify 顶层 22/22 .ts、0 .js；22 个旧 .js 均不存在；http 114 分项不混算。
function assertFastifyTopCoverage() {
  assert.equal(
    FASTIFY_TOP_FILES.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层受检 TS 必须恰为 22',
  );
  assert.deepEqual(
    [...FASTIFY_TOP_FILES].sort(),
    listFastifyTopTsFiles(),
    'fastify 顶层 22 个 .ts 必须与磁盘一致',
  );
  assertTsOnly(listFastifyTopTsFiles(), dirTopTs('src/http/fastify'), 'src/http/fastify 顶层');
  for (const rel of FASTIFY_TOP_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.deepEqual(
    listFastifyTopJsFiles(),
    [...FASTIFY_TOP_REMAINING_JS].sort(),
    'fastify 顶层不得残留 .js（批次 7e 后 22/22 全 .ts）',
  );
  assert.equal(listFastifyTopJsFiles().length, 0, 'fastify 顶层必须 0 个 .js');
  assert.equal(
    HTTP_FILES.length,
    dirTs('src/http/fastify'),
    'http 受检 TS 必须恰为 122（54 contracts + 46 routes + 22 fastify 顶层）',
  );
  assert.equal(
    FASTIFY_TOP_FILES.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层不得并入 contracts 55 或 routes 46',
  );
}

// 批次 7f：infra 12 + composition 8 + entry 1 全部 .ts、0 .js；20 个旧 .js 均不存在。
function assertInfraCompositionEntryCoverage() {
  assert.equal(INFRA_FILES.length, dirTs('src/infra'), 'infra 受检 TS 必须恰为 12');
  assert.equal(
    COMPOSITION_FILES.length,
    dirTs('src/composition'),
    'composition 受检 TS 必须恰为 9',
  );
  assert.equal(ENTRY_FILES.length, dirTs('src/entry'), 'entry 受检 TS 必须恰为 1');
  assert.deepEqual(listInfraTsFiles(), [...INFRA_FILES].sort(), 'infra 12 个 .ts 必须与磁盘一致');
  assert.deepEqual(
    listCompositionTsFiles(),
    [...COMPOSITION_FILES].sort(),
    'composition 9 个 .ts 必须与磁盘一致',
  );
  assert.deepEqual(listEntryTsFiles(), [...ENTRY_FILES].sort(), 'entry 1 个 .ts 必须与磁盘一致');
  assert.deepEqual(listInfraJsFiles(), [...INFRA_REMAINING_JS].sort(), 'infra 不得残留 .js');
  assert.deepEqual(
    listCompositionJsFiles(),
    [...COMPOSITION_REMAINING_JS].sort(),
    'composition 不得残留 .js',
  );
  assert.deepEqual(listEntryJsFiles(), [...ENTRY_REMAINING_JS].sort(), 'entry 不得残留 .js');
  for (const rel of INFRA_COMPOSITION_ENTRY_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.equal(
    INFRA_COMPOSITION_ENTRY_FILES.length,
    dirTs('src/infra') + dirTs('src/composition') + dirTs('src/entry'),
    'infra/composition/entry 必须恰为 22（12 + 9 + 1），不得并入 modules 652 或 http 122',
  );
}

// 批次 10c：ai-gateway 62/62 收口（62 受检 .ts + 0 .js；62 个旧 .js 全部不存在）。
function assertAiGatewayMigrationClosed() {
  assert.equal(
    AI_GATEWAY_FILES.length,
    dirTs('src/modules/ai-gateway'),
    'ai-gateway 必须收口为 65 个受检 .ts',
  );
  assert.deepEqual(
    listAiGatewayTsFiles(),
    [...AI_GATEWAY_FILES].sort(),
    'ai-gateway 65 个受检 .ts 必须与磁盘一致',
  );
  assert.deepEqual(listAiGatewayJsFiles(), [], 'ai-gateway 目录不得残留 .js（批次 10c 收口）');
  for (const rel of AI_GATEWAY_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10d/10e：ai-assistant 8/8 收口；ai-tools 42/42 收口（42 受检 .ts + 0 .js）。
function assertAiToolsAssistantMigrationState() {
  assert.equal(
    AI_ASSISTANT_FILES.length,
    dirTs('src/modules/ai-assistant'),
    'ai-assistant 受检 TS 必须恰为 8（批次 10d）',
  );
  assert.equal(
    AI_TOOLS_FILES.length,
    dirTs('src/modules/ai-tools'),
    'ai-tools 受检 TS 必须恰为 42（批次 10e 收口）',
  );
  assert.deepEqual(
    listAiAssistantTsFiles(),
    [...AI_ASSISTANT_FILES].sort(),
    'ai-assistant 8 个受检 .ts 必须与磁盘一致（批次 10d）',
  );
  assert.deepEqual(listAiAssistantJsFiles(), [], 'ai-assistant 目录不得残留 .js（批次 10d 收口）');
  assert.deepEqual(
    listAiToolsTsFiles(),
    [...AI_TOOLS_FILES].sort(),
    'ai-tools 42 个受检 .ts 必须与磁盘一致（批次 10e 收口）',
  );
  assert.deepEqual(
    listAiToolsJsFiles(),
    [...AI_TOOLS_REMAINING_JS].sort(),
    'ai-tools 目录不得残留 .js（批次 10e 收口，余量清单为空）',
  );
  assert.equal(AI_TOOLS_REMAINING_JS.length, 0, 'ai-tools 余量 .js 清单必须为空（批次 10e）');
  for (const rel of [...AI_ASSISTANT_FILES, ...AI_TOOLS_FILES]) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10f：backup 18/18 收口（18 受检 .ts + 0 .js）；18 个旧 .js 不存在。
function assertBackupMigrationState() {
  assert.equal(
    BACKUP_FILES.length,
    dirTs('src/modules/backup'),
    'backup 受检 TS 必须恰为 19（含 L2 插件备份条目）',
  );
  assert.deepEqual(
    listModuleSourceFiles('backup').filter((rel) => rel.endsWith('.ts')),
    [...BACKUP_FILES].sort(),
    'backup 19 个受检 .ts 必须与磁盘一致（批次 10f 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('backup').filter((rel) => rel.endsWith('.js')),
    [...BACKUP_REMAINING_JS].sort(),
    'backup 目录不得残留 .js（批次 10f 收口，余量清单为空）',
  );
  assert.equal(BACKUP_REMAINING_JS.length, 0, 'backup 余量 .js 清单必须为空（批次 10f）');
  for (const rel of BACKUP_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10g：tvbox 17/17 + vm-metrics 9/9 收口（26 受检 .ts + 0 .js）；26 个旧 .js 不存在。
function assertTvboxVmMigrationState() {
  assert.equal(
    TVBOX_FILES.length,
    dirTs('src/modules/tvbox'),
    'tvbox 受检 TS 必须恰为 17（批次 10g 收口）',
  );
  assert.equal(
    VM_METRICS_FILES.length,
    dirTs('src/modules/vm-metrics'),
    'vm-metrics 受检 TS 必须恰为 9（批次 10g 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('tvbox').filter((rel) => rel.endsWith('.ts')),
    [...TVBOX_FILES].sort(),
    'tvbox 17 个受检 .ts 必须与磁盘一致（批次 10g 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('tvbox').filter((rel) => rel.endsWith('.js')),
    [...TVBOX_REMAINING_JS].sort(),
    'tvbox 目录不得残留 .js（批次 10g 收口，余量清单为空）',
  );
  assert.deepEqual(
    listModuleSourceFiles('vm-metrics').filter((rel) => rel.endsWith('.ts')),
    [...VM_METRICS_FILES].sort(),
    'vm-metrics 9 个受检 .ts 必须与磁盘一致（批次 10g 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('vm-metrics').filter((rel) => rel.endsWith('.js')),
    [...VM_METRICS_REMAINING_JS].sort(),
    'vm-metrics 目录不得残留 .js（批次 10g 收口，余量清单为空）',
  );
  for (const rel of [...TVBOX_FILES, ...VM_METRICS_FILES]) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10h：monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy/mcp-server 各 1
// 共 28/28 收口（28 受检 .ts + 0 .js）；28 个旧 .js 不存在。
// 2026-12-22（4.30 体检批 2）：mcp-server 兜底常量随发版位点 6 → 5 删除，批次 10h 集合现为 27。
function assertMonitorBatchMigrationState() {
  assert.equal(
    MONITOR_BATCH_FILES.length,
    dirTs('src/modules/monitor-services') +
      dirTs('src/modules/legado') +
      dirTs('src/modules/notifications') +
      dirTs('src/modules/monitor-hosts') +
      dirTs('src/modules/rule-formats') +
      dirTs('src/modules/proxy'),
    '批次 10h 集合必须恰为 27（mcp-server 兜底常量已删除）',
  );
  for (const [dir, expected] of [
    ['monitor-services', dirTs('src/modules/monitor-services')],
    ['legado', dirTs('src/modules/legado')],
    ['notifications', dirTs('src/modules/notifications')],
    ['monitor-hosts', dirTs('src/modules/monitor-hosts')],
    ['rule-formats', dirTs('src/modules/rule-formats')],
    ['proxy', dirTs('src/modules/proxy')],
  ] as Array<[string, number]>) {
    assertTsOnly(listModuleSourceFiles(dir), expected, `src/modules/${dir}`);
  }
  for (const rel of MONITOR_BATCH_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
  assert.deepEqual(MONITOR_BATCH_REMAINING_JS, [], '批次 10h 余量 .js 清单必须为空');
}

// 受检计数冻结：各域文件数单列，测试体保持 ≤60 行（check-size）。
function assertFileCountPairs(pairs: Array<[number, number, string]>): void {
  for (const [actual, expected, label] of pairs) assert.equal(actual, expected, label);
}

function assertModuleFileCounts(): void {
  assert.equal(
    MCP_SERVER_FILES.length,
    0,
    'mcp-server 受检 TS 必须恰为 0（兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）',
  );
  assert.deepEqual(
    listModuleSourceFiles('plugin-host'),
    [...PLUGIN_HOST_FILES].sort(),
    'plugin-host 85 个 .ts 必须与磁盘一致',
  );
  assertFileCountPairs([
    [AI_GATEWAY_FILES.length, dirTs('src/modules/ai-gateway'), 'ai-gateway'],
    [AI_ASSISTANT_FILES.length, dirTs('src/modules/ai-assistant'), 'ai-assistant'],
    [AI_TOOLS_FILES.length, dirTs('src/modules/ai-tools'), 'ai-tools'],
    [BACKUP_FILES.length, dirTs('src/modules/backup'), 'backup'],
    [TVBOX_FILES.length, dirTs('src/modules/tvbox'), 'tvbox'],
    [VM_METRICS_FILES.length, dirTs('src/modules/vm-metrics'), 'vm-metrics'],
    [MONITOR_SERVICES_FILES.length, dirTs('src/modules/monitor-services'), 'monitor-services'],
    [LEGADO_FILES.length, dirTs('src/modules/legado'), 'legado'],
    [NOTIFICATIONS_FILES.length, dirTs('src/modules/notifications'), 'notifications'],
    [MONITOR_HOSTS_FILES.length, dirTs('src/modules/monitor-hosts'), 'monitor-hosts'],
    [RULE_FORMATS_FILES.length, dirTs('src/modules/rule-formats'), 'rule-formats'],
    [PROXY_FILES.length, dirTs('src/modules/proxy'), 'proxy'],
    [PLUGIN_HOST_FILES.length, dirTs('src/modules/plugin-host'), 'plugin-host'],
  ]);
  assertFileCountPairs([
    [LOGS_FILES.length, dirTs('src/modules/logs'), 'logs'],
    [PROFILE_FILES.length, dirTs('src/modules/profile'), 'profile'],
    [HOLIDAY_FILES.length, dirTs('src/modules/holidays'), 'holidays'],
    [B4_FILES.length, dirTs('src/modules/b4'), 'b4'],
    [B3B_FILES.length, dirTs('src/modules/b3b'), 'b3b'],
    [B3C_FILES.length, dirTs('src/modules/b3c'), 'b3c'],
    [B5A_FILES.length, dirTs('src/modules/b5a'), 'b5a'],
    [B5B_FILES.length, dirTs('src/modules/b5b/mcp'), 'b5b/mcp'],
    [B6A_FILES.length, dirTs('src/modules/b6a'), 'b6a'],
  ]);
}

// 批次 5h：b3c 递归 51/51 全部 .ts、0 .js（book-source 14 + subscription 9 + tvbox 17 + ai 4
// + check-runs 1 + 顶层 6），b3c 收口。
function assertB3cMigratedDirs() {
  assert.deepEqual(
    listB3cMigratedSourceFiles(),
    [...B3C_FILES].sort(),
    'b3c 53 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listModuleSourceFiles('b3c'), dirTs('src/modules/b3c'), 'src/modules/b3c');
  const b3cEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b3c'), { recursive: true });
  assert.equal(
    b3cEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b3c 递归不得残留 .js（批次 5h 后全 .ts）',
  );
}

// 批次 6a：b5a 递归 10/10 全部 .ts、0 .js（ai-chat 2 + gateway 8），b5a 收口。
function assertB5aMigratedDirs() {
  assert.deepEqual(
    listB5aMigratedSourceFiles(),
    [...B5A_FILES].sort(),
    'b5a 10 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listModuleSourceFiles('b5a'), dirTs('src/modules/b5a'), 'src/modules/b5a');
  const b5aEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b5a'), { recursive: true });
  assert.equal(
    b5aEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b5a 递归不得残留 .js（批次 6a 后全 .ts）',
  );
}

// 批次 6c：b5b/mcp 递归 47/47 全部 .ts、0 .js（顶层 23 + gateway 13 + upstream 11）。
function assertB5bMigratedDirs() {
  assert.deepEqual(
    listB5bMigratedFiles(),
    [...B5B_FILES].sort(),
    'b5b/mcp 递归 52 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB5bMigratedFiles(), dirTs('src/modules/b5b/mcp'), 'src/modules/b5b/mcp');
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp'), { withFileTypes: true });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
    26,
    'b5b/mcp 顶层必须恰为 26 个 .ts',
  );
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b5b/mcp 顶层不得残留 .js（批次 6b 后全 .ts）',
  );
  for (const [dir, expectedTs] of [
    ['gateway', 15],
    ['upstream', 11],
  ] as const) {
    const files = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp', dir), {
      withFileTypes: true,
    });
    assert.equal(
      files.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
      expectedTs,
      `b5b/mcp/${dir} 必须恰为 ${expectedTs} 个 .ts（批次 6c 后全 .ts）`,
    );
    assert.equal(
      files.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
      0,
      `b5b/mcp/${dir} 不得残留 .js（批次 6c 后全 .ts）`,
    );
  }
  const recursive = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp'), { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b5b/mcp 递归不得残留 .js（批次 6c 后 49/49 全 .ts）',
  );
}

// 批次 6e：b6a 顶层 15/15 + public 7/7，递归 22/22 .ts、0 .js；分项断言不得互相掩盖。
function assertB6aMigratedDirs() {
  assert.deepEqual(
    listB6aTopLevelFiles(),
    [...B6A_TOP_LEVEL_FILES].sort(),
    'b6a 顶层 18 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB6aTopLevelFiles(), dirTopTs('src/modules/b6a'), 'src/modules/b6a 顶层');
  assert.deepEqual(
    listB6aPublicFiles(),
    [...B6A_PUBLIC_FILES].sort(),
    'b6a/public 7 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB6aPublicFiles(), dirTs('src/modules/b6a/public'), 'src/modules/b6a/public');
  assert.deepEqual(
    listB6aMigratedFiles(),
    [...B6A_FILES].sort(),
    'b6a 递归 25 个 .ts 必须与受检集合一致（顶层 18 + public 7）',
  );
  assertTsOnly(listB6aMigratedFiles(), dirTs('src/modules/b6a'), 'src/modules/b6a 递归');
  const recursive = fs.readdirSync(path.join(ROOT, 'src/modules/b6a'), { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b6a 递归不得残留 .js（批次 6e 后全 .ts）',
  );
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b6a'), { withFileTypes: true });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b6a 顶层不得残留 .js（批次 6d 后全 .ts）',
  );
}

test('GATE_DEV_STEPS：typecheck:backend 为非条件步骤，位于 contract:check 与 build:web 之间', () => {
  const matched = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:backend');
  assert.equal(matched.length, 1, 'gate:dev 应恰好包含一个 typecheck:backend');
  const [step] = matched;
  assert.deepEqual([step.cmd, ...step.args], ['npm', 'run', 'typecheck:backend']);
  assert.equal(step.when, undefined, 'typecheck:backend 不是条件步骤');
  const names = GATE_DEV_STEPS.map((item) => item.name);
  assert.ok(names.indexOf('typecheck:backend') > names.indexOf('contract:check'));
  assert.ok(names.indexOf('typecheck:backend') < names.indexOf('build:web'));
  // 批次 8a：typecheck:test 紧随 typecheck:backend，先于 build:web；gate:test 无独立步骤。
  const testTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:test');
  assert.equal(testTypecheck.length, 1, 'gate:dev 应恰好包含一个 typecheck:test');
  assert.deepEqual(
    [testTypecheck[0].cmd, ...testTypecheck[0].args],
    ['npm', 'run', 'typecheck:test'],
  );
  assert.equal(testTypecheck[0].when, undefined, 'typecheck:test 不是条件步骤');
  assert.ok(names.indexOf('typecheck:test') > names.indexOf('typecheck:backend'));
  assert.ok(names.indexOf('typecheck:test') < names.indexOf('build:web'));
  // 批次 9a：typecheck:scripts 紧随 typecheck:test，先于 build:web；gate:test 无独立步骤。
  const scriptsTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:scripts');
  assert.equal(scriptsTypecheck.length, 1, 'gate:dev 应恰好包含一个 typecheck:scripts');
  assert.deepEqual(
    [scriptsTypecheck[0].cmd, ...scriptsTypecheck[0].args],
    ['npm', 'run', 'typecheck:scripts'],
  );
  assert.equal(scriptsTypecheck[0].when, undefined, 'typecheck:scripts 不是条件步骤');
  assert.ok(names.indexOf('typecheck:scripts') > names.indexOf('typecheck:test'));
  assert.ok(names.indexOf('typecheck:scripts') < names.indexOf('build:web'));
  assert.equal(GATE_DEV_STEPS.length, baselineCount('gateDevSteps'), 'gate:dev 批次 9a 起为 14 步');
  assert.equal(
    GATE_TEST_STEPS.some(
      (item) => item.name === 'typecheck:test' || item.name === 'typecheck:scripts',
    ),
    false,
    'gate:test 不新增独立 typecheck:test/typecheck:scripts 步骤',
  );
});

test('package.json：typecheck:backend 指向独立入口，typecheck 仍只查 web', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.scripts['typecheck:backend'], 'node --no-warnings scripts/typecheck-backend.ts');
  assert.equal(pkg.scripts.typecheck, 'node --no-warnings scripts/typecheck-web.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-backend.ts')));
  // 批次 8a：typecheck:test 独立入口，固定本地 tsc 7.0.2 并检查 tsconfig.test.json。
  assert.equal(pkg.scripts['typecheck:test'], 'node --no-warnings scripts/typecheck-test.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-test.ts')));
  const script = readText('scripts/typecheck-test.ts');
  assert.match(script, /tsconfig\.test\.json/);
  assert.match(script, /7\.0\.2/);
  const testConfig = readJson('tsconfig.test.json');
  assertTestTypecheckContract(testConfig);
  assertEffectiveStrict('tsconfig.test.json', 'tsconfig.test 有效配置');
  // 批次 9a/9c：program 含 scripts 44 + tools 41 个 .ts；tools .mjs 归零。
  assert.equal(pkg.scripts['typecheck:scripts'], 'tsc -p tsconfig.scripts.json --noEmit');
  const scriptsConfig = readJson('tsconfig.scripts.json');
  assert.equal(scriptsConfig.extends, './tsconfig.base.json');
  assert.equal(scriptsConfig.compilerOptions.noEmit, true);
  assert.equal(scriptsConfig.compilerOptions.allowImportingTsExtensions, true);
  assertScriptsStrictConfig(scriptsConfig);
  assertEffectiveStrict('tsconfig.scripts.json', 'tsconfig.scripts 有效配置');
  assert.ok(scriptsConfig.include.includes('scripts/**/*.ts'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.js'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.mjs'));
  const scriptsList = spawnSync(TSC, ['-p', 'tsconfig.scripts.json', '--noEmit', '--listFiles'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(scriptsList.status, 0, scriptsList.stderr);
  assertScriptsTypecheckProgram(scriptsList.stdout, scriptsConfig);
});

test('tsconfig.backend.json：extends base，选项冻结、include = 根入口 server.ts + 75 shared TS + 21 platform TS + 652 modules TS + 122 http TS + 22 infra/composition/entry TS + 本地声明 + src/types 骨架 = 899', () => {
  const raw = readJson('tsconfig.backend.json');
  assert.equal(raw.extends, './tsconfig.base.json', '后端配置必须继承 tsconfig.base.json');
  const shown = runTsc(['-p', 'tsconfig.backend.json', '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr);
  const options = JSON.parse(shown.stdout).compilerOptions;
  assert.equal(options.allowJs, false, '批次 10k 起 backend allowJs:false');
  // 批次 10k：allowJs:false 下 checkJs 无意义并已从配置移除（有效配置仅剩默认值）。
  assert.equal('checkJs' in raw.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.equal(options.noEmit, true);
  assert.equal(options.skipLibCheck, true);
  // 批次 10k：strict 家族统一由 base 提供（单一事实来源），backend 不再重复覆盖。
  assertBaseStrictFamily();
  assertNoStrictOverrides(raw, 'tsconfig.backend');
  assertStrictFamily({ compilerOptions: options }, 'tsconfig.backend 有效配置');
  assert.equal(options.module, 'nodenext');
  assert.equal(options.moduleResolution, 'nodenext');
  assert.equal(options.target, 'es2022');
  assert.equal(options.verbatimModuleSyntax, true);
  assert.deepEqual(options.types, ['node']);
  assert.deepEqual(
    [...raw.include].sort(),
    [...CHECKED_FILES, DECLARATION_FILE, VENDOR_DECLARATION_FILE, ...TYPE_SKELETON_FILES].sort(),
  );
  assert.equal(
    raw.include.length,
    899,
    'include 必须恰为 899 = 893 受检 TS（根入口 server.ts + 75 shared + 21 platform + 652 modules + 122 http = 54 contracts + 46 routes + 22 fastify 顶层 + 22 infra/composition/entry = 12 + 9 + 1）+ 4 src/types + 2 本地声明（node-sqlite + vendor-deps）',
  );
});

function assertCheckedFileTotals(): void {
  assert.equal(
    CHECKED_FILES.length,
    1 +
      dirTs('src/shared') +
      dirTs('src/platform') +
      dirTs('src/modules') +
      dirTs('src/http/fastify') +
      dirTs('src/infra') +
      dirTs('src/composition') +
      dirTs('src/entry'),
    '受检 TS 为根入口 + 各域 .ts 之和',
  );
  assert.equal(MODULES_FILES.length, dirTs('src/modules'), 'modules 受检数');
  assert.equal(ROUTES_FILES.length, dirTs('src/http/fastify/routes'), 'routes 受检数');
}

test('受检计数冻结：893 受检 TS = 根入口 server.ts + 75 shared + 21 platform + 652 modules + 122 http（54 contracts + 46 routes + 22 fastify 顶层）+ 22 infra/composition/entry（12 + 9 + 1）；logs/profile/holidays/b4/b3b/b3c/b5a/b5b/b6a/ai-gateway/ai-assistant/ai-tools/backup/tvbox/vm-metrics/monitor-services/legado/notifications/monitor-hosts/rule-formats/proxy/plugin-host 全在集合（L1 plugins 已于 4.26.0 移除；mcp-server 兜底常量已于 2026-12-22 删除）；0 个传递 JS', () => {
  const raw = readJson('tsconfig.backend.json');
  assertCheckedFileTotals();
  assertModuleFileCounts();
  assertContractsCoverage();
  assertRoutesCoverage();
  assertInfraCompositionEntryCoverage();
  assert.deepEqual(EXCLUDED_MODULE_FILES, [], 'modules 已全部纳入检查，排除清单必须为空');
  assert.equal(EXCLUDED_MODULE_FILE_COUNT, 0, 'modules 排除数必须为 0');
  assert.deepEqual(
    [...MODULES_FILES].sort(),
    [
      ...listMigratedModuleSourceFiles(),
      ...listAiGatewayTsFiles(),
      ...listAiAssistantTsFiles(),
      ...listAiToolsTsFiles(),
    ]
      .filter((rel) => !rel.startsWith('__probe'))
      .sort(),
    `src/modules 迁移目录下全部 .ts 必须在受检集合内，当前为 ${MODULES_FILES.length} 个`,
  );
  for (const rel of TRANSITIVE_JS) {
    assert.equal(raw.include.includes(rel), false, `${rel} 是传递依赖，不得加入 include`);
    assert.equal(rel.endsWith('.js'), true, `${rel} 必须是未迁移 JS`);
  }
  assert.equal(
    TRANSITIVE_JS.length,
    0,
    '传递 JS 闭包必须恰为 0（批次 10h 迁出最后 28 个 modules；src/** 递归 0 .js）',
  );
  for (const rel of PILOT_FILES) {
    assert.ok(raw.include.includes(rel), `试点文件 ${rel} 必须仍在检查范围内`);
  }
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, [], 'platform 已全部纳入检查，排除清单必须为空');
  assert.deepEqual(
    [...PLATFORM_FILES].sort(),
    listPlatformSourceFiles(),
    `src/platform 下全部 TS 文件必须在受检集合内，当前为 ${PLATFORM_FILES.length} 个`,
  );
});

test('src/shared 范围冻结：75 个 .ts 全部纳入（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层），排除 0 个 ai .js', () => {
  const config = readJson('tsconfig.backend.json');
  assert.equal(
    SHARED_FILES.length,
    dirTs('src/shared'),
    'src/shared 已纳入 75 个 .ts（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层）',
  );
  assert.equal(
    EXCLUDED_SHARED_AI_FILE_COUNT,
    0,
    'src/shared/ai 不得再排除任何 .js（批次 3c 后 62/62 全部为 .ts）',
  );
  assert.deepEqual(EXCLUDED_SHARED_AI_FILES, [], 'ai 排除清单必须为空');
  assert.deepEqual(
    [...SHARED_FILES].sort(),
    [
      ...listSharedTopLevelFiles(),
      ...listSharedProtocolFiles(),
      ...listSharedHolidayFiles(),
      ...listSharedPricingFiles(),
      ...listSharedAiTopLevelFiles(),
    ].sort(),
    'src/shared 已纳入的 75 个 TS 必须与磁盘一致（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层）',
  );
  for (const rel of SHARED_FILES) {
    assert.ok(config.include.includes(rel), `${rel} 必须在 include 内`);
  }
  assert.equal(
    listSharedSourceFiles().length,
    SHARED_FILES.length + EXCLUDED_SHARED_AI_FILE_COUNT,
    'src/shared 源文件必须等于「已纳入 62 个 .ts + 排除 0 个 ai .js」= 62',
  );
  assert.equal(
    listSharedSourceFiles().filter((rel) => rel.endsWith('.js')).length,
    0,
    'src/shared 递归不得残留 .js（批次 3c 后 62/62 全部迁 .ts）',
  );
  assert.deepEqual(
    fs.readdirSync(path.join(ROOT, 'src/shared')).filter((name) => name.endsWith('.js')),
    [],
    'src/shared 顶层不得残留 .js（批次 2 已全部迁 .ts）',
  );
});

test('src/shared/ai 目录冻结：protocol 18 + holidays 4 + pricing 9 + 顶层 6 全部 .ts，递归 0 个 .js', () => {
  assertTsOnly(listSharedTopLevelFiles(), dirTopTs('src/shared'), 'src/shared 顶层');
  assert.deepEqual(
    listSharedProtocolFiles(),
    [...SHARED_PROTOCOL_FILES].sort(),
    'src/shared/ai/protocol 必须恰好 18 个 .ts 且全部在 include 内',
  );
  assertTsOnly(
    listSharedProtocolFiles(),
    dirTs('src/shared/ai/protocol'),
    'src/shared/ai/protocol',
  );
  assert.deepEqual(
    listSharedHolidayFiles(),
    [...SHARED_HOLIDAY_FILES].sort(),
    'src/shared/ai/holidays 必须恰好 4 个 .ts 且全部在 include 内',
  );
  assertTsOnly(listSharedHolidayFiles(), dirTs('src/shared/ai/holidays'), 'src/shared/ai/holidays');
  assert.deepEqual(
    listSharedPricingFiles(),
    [...SHARED_PRICING_FILES].sort(),
    'src/shared/ai/pricing 必须恰好 9 个 .ts 且全部在 include 内',
  );
  assertTsOnly(listSharedPricingFiles(), dirTs('src/shared/ai/pricing'), 'src/shared/ai/pricing');
  assert.deepEqual(
    listSharedAiTopLevelFiles(),
    [...SHARED_AI_TOP_LEVEL_FILES].sort(),
    'src/shared/ai 顶层必须恰好 9 个 .ts（含 attribution/attribution-codec/key-budget-state）',
  );
  assertTsOnly(listSharedAiTopLevelFiles(), dirTopTs('src/shared/ai'), 'src/shared/ai 顶层');
  assert.deepEqual(
    listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/')),
    [
      ...listSharedProtocolFiles(),
      ...listSharedHolidayFiles(),
      ...listSharedPricingFiles(),
      ...listSharedAiTopLevelFiles(),
    ].sort(),
    'src/shared/ai 文件必须等于 protocol 18 + holidays 4 + pricing 9 + 顶层 6',
  );
  assert.equal(
    listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/') && rel.endsWith('.js'))
      .length,
    0,
    'src/shared/ai 递归不得残留 .js',
  );
  assert.deepEqual(
    listSharedSourceFiles().filter(
      (rel) =>
        rel.startsWith('src/shared/ai/') &&
        !rel.startsWith('src/shared/ai/protocol/') &&
        !rel.startsWith('src/shared/ai/holidays/') &&
        !rel.startsWith('src/shared/ai/pricing/'),
    ),
    [...SHARED_AI_TOP_LEVEL_FILES].sort(),
    'src/shared/ai 顶层剩余文件必须与受检清单一致（8 个 .ts）',
  );
});

test('受检文件、本地声明与 src/types 骨架不含 @ts-ignore/@ts-nocheck/@ts-expect-error 与 any 压制', () => {
  for (const rel of [
    ...CHECKED_FILES,
    DECLARATION_FILE,
    VENDOR_DECLARATION_FILE,
    ...TYPE_SKELETON_FILES,
  ]) {
    const text = readText(rel);
    assert.doesNotMatch(text, /@ts-(?:nocheck|ignore|expect-error)/, `${rel} 不得使用 TS 压制指令`);
    assert.doesNotMatch(
      text,
      /@(?:type|param|returns|typedef)\s*\{[^}]*\bany\b/,
      `${rel} JSDoc 不得使用 any`,
    );
    assert.doesNotMatch(text, /:\s*any\b/, `${rel} 不得使用 any 类型`);
    if (rel.endsWith('.ts') && !rel.endsWith('.d.ts') && !rel.startsWith('src/types/')) {
      assert.doesNotMatch(
        text,
        /@(?:param|returns|type|typedef|property)\b/,
        `${rel} 迁移后的 TS 文件不得保留 JSDoc 类型标签`,
      );
    }
  }
});

test(`node:sqlite 本地声明：等价上游 ${DATABASE_SYNC}，并写明复核/移除条件`, () => {
  const text = readText(DECLARATION_FILE);
  assert.match(text, /declare module 'node:sqlite'/);
  assert.match(text, new RegExp(`export \\{ ${DATABASE_SYNC} as Database \\};`));
  assert.match(text, /复核条件/);
  assert.match(text, /移除条件/);
});

test('src/modules 迁移目录冻结：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 21 全部 .ts，b3b 130、b3c 52、b5a 10、b5b/mcp 递归 49、b6a 递归 25、ai-assistant 8（收口）、ai-tools 42（收口）、tvbox 17（收口）、vm-metrics 9（收口）、monitor-services 9/legado 6/notifications 5/monitor-hosts 5/rule-formats/proxy 各 1（10h 收口；mcp-server 兜底常量已于 2026-12-22 删除）个 .ts', () => {
  for (const dir of ['auth', 'settings', 'audit-detail', 'logs', 'profile', 'holidays', 'b4']) {
    assertTsOnly(listModuleSourceFiles(dir), dirTs(`src/modules/${dir}`), `src/modules/${dir}`);
  }
  // 批次 5b/5c/5d/5e/5f：b3b 已迁移文件与 notifications/subscriptions/aggregates/resources 递归 0 .js。
  assert.deepEqual(
    listB3bMigratedSourceFiles(),
    [...B3B_FILES].sort(),
    'b3b 144 个迁移文件必须与磁盘一致',
  );
  // 批次 5f：resources 递归 45/45 .ts、0 .js。
  assertB3bResourcesMigratedDirs();
  assertB3cMigratedDirs();
  assertB5aMigratedDirs();
  assertB5bMigratedDirs();
  assertB6aMigratedDirs();
  assertAiGatewayMigrationClosed();
  assertAiToolsAssistantMigrationState();
  assertBackupMigrationState();
  assertTvboxVmMigrationState();
  assertMonitorBatchMigrationState();
  assertTsOnly(
    listModuleSourceFiles('b3b/notifications'),
    dirTs('src/modules/b3b/notifications'),
    'src/modules/b3b/notifications',
  );
  assertTsOnly(
    listModuleSourceFiles('b3b/subscriptions'),
    dirTs('src/modules/b3b/subscriptions'),
    'src/modules/b3b/subscriptions',
  );
  assertB3bAggregateMigratedDirs();
  assert.equal(
    fs.readdirSync(path.join(ROOT, 'src/modules/b3b')).filter((name) => name.endsWith('.ts'))
      .length,
    8,
    'b3b 顶层必须恰为 8 个 .ts',
  );
  assert.deepEqual(
    listMigratedModuleSourceFiles().filter((rel) => rel.startsWith('__probe')),
    [],
    'modules 迁移目录不得残留探针文件',
  );
  assert.equal(
    listMigratedModuleSourceFiles().filter((rel) => rel.endsWith('.js')).length,
    0,
    'auth/settings/audit-detail/logs/profile/holidays/b4 递归不得残留 .js（批次 5a 后全 .ts）',
  );
  assert.equal(
    [
      ...listModuleSourceFiles('b3b/notifications'),
      ...listModuleSourceFiles('b3b/subscriptions'),
      ...listModuleSourceFiles('b3b/aggregates'),
    ].filter((rel) => rel.endsWith('.js')).length,
    0,
    'b3b notifications/subscriptions/aggregates/resources 递归不得残留 .js（批次 5f 后全 .ts）',
  );
});

// 批次 7f：20 个 infra/composition/entry .ts 全部在 --listFiles program 内。
function assertInfraCompositionEntryInProgram(repoFiles: string[]) {
  for (const rel of INFRA_COMPOSITION_ENTRY_FILES) {
    assert.ok(
      repoFiles.includes(rel),
      `${rel} 必须在受检范围内（infra/composition/entry 20/20 受检）`,
    );
  }
}

function listRepoFilesFromTsc(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => path.isAbsolute(line) && line.startsWith(`${ROOT}${path.sep}`))
    .map(normalize)
    .filter((rel) => !rel.startsWith('node_modules/'))
    .sort();
}

function assertIncluded(repoFiles: string[], files: string[]): void {
  for (const rel of files) {
    assert.ok(repoFiles.includes(rel), `${rel} 必须在受检范围内`);
  }
}

test('受检范围冻结：--listFiles = 893 受检 TS（根入口 server.ts + 75 shared + 21 platform + 652 modules + 122 http + 22 infra/composition/entry）+ 4 个 src/types 骨架 + 本地声明 + 0 个传递加载 JS = 899 项', () => {
  const result = runTsc(['-p', 'tsconfig.backend.json', '--noEmit', '--listFiles']);
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const repoFiles = listRepoFilesFromTsc(result.stdout);
  assert.deepEqual(
    repoFiles,
    [
      ...CHECKED_FILES,
      DECLARATION_FILE,
      VENDOR_DECLARATION_FILE,
      ...TYPE_SKELETON_FILES,
      ...TRANSITIVE_JS,
    ].sort(),
  );
  assert.equal(
    repoFiles.length,
    899,
    '受检范围必须恰为 899 项（893 受检 TS + 4 types + 2 声明 + 0 个传递加载 JS）',
  );
  // 批次 10k：allowJs:false 后 program 不得再载入任何传递 JS；0 传递清单必须为空。
  assert.equal(TRANSITIVE_JS.length, 0, '批次 10k 起传递加载 JS 必须为 0');
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, []);
  assert.deepEqual(EXCLUDED_SHARED_AI_FILES, [], 'ai 排除清单必须为空（0 个 ai .js）');
  assert.deepEqual(EXCLUDED_MODULE_FILES, [], 'modules 排除清单必须为空（0 个 modules .js）');
  assertIncluded(repoFiles, MODULES_FILES);
  assertIncluded(repoFiles, CONTRACTS_FILES);
  assertIncluded(repoFiles, ROUTES_FILES);
  assertIncluded(repoFiles, FASTIFY_TOP_FILES);
  assertInfraCompositionEntryInProgram(repoFiles);
  assertIncluded(repoFiles, SHARED_AI_TOP_LEVEL_FILES);
  assertIncluded(repoFiles, listSharedProtocolFiles());
  assertIncluded(repoFiles, listSharedHolidayFiles());
  assertIncluded(repoFiles, listSharedPricingFiles());
  assertIncluded(repoFiles, listPlatformSourceFiles());
  assertIncluded(repoFiles, listSharedTopLevelFiles());
});

test('typecheck:backend 可运行且声明所用配置', () => {
  const expected = readJson('package.json').devDependencies['@typescript/native'].split('@').at(-1);
  const result = spawnSync(process.execPath, ['scripts/typecheck-backend.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /typecheck:backend：/);
  assert.ok(output.includes(expected), `输出应含 package.json 声明的 TS 版本 ${expected}`);
  assert.match(output, /tsconfig\.backend\.json/);
  // 批次 8a：typecheck:test 入口可运行，且 tsconfig.test.json 的 program 覆盖磁盘全部
  // `test/*.test.ts`（文件级 exclude 会让该断言失败；运行期执行由 npm test 覆盖）。
  const testResult = spawnSync(process.execPath, ['scripts/typecheck-test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(testResult.status, 0, `${testResult.stderr}${testResult.stdout}`);
  const testOutput = `${testResult.stdout}${testResult.stderr}`;
  assert.match(testOutput, /typecheck:test：/);
  assert.match(testOutput, /tsconfig\.test\.json/);
  const listFiles = spawnSync(TSC, ['-p', 'tsconfig.test.json', '--noEmit', '--listFiles'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(listFiles.status, 0, listFiles.stderr);
  const listed = new Set(
    listFiles.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => path.resolve(line)),
  );
  const diskEntries = fs
    .readdirSync(path.join(ROOT, 'test'), { recursive: true })
    .map((name) => String(name))
    .sort();
  const diskTs = diskEntries.filter((name) => name.endsWith('.ts'));
  assert.ok(diskTs.length > 0);
  // 536 + 1（4.30 体检批 1 plugin-host-update-cache-clear）+ 5（批 2：pat-purge / resource-kind-mapping /
  // b6a-expiry-pushdown-equivalence / b1-messages-model-fallback / plugin-host-api-auth-rate）
  // + 5（批 3：infra-bounded-log-queue / w1-2-real-entry-shutdown / helpers/access-log-flush /
  // w1-3-list-pushdown / w1-3-subscription-list）+ 1（Safari CSP 修复：plugin-host-ui-csp）+ 1（A27：mcp-sse-http-stream）= 549 + 2（订阅节点测速：speedtest-probe、speedtest-security）= 552。
  if (!PUBLIC_TREE) assert.equal(diskTs.length, dirTs('test'));
  const listedTestTs = [...listed].filter(
    (file) => file.startsWith(path.join(ROOT, 'test') + path.sep) && file.endsWith('.ts'),
  );
  assert.equal(listedTestTs.length, diskTs.length, 'test/**/*.ts program 必须覆盖磁盘文件');
  assert.deepEqual(
    diskEntries.filter((name) => /\.(js|mjs)$/.test(name)),
    [],
    'test/** 不得残留 .js/.mjs',
  );
  const missing = diskTs.filter((name) => !listed.has(path.join(ROOT, 'test', name)));
  assert.deepEqual(missing, [], 'tsconfig.test.json program 缺少 test/**/*.ts');
});

test('本地声明不可省略：仅 @types/node 时 Database 解析失败，加入声明后通过', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sqlite-decl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = path.join(dir, 'probe.js');
  fs.writeFileSync(
    probe,
    [
      "import { Database } from 'node:sqlite';",
      "const memory = new Database(':memory:');",
      "memory.exec('CREATE TABLE probe (value INTEGER)');",
      "memory.prepare('INSERT INTO probe (value) VALUES (?)').run(1);",
      "memory.prepare('SELECT value FROM probe').get();",
      "memory.prepare('SELECT value FROM probe').all();",
      'memory.close();',
    ].join('\n'),
  );
  const compilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    strict: false,
    noImplicitAny: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    types: ['node'],
    typeRoots: [path.join(ROOT, 'node_modules', '@types')],
  };
  const writeConfig = (name: string, files: string[]) => {
    const configPath = path.join(dir, name);
    fs.writeFileSync(configPath, JSON.stringify({ compilerOptions, files }, null, 2));
    return configPath;
  };
  const withoutDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-without.json', [probe]),
    '--noEmit',
  ]);
  assert.notEqual(withoutDeclaration.status, 0, '缺少本地声明时类型检查必须失败');
  assert.match(
    `${withoutDeclaration.stdout}${withoutDeclaration.stderr}`,
    /has no exported member 'Database'/,
  );
  const withDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-with.json', [path.join(ROOT, DECLARATION_FILE), probe]),
    '--noEmit',
  ]);
  assert.equal(withDeclaration.status, 0, `${withDeclaration.stderr}${withDeclaration.stdout}`);
});

test('checkJs:false 反证：TS 依赖的未迁移 JS 有隐式 any 也不报错；checkJs:true 时报错', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-checkjs-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dep = path.join(dir, 'dep.js');
  fs.writeFileSync(dep, 'export function addOne(value) {\n  return value + 1;\n}\n');
  const main = path.join(dir, 'main.ts');
  // 说明符用变量拼接：避免 b7 的「相对 import 目标必须存在」静态扫描把本测试的
  // 临时夹具字符串误判为仓库内 import（夹具只在临时目录生成、用后删除）。
  const depSpecifier = `.${path.sep}dep.js`;
  fs.writeFileSync(main, `import { addOne } from '${depSpecifier}';\nconsole.log(addOne(1));\n`);
  const baseOptions = {
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
    strict: false,
    noImplicitAny: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    types: [] as string[],
  };
  const writeConfig = (name: string, checkJs: boolean) => {
    const configPath = path.join(dir, name);
    fs.writeFileSync(
      configPath,
      JSON.stringify({ compilerOptions: { ...baseOptions, checkJs }, files: [main] }, null, 2),
    );
    return configPath;
  };
  // 批次 4b 口径：只查 TS，传递 JS 的隐式 any 不进入 typecheck。
  const off = runTsc(['-p', writeConfig('tsconfig-off.json', false), '--noEmit']);
  assert.equal(off.status, 0, `${off.stderr}${off.stdout}`);
  // 反证：同一输入若 checkJs:true 必须报隐式 any，证明上面的 0 error 来自 checkJs:false。
  const on = runTsc(['-p', writeConfig('tsconfig-on.json', true), '--noEmit']);
  assert.notEqual(on.status, 0, 'checkJs:true 时传递 JS 的隐式 any 必须报错');
  assert.match(`${on.stdout}${on.stderr}`, /implicitly has an 'any' type/);
});
