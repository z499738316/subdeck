/**
 * S6-7c 长函数清零静态守护（AC-01/AC-03/AC-07，原 S6-6c/7b/7c 合并）。
 *
 * - 用 `git ls-files -z`（与 check:size 同源）枚举全仓
 *   `.js/.mjs/.cjs/.ts/.tsx`，全量 `parseFunctions`：>60 = 0、解析失败 0、>190 = 0；
 * - 读 `scripts/check-size.ts` 源码，锁定 `FUNCTION_MAX = 60`、`RENDER_MAX = 60`、
 *   `FUNCTION_CAPS.tooling = { functionCap: 60, renderCap: 60 }`（S6-7c 收紧）；
 * - 负向自证通过导出的纯判定入口 `findLongFunctions` 在内存构造 61 行样本；
 * - 保留原 6c/7b 的具名函数与组件导出抽样守卫（防改写丢功能）；
 * - 本测试自身函数 ≤60。
 *
 * 只读源码，不联网、不写仓库 data/、无全局副作用、不 spawn 服务；git 枚举失败时
 * `execFileSync` 抛错 → 用例失败（不静默跳过），因此须在仓库内运行。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseFunctions } from '../scripts/lib/function-size.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO_FILE_RE = /\.(js|mjs|cjs|ts|tsx)$/;
const MAX_FUNCTION_LINES = 60;
const MAX_ABSOLUTE_LINES = 190;
const MAX_RENDER_LINES = 60;

const REFACTORED_FILES = [
  'src/shared/opml.ts',
  'src/modules/rule-formats/service.ts',
  'src/modules/proxy/service.ts',
];

const REQUIRED_FUNCTIONS: Record<string, string[]> = {
  'src/shared/opml.ts': ['normalizeOpmlContent', 'renderOpmlXml'],
  'src/modules/rule-formats/service.ts': ['renderAdGuard', 'parseRuleSource'],
  'src/modules/proxy/service.ts': ['analyzeProxyRules'],
};

// 五组抽样：每个文件至少保留这些公共导出（组件名/typeof 冻结，见 03 §AC-04）。
const REQUIRED_EXPORTS: Record<string, string[]> = {
  'web/src/pages/resources/list/resource-card.tsx': ['ResourceCard'],
  'web/src/pages/resources/editor/resource-settings-dialog.tsx': ['ResourceSettingsDialog'],
  'web/src/pages/aggregates/aggregate-editor-dialog.tsx': ['AggregateEditorDialog'],
  'web/src/pages/aggregates/aggregate-card.tsx': ['AggregateCard'],
  'web/src/components/common/copy-button.tsx': ['CopyButton', 'ProtectedCopyButton'],
  'web/src/components/common/secret-field.tsx': ['SecretField'],
  'web/src/components/mcp/token-dialog.tsx': ['McpTokenDialog'],
  'web/src/pages/mcp/servers/server-cards.tsx': ['McpServerCard', 'BuiltinServerCard'],
  'web/src/pages/monitor/services/monitor-heartbeat.tsx': ['MonitorHeartbeat'],
  'web/src/pages/settings/appearance/password-panel.tsx': ['PasswordPanel'],
  'web/src/pages/login/login-forms.tsx': ['LoginPanel', 'LoginForm', 'SetupForm'],
};

type FunctionRecord = { name: string; key: string; length: number };
type ScanRecord = { file: string; error: string | null; functions: FunctionRecord[] };

// R-08/§0.7 口径：git ls-files 枚举受版本控制的源码（与 check:size 同源）。
// 同时并入 untracked（check-size --all 同样计入），工作区已删除但仍在索引里的文件
// 跳过，避免前端批量删除时 ENOENT；git 不可用/命令失败时 execFileSync 抛错 →
// 用例失败，不静默跳过。
function listRepoFiles() {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  const untracked = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return [...new Set(`${tracked}\0${untracked}`.split('\0'))]
    .filter((rel) => rel && REPO_FILE_RE.test(rel))
    .map((rel) => path.join(ROOT, rel))
    .filter((file) => fs.existsSync(file))
    .sort();
}

function scanSourceFile(file: string): ScanRecord {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const result = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
  if (!result.ok) return { file: rel, error: result.error, functions: [] };
  return { file: rel, error: null, functions: result.functions };
}

// 与 scripts/check-size.ts#isRenderFunction 同口径：名字以 render 开头，或 .tsx 中大驼峰。
function isRenderLike(rel: string, name: string) {
  if (name.startsWith('render')) return true;
  return rel.endsWith('.tsx') && /^[A-Z]/.test(name);
}

function listScannedTs(dir: string, recursive = false) {
  const prefix = path.relative(ROOT, dir).split(path.sep).join('/');
  return fs
    .readdirSync(dir, { recursive })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts') && !path.basename(rel).startsWith('__probe'))
    .sort()
    .map((rel) => `${prefix}/${rel}`);
}

function assertScannedRange(scanned: Set<string>, dir: string, expected: number, label: string) {
  const listed = listScannedTs(dir, true);
  assert.equal(listed.length, expected, `${label} .ts 计数必须与结构基线一致`);
  for (const rel of listed) assert.ok(scanned.has(rel), `${rel} 必须进入全仓扫描集合`);
}

function assertScannedCollections(scanned: Set<string>) {
  const rootTs = dirTopTs('src');
  const rootListed = listScannedTs(path.join(ROOT, 'src'), false);
  assert.equal(rootListed.length, rootTs, 'src 顶层 .ts 计数必须与结构基线一致');
  for (const rel of rootListed) assert.ok(scanned.has(rel), `${rel} 必须进入全仓扫描集合`);
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/http/fastify/contracts'),
    dirTs('src/http/fastify/contracts'),
    'src/http/fastify/contracts',
  );
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/http/fastify/routes'),
    dirTs('src/http/fastify/routes'),
    'src/http/fastify/routes',
  );
  assertScannedRange(scanned, path.join(ROOT, 'src/infra'), dirTs('src/infra'), 'src/infra');
  assertScannedRange(
    scanned,
    path.join(ROOT, 'src/composition'),
    dirTs('src/composition'),
    'src/composition',
  );
  assertScannedRange(scanned, path.join(ROOT, 'src/entry'), dirTs('src/entry'), 'src/entry');
}

function listExportedNames(source: string) {
  const names = new Set();
  const declaration = /^export (?:async )?(?:function|const|class|interface|type|enum) (\w+)/gm;
  for (const match of source.matchAll(declaration)) names.add(match[1]);
  const named = /^export \{([^}]*)\}/gm;
  for (const match of source.matchAll(named)) {
    for (const part of match[1].split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop();
      if (name) names.add(name.trim());
    }
  }
  return names;
}

/**
 * 纯判定入口：接受 [{file, error, functions:[{name, key, length}]}]，返回违规清单。
 * 供测试与 /tmp 负向自证复用，不读取文件、不产生副作用。
 */
