/**
 * S6-7b web 长函数清零静态守护（AC-01/AC-02/AC-07）。
 *
 * - 用 `git ls-files -z web`（与 check:size 同源，S6-7b-request §4 冻结命令）
 *   枚举 `web/**\/*.{js,mjs,cjs,ts,tsx}`，全量 `parseFunctions`：>60 = 0、解析失败 0、
 *   >190 = 0；render 类上限 60（S6-7b 起与单函数统一取严）；
 * - 读 `scripts/check-size.js` 源码，锁定 `FUNCTION_MAX = 60`、`RENDER_MAX = 60`、
 *   `isRenderFunction` 保留；`FUNCTION_CAPS.tooling` 自 S6-7c 起统一收紧为 60
 *   （不误收紧也不放宽，见 7c 守护测试）；
 * - 抽样五组关键组件导出仍在（每组 ≥2 个）；
 * - 本测试自身函数 ≤60。
 *
 * 只读源码，不联网、不写仓库 data/、无全局副作用、不 spawn 服务；负向自证通过导出的
 * 纯判定入口 `findWebViolations` 在内存中构造 61 行样本，不向仓库写入合成文件。
 * git 枚举失败时 `execFileSync` 抛错 → 用例失败（不静默跳过），因此须在仓库内运行。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseFunctions } from '../scripts/lib/function-size.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB_FILE_RE = /\.(js|mjs|cjs|ts|tsx)$/;
const MAX_FUNCTION_LINES = 60;
const MAX_RENDER_LINES = 60;

type FunctionRecord = { name: string; key: string; length: number };
type ScanRecord = { file: string; error: string | null; functions: FunctionRecord[] };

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
  'web/src/pages/ai/ai-action-card.tsx': ['AiActionCard'],
};

// 与 scripts/check-size.js#isRenderFunction 同口径：名字以 render 开头，或 .tsx 中大驼峰。
function isRenderLike(rel: string, name: string) {
  if (name.startsWith('render')) return true;
  return rel.endsWith('.tsx') && /^[A-Z]/.test(name);
}

function listWebFiles() {
  // 与 scripts/check-size.js 同源：tracked + untracked；工作区已删除但仍在索引里的
  // 文件（前端重写会批量删旧组件）不参与扫描，避免 ENOENT。
  const tracked = execFileSync('git', ['ls-files', '-z', 'web'], { cwd: ROOT, encoding: 'utf8' });
  const untracked = execFileSync(
    'git',
    ['ls-files', '-z', '--others', '--exclude-standard', 'web'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  return [...new Set(`${tracked}\0${untracked}`.split('\0'))]
    .filter((rel) => rel && WEB_FILE_RE.test(rel))
    .map((rel) => path.join(ROOT, rel))
    .filter((file) => fs.existsSync(file))
    .sort();
}

function scanWebFile(file: string): ScanRecord {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const result = parseFunctions(fs.readFileSync(file, 'utf8'), rel);
  if (!result.ok) return { file: rel, error: result.error, functions: [] };
  return { file: rel, error: null, functions: result.functions };
}

/**
 * 纯判定入口：接受 [{file, error, functions:[{name, key, length}]}]，返回违规清单。
 * 供测试与 /tmp 负向自证复用（只做内存计算，不读文件、不产生副作用）。
 */
export function findWebViolations(records: ScanRecord[]) {
  const violations = [];
  for (const record of records) {
    if (record.error) {
      violations.push(`${record.file}: 解析失败（${record.error}）`);
      continue;
    }
    for (const fn of record.functions || []) {
      const cap = isRenderLike(record.file, fn.name) ? MAX_RENDER_LINES : MAX_FUNCTION_LINES;
      if (fn.length > cap) {
        const label = fn.name || fn.key || '(anonymous)';
        violations.push(`${record.file}: ${label} ${fn.length} > ${cap}`);
      }
    }
  }
  return violations;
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

test('web 全域 >60 行函数为 0，解析失败 0，>190 仍 0（AC-01/AC-07）', () => {
  const records = listWebFiles().map((file) => scanWebFile(file));
  assert.ok(records.length > 500, `web 扫描结果过少：${records.length}`);
  assert.deepEqual(findWebViolations(records), []);
  const big = records
    .filter((record) => record.error === null)
    .flatMap((record) => record.functions.filter((fn) => fn.length > 190))
    .map((fn) => `${fn.key} ${fn.length}`);
  assert.deepEqual(big, []);
});

test('render 上限为 60，tooling 已收紧为 60（AC-02/AC-03）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/check-size.js'), 'utf8');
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

test('负向样本：61 行 render/组件/helper 判违规，60 行不违规（AC-02/AC-07）', () => {
  const record = (name: string): ScanRecord => ({
    file: 'web/src/components/demo/panel.tsx',
    error: null,
    functions: [{ name, key: `${name}#0`, length: MAX_RENDER_LINES + 1 }],
  });
  for (const name of ['Panel', 'renderPanel', 'buildOptions']) {
    const violations = findWebViolations([record(name)]);
    assert.equal(violations.length, 1);
    assert.match(violations[0], new RegExp(`${name} 61 > 60`));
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
  assert.deepEqual(findWebViolations(boundary), []);
  const failed: ScanRecord[] = [{ file: 'web/src/demo.tsx', error: 'boom', functions: [] }];
  assert.match(findWebViolations(failed)[0], /解析失败/);
});

test('五组关键组件导出仍在（每组 ≥2，AC-04）', () => {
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
    aiLogsLoginApp: ['web/src/pages/ai/', 'web/src/pages/login/'],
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
  const record = scanWebFile(path.join(ROOT, 'test', 'function-size-s6-7b.test.ts'));
  assert.equal(record.error, null, `测试文件解析失败：${record.error}`);
  assert.deepEqual(findWebViolations([record]), []);
});