export function findLongFunctions(records: ScanRecord[], maxLines = MAX_FUNCTION_LINES) {
  const violations = [];
  for (const record of records) {
    if (record.error) {
      violations.push(`${record.file}: 解析失败（${record.error}）`);
      continue;
    }
    for (const fn of record.functions || []) {
      const cap =
        maxLines === MAX_FUNCTION_LINES && isRenderLike(record.file, fn.name)
          ? MAX_RENDER_LINES
          : maxLines;
      if (fn.length > cap) {
        const label = fn.name || fn.key || '(anonymous)';
        violations.push(`${record.file}: ${label} ${fn.length} > ${cap}`);
      }
    }
  }
  return violations;
}

function scanRepoRecords() {
  return listRepoFiles().map((file) => scanSourceFile(file));
}

function readCheckSizeSource() {
  return fs.readFileSync(path.join(ROOT, 'scripts', 'check-size.ts'), 'utf8');
}

test('全仓 >60 行函数为 0，解析失败 0，>190 仍 0（AC-01/AC-07）', () => {
  const records = scanRepoRecords();
  assert.ok(records.length >= 1663, `全仓扫描结果过少：${records.length}`);
  assertScannedCollections(new Set(records.map((record) => record.file)));
  assert.deepEqual(findLongFunctions(records), []);
  assert.deepEqual(findLongFunctions(records, MAX_ABSOLUTE_LINES), []);
});

test('阈值常量：FUNCTION_MAX / RENDER_MAX / tooling 均为 60（AC-03/AC-07）', () => {
  const source = readCheckSizeSource();
  assert.match(source, /const FUNCTION_MAX = 60;/);
  assert.match(source, /const RENDER_MAX = 60;/);
  assert.match(source, /export function isRenderFunction\(/);
  assert.match(source, /name\.startsWith\('render'\)/);
  assert.match(source, /tooling: \{ functionCap: 60, renderCap: 60 \}/);
  assert.match(source, /S6-7c/);
  // 反向守护：阈值不得回到旧值（用拼接避免把旧阈值写成本文件的第二个事实源）。
  const staleCap = ['RENDER_MAX', '=', '80'].join(' ');
  assert.ok(!source.includes(staleCap), 'RENDER_MAX 不得回到旧阈值');
  const staleTooling = ['functionCap', '90'].join(': ');
  assert.ok(!source.includes(staleTooling), 'tooling 函数上限不得回到旧阈值');
});

test('负向样本：61 行判违规、60 行通过（AC-07）', () => {
  const record = (length: number): ScanRecord => ({
    file: 'test/synthetic-guard.test.js',
    error: null,
    functions: [{ name: 'demoCase', key: 'demoCase#0', length }],
  });
  const violations = findLongFunctions([record(MAX_FUNCTION_LINES + 1)]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /demoCase 61 > 60/);
  assert.deepEqual(findLongFunctions([record(MAX_FUNCTION_LINES)]), []);
  const renderRecord = (name: string): ScanRecord => ({
    file: 'web/src/components/demo/panel.tsx',
    error: null,
    functions: [{ name, key: `${name}#0`, length: MAX_RENDER_LINES + 1 }],
  });
  for (const name of ['Panel', 'renderPanel', 'buildOptions']) {
    const renderViolations = findLongFunctions([renderRecord(name)]);
    assert.equal(renderViolations.length, 1);
    assert.match(renderViolations[0], new RegExp(`${name} 61 > 60`));
  }
  const boundary: ScanRecord[] = [
    {
      file: 'web/src/components/demo/panel.tsx',
      error: null,
      functions: [
        { name: 'Panel', key: 'Panel#0', length: 60 },
        { name: 'renderPanel', key: 'renderPanel#0', length: 60 },
        { name: 'buildOptions', key: 'buildOptions#0', length: 60 },
      ],
    },
  ];
  assert.deepEqual(findLongFunctions(boundary), []);
  const failed: ScanRecord[] = [{ file: 'test/broken.test.js', error: 'boom', functions: [] }];
  assert.match(findLongFunctions(failed)[0], /解析失败/);
});

test('3 个改造文件所有函数 ≤60 且 6 个具名原函数仍在（原 6c 守卫）', () => {
  for (const rel of REFACTORED_FILES) {
    const record = scanSourceFile(path.join(ROOT, rel));
    assert.equal(record.error, null, `${rel} 解析失败：${record.error}`);
    assert.deepEqual(findLongFunctions([record]), [], rel);
  }
  for (const [rel, names] of Object.entries(REQUIRED_FUNCTIONS)) {
    const present = new Set(scanSourceFile(path.join(ROOT, rel)).functions.map((fn) => fn.name));
    for (const name of names) assert.ok(present.has(name), `${rel} 缺少函数 ${name}`);
  }
});

test('五组关键组件导出仍在（每组 ≥2，原 7b 守卫）', () => {
  const byFile = new Map();
  for (const rel of Object.keys(REQUIRED_EXPORTS)) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    byFile.set(rel, listExportedNames(source));
  }
  const groups = {
    resources: ['web/src/pages/resources/'],
    aggregates: ['web/src/pages/aggregates/'],
    components: ['web/src/components/'],
    settingsMcpServices: [
      'web/src/pages/settings/',
      'web/src/pages/mcp/',
      'web/src/pages/monitor/services/',
    ],
    aiLogsLoginApp: ['web/src/pages/login/'],
  };
  for (const [group, prefixes] of Object.entries(groups)) {
    const files = Object.keys(REQUIRED_EXPORTS).filter((rel) =>
      prefixes.some((prefix) => rel.startsWith(prefix)),
    );
    const count = files.reduce((sum, rel) => sum + REQUIRED_EXPORTS[rel].length, 0);
    assert.ok(count >= 2, `${group} 抽样导出少于 2 个`);
    for (const rel of files) {
      for (const name of REQUIRED_EXPORTS[rel]) {
        assert.ok(byFile.get(rel).has(name), `${rel} 缺少导出 ${name}`);
      }
    }
  }
});

test('本测试文件自身函数 ≤60（AC-07）', () => {
  const record = scanSourceFile(path.join(ROOT, 'test', 'function-size-s6-7c.test.ts'));
  assert.equal(record.error, null, `测试文件解析失败：${record.error}`);
  assert.deepEqual(findLongFunctions([record]), []);
});
