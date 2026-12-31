import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DISABLE_SCAN_ROOTS,
  JSX_A11Y_EXCEPTION_RULES,
  PROTECTED_RULES,
  findDisableViolations,
  formatDisableReport,
  judgeDirective,
  scanDisableComments,
} from '../scripts/lib/disable-comments.ts';
import { listSourceFiles } from '../scripts/lib/import-cycles.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const repoRoot = path.join(import.meta.dirname, '..');

// 每项：[说明, 注释文本, 原因中应出现的片段]。
const BLOCKED_CASES = [
  ['整体关闭（理由不能豁免）', '/* eslint-disable -- 临时排查 */', '未写规则名'],
  ['next-line 不写规则名', '// eslint-disable-next-line', '未写规则名'],
  ['块注释 line 不写规则名', '/* eslint-disable-line */', '未写规则名'],
  ['规则名成对双引号', '// eslint-disable-next-line "no-console"', 'no-console'],
  [
    '规则名成对单引号',
    "// eslint-disable-next-line 'max-statements-per-line'",
    'max-statements-per-line',
  ],
  ['理由分隔符三个短横', '// eslint-disable-next-line no-console --- 理由', 'no-console'],
  ['理由分隔符四个短横', '// eslint-disable-next-line no-console ---- 理由', 'no-console'],
  [
    '其它 jsx-a11y 规则',
    '// eslint-disable-next-line jsx-a11y/click-events-have-key-events -- 理由',
    'jsx-a11y/click-events-have-key-events',
  ],
  ['例外规则用 -line 形式', '// eslint-disable-line jsx-a11y/no-autofocus -- 理由', 'no-autofocus'],
  ['例外规则整文件关闭', '/* eslint-disable jsx-a11y/no-autofocus */', 'no-autofocus'],
  ['例外规则无理由', '// eslint-disable-next-line jsx-a11y/no-autofocus', 'no-autofocus'],
  ['例外规则空理由', '// eslint-disable-next-line jsx-a11y/no-autofocus -- ', 'no-autofocus'],
  [
    '例外与其它 jsx-a11y 混写',
    '// eslint-disable-next-line jsx-a11y/no-autofocus, jsx-a11y/anchor-is-valid -- 理由',
    'jsx-a11y/anchor-is-valid',
  ],
  [
    '例外与 no-console 混写',
    '// eslint-disable-next-line jsx-a11y/no-autofocus, no-console -- 理由',
    'no-console',
  ],
  ['块注释整体关闭', '/* eslint-disable */', '未写规则名'],
  ['块注释整体关闭（带规则名）', '/* eslint-disable no-console */', 'no-console'],
  [
    'JSX 块注释 next-line 例外无理由',
    '{/* eslint-disable-next-line jsx-a11y/media-has-caption */}',
    'media-has-caption',
  ],
  ['行内配置受保护规则', '/* eslint no-console: 0 */', 'no-console'],
  ['行内配置带引号', '/* eslint "no-console": "warn" */', 'no-console'],
  [
    '行内配置多规则',
    '/* eslint no-console: 0, jsx-a11y/no-autofocus: off */',
    'jsx-a11y/no-autofocus',
  ],
  [
    '行内配置数组值',
    '/* eslint jsx-a11y/click-events-have-key-events: ["error"] */',
    'jsx-a11y/click-events-have-key-events',
  ],
  ['行内配置单引号规则名', "/* eslint 'jsx-a11y/no-autofocus': 0 */", 'jsx-a11y/no-autofocus'],
  ['行内配置 Unicode 转义规则名', '/* eslint "no\\u002Dconsole": "off" */', 'no-console'],
  [
    '行内配置 Unicode 转义 jsx-a11y 规则名',
    '/* eslint "jsx-a11y\\u002Fno-autofocus": "off" */',
    'jsx-a11y/no-autofocus',
  ],
  ['jsx-a11y 通配写法', '// eslint-disable-next-line jsx-a11y/* -- 理由', 'jsx-a11y/*'],
  [
    '行内配置 jsx-a11y 例外规则',
    '/* eslint jsx-a11y/no-noninteractive-tabindex: 0 */',
    'no-noninteractive-tabindex',
  ],
];

// 每项：[说明, 注释文本]；放行侧说明中标注 ESLint 语义。
const ALLOWED_CASES = [
  [
    'no-autofocus 例外 next-line + 理由',
    '// eslint-disable-next-line jsx-a11y/no-autofocus -- 有意初始焦点',
  ],
  [
    'media-has-caption 例外 JSX 块注释',
    '{/* eslint-disable-next-line jsx-a11y/media-has-caption -- TTS 试听无字幕源 */}',
  ],
  [
    'no-noninteractive-tabindex 例外 next-line + 理由',
    '// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 可滚动区域键盘可达',
  ],
  [
    '多个例外规则混写',
    '// eslint-disable-next-line jsx-a11y/no-autofocus, jsx-a11y/media-has-caption -- 同一处焦点与音频',
  ],
  ['非保护规则带理由 next-line', '// eslint-disable-next-line no-control-regex -- 控制字符过滤'],
  ['非保护规则同行 disable', '/^[\\x00-\\x1f]/.test(s); // eslint-disable-line no-control-regex'],
  ['react-hooks 规则 disable', '// eslint-disable-next-line react-hooks/exhaustive-deps'],
  ['非保护规则整文件 disable', '/* eslint-disable no-control-regex -- 有意过滤控制字符 */'],
  ['eslint-enable 不是 disable', '/* eslint-enable no-console */'],
  ['eslint-enable jsx-a11y 不是 disable', '/* eslint-enable jsx-a11y/no-autofocus */'],
  ['非保护行内配置', '/* eslint no-unused-vars: off */'],
  ['大小写变体 no-console（ESLint 不生效）', '// eslint-disable-next-line No-Console'],
  [
    '大小写变体 jsx-a11y（ESLint 不生效）',
    '// eslint-disable-next-line JSX-A11Y/click-events-have-key-events -- 理由',
  ],
  ['JSDoc 说明文本不是指令', '/** eslint 相关说明，不是指令 */'],
];

function write(dir: string, rel: string, content: string) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('扫描范围与保护集：src + web/src，保护两条核心规则与全部 jsx-a11y/*', () => {
  assert.deepEqual(DISABLE_SCAN_ROOTS, ['src', 'web/src']);
  assert.deepEqual([...PROTECTED_RULES].sort(), ['max-statements-per-line', 'no-console']);
  assert.deepEqual([...JSX_A11Y_EXCEPTION_RULES].sort(), [
    'jsx-a11y/media-has-caption',
    'jsx-a11y/no-autofocus',
    'jsx-a11y/no-noninteractive-tabindex',
  ]);
});

test('拦截侧：整体关闭、引号规则名、多短横理由、jsx-a11y 与非 next-line 例外一律拦', () => {
  for (const [label, text, expected] of BLOCKED_CASES) {
    const findings = scanDisableComments(`${text}\n`);
    assert.equal(findings.length, 1, `${label}：${text}`);
    assert.equal(findings[0].line, 1, label);
    assert.ok(findings[0].reason.includes(expected), `${label}：${findings[0].reason}`);
  }
});

test('放行侧：3 类例外 next-line + 理由、非保护规则 disable、enable 与大小写变体', () => {
  for (const [label, text] of ALLOWED_CASES) {
    assert.deepEqual(scanDisableComments(`${text}\n`), [], label);
  }
});

test('报行号并按行升序，行注释、块注释与 JSX 块注释都算', () => {
  const source = [
    'const a = 1;',
    '// eslint-disable-next-line "no-console"',
    '/* eslint jsx-a11y/click-events-have-key-events: off */',
    '',
    '{/* eslint-disable-next-line jsx-a11y/media-has-caption */}',
  ].join('\n');
  assert.deepEqual(
    scanDisableComments(source).map((item) => item.line),
    [2, 3, 5],
  );
});

function directiveMessage(directive: string, body: string): string {
  const message = judgeDirective(directive, body);
  assert.ok(message, `judgeDirective(${directive}, ${body}) 必须返回消息`);
  return message;
}

test('judgeDirective 与扫描器同口径：多短横理由、成对引号、例外仅 next-line + 非空理由', () => {
  assert.match(directiveMessage('eslint-disable', ' '), /未写规则名/);
  assert.match(directiveMessage('eslint-disable-next-line', ' "no-console"'), /no-console/);
  assert.match(directiveMessage('eslint-disable-next-line', ' no-console --- 理由'), /no-console/);
  assert.equal(judgeDirective('eslint-disable-next-line', ' jsx-a11y/no-autofocus -- 理由'), null);
  assert.match(
    directiveMessage('eslint-disable-next-line', ' jsx-a11y/no-autofocus'),
    /no-autofocus/,
  );
  assert.notEqual(judgeDirective('eslint-disable-line', ' jsx-a11y/no-autofocus -- 理由'), null);
  assert.equal(judgeDirective('eslint', ' no-unused-vars: off'), null);
  assert.match(
    directiveMessage('eslint', ' "jsx-a11y/no-autofocus": "off"'),
    /jsx-a11y\/no-autofocus/,
  );
});

test('扫描范围：src 与 web/src 五种扩展名全扫，已跟踪与未跟踪文件都算，test/e2e 不扫', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-disable-scan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'disable@test.invalid']);
  git(dir, ['config', 'user.name', 'disable']);
  write(
    dir,
    'src/tracked.js',
    'const a = 1;\n// eslint-disable-next-line no-console\nconsole.log(a);\n',
  );
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  write(dir, 'src/b.mjs', '// eslint-disable-next-line "no-console"\n');
  write(dir, 'src/nested/c.cjs', '/* eslint-disable max-statements-per-line */\n');
  write(dir, 'web/src/d.ts', '// eslint-disable-next-line no-console\n');
  write(
    dir,
    'web/src/e.tsx',
    'export const x = 1;\n{/* eslint-disable-next-line jsx-a11y/media-has-caption */}\n',
  );
  write(
    dir,
    'web/src/nested/f.tsx',
    '// eslint-disable-line jsx-a11y/click-events-have-key-events -- 理由\n',
  );
  write(dir, 'web/src/clean.tsx', 'export const ok = 1;\n');
  write(dir, 'test/skip.test.js', '// eslint-disable-next-line no-console\n');
  write(dir, 'e2e/skip.spec.ts', '// eslint-disable-next-line no-console\n');

  const result = findDisableViolations(dir);
  assert.equal(result.fileCount, 7);
  assert.deepEqual(
    result.violations.map((item) => `${item.rel}:${item.line}`),
    [
      'src/b.mjs:1',
      'src/nested/c.cjs:1',
      'src/tracked.js:2',
      'web/src/d.ts:1',
      'web/src/e.tsx:2',
      'web/src/nested/f.tsx:1',
    ],
  );
  const report = formatDisableReport(result);
  assert.equal(report.ok, false);
  assert.match(report.text, /禁用注释检查未通过/);
  for (const item of result.violations) {
    assert.ok(report.text.includes(`${item.rel}:${item.line}`), item.rel);
  }
  assert.match(report.text, /src\/tracked\.js:2 .*no-console/);
});

test('扫描范围可显式收窄：只传 src 时不扫 web/src', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-disable-roots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  write(dir, 'src/a.js', '// eslint-disable-next-line no-console\n');
  write(dir, 'web/src/b.tsx', '// eslint-disable-next-line no-console\n');
  const srcOnly = findDisableViolations(dir, ['src']);
  assert.equal(srcOnly.fileCount, 1);
  assert.deepEqual(
    srcOnly.violations.map((item) => item.rel),
    ['src/a.js'],
  );
});

function assertContractsScanned(scanned: Set<string>) {
  // 批次 7a/7b：contracts 50 个 .ts 必须进入禁用注释扫描集合（不计入 modules 339）。
  const contractFiles = [];
  for (const name of fs
    .readdirSync(path.join(repoRoot, 'src/http/fastify/contracts'))
    .filter((entry) => entry.endsWith('.ts') && !entry.startsWith('__probe'))
    .sort()) {
    const rel = `src/http/fastify/contracts/${name}`;
    contractFiles.push(rel);
    assert.ok(scanned.has(rel), `${rel} 必须进入禁用注释扫描集合`);
  }
  assert.equal(
    contractFiles.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个；L1 plugins-contracts 已于 4.26.0 移除）',
  );
}

function assertFastifyTopScanned(scanned: Set<string>) {
  // 批次 7e：fastify 顶层 22 个 .ts 必须进入禁用注释扫描集合（不计入 modules 339）。
  const topFiles = [];
  for (const name of fs
    .readdirSync(path.join(repoRoot, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort()) {
    const rel = `src/http/fastify/${name}`;
    topFiles.push(rel);
    assert.ok(scanned.has(rel), `${rel} 必须进入禁用注释扫描集合`);
  }
  assert.equal(
    topFiles.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  assert.equal(
    fs
      .readdirSync(path.join(repoRoot, 'src/http/fastify'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'fastify 顶层不得残留 .js（批次 7e 后 22/22 全 .ts）',
  );
}

function assertInfraCompositionEntryScanned(scanned: Set<string>) {
  // 批次 7f：infra 11 + composition 8 + entry 1 必须进入禁用注释扫描集合。
  const files = [];
  for (const [dir, expected] of [
    ['src/infra', dirTs('src/infra')],
    ['src/composition', dirTs('src/composition')],
    ['src/entry', dirTs('src/entry')],
  ] as Array<[string, number]>) {
    const tsNames = fs
      .readdirSync(path.join(repoRoot, dir))
      .filter((entry) => entry.endsWith('.ts') && !entry.startsWith('__probe'))
      .sort();
    assert.equal(tsNames.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of tsNames) {
      const rel = `${dir}/${name}`;
      files.push(rel);
      assert.ok(scanned.has(rel), `${rel} 必须进入禁用注释扫描集合`);
    }
    assert.equal(
      fs.readdirSync(path.join(repoRoot, dir)).filter((entry) => entry.endsWith('.js')).length,
      0,
      `${dir} 不得残留 .js（批次 7f 后全 .ts）`,
    );
  }
  assert.equal(
    files.length,
    dirTs('src/infra') + dirTs('src/composition') + dirTs('src/entry'),
    'infra/composition/entry 必须恰为 22 个 .ts（12 + 9 + 1）',
  );
}

function assertRoutesScanned(scanned: Set<string>) {
  // 批次 7c/7d：routes 42 个 .ts 必须进入禁用注释扫描集合（不计入 modules 339）。
  const routeFiles = [];
  for (const name of fs
    .readdirSync(path.join(repoRoot, 'src/http/fastify/routes'))
    .filter((entry) => entry.endsWith('.ts') && !entry.startsWith('__probe'))
    .sort()) {
    const rel = `src/http/fastify/routes/${name}`;
    routeFiles.push(rel);
    assert.ok(scanned.has(rel), `${rel} 必须进入禁用注释扫描集合`);
  }
  assert.equal(
    routeFiles.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个；L1 plugins-routes 已于 4.26.0 移除）',
  );
}

test('批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：656 个 modules .ts 进入禁用注释扫描集合；既有 no-control-regex 带理由保留', () => {
  const scanned = new Set(
    listSourceFiles(repoRoot, ['src']).map((file) =>
      path.relative(repoRoot, file).split(path.sep).join('/'),
    ),
  );
  assertModulesScanned(scanned);
  assertContractsScanned(scanned);
  assertRoutesScanned(scanned);
  assertFastifyTopScanned(scanned);
  assertInfraCompositionEntryScanned(scanned);
  const allowed = [
    'src/modules/auth/core/service.ts',
    'src/modules/auth/pat/service.ts',
    'src/modules/settings/pricing-service.ts',
    'src/modules/audit-detail/core/sanitize.ts',
    'src/modules/profile/content/format.ts',
    'src/modules/profile/normalize/parse.ts',
    'src/modules/b3b/resources/ai-config/endpoints.ts',
    'src/modules/b3c/book-source/challenge.ts',
    'src/modules/b3c/tvbox/preview.ts',
    'src/modules/b3c/tvbox/targets.ts',
    // 批次 7e：fastify 顶层 3 处既有 no-control-regex disable 原样保留。
    'src/http/fastify/access-log.ts',
    'src/http/fastify/csrf.ts',
    'src/http/fastify/text.ts',
    // 批次 7f：infra/composition 3 个文件 4 处既有 no-control-regex disable 原样保留。
    'src/infra/logger.ts',
    'src/infra/public-url.ts',
    'src/composition/b5b-services.ts',
  ];
  for (const rel of allowed) {
    const source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.match(
      source,
      /eslint-disable-(?:line|next-line) no-control-regex -- \S/,
      `${rel} 必须保留带理由的 no-control-regex disable`,
    );
  }
});

test('仓库现状：src + web/src 0 违规，16 处 jsx-a11y 例外全部放行', () => {
  const result = findDisableViolations(repoRoot);
  const srcOnly = findDisableViolations(repoRoot, ['src']);
  assert.ok(result.fileCount > srcOnly.fileCount);
  assert.deepEqual(result.violations, []);

  const exceptions = [];
  for (const file of listSourceFiles(repoRoot, ['web/src'])) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/eslint-disable-next-line\s+(jsx-a11y\/[a-z-]+)/g)) {
      exceptions.push({
        file: path.relative(repoRoot, file).split(path.sep).join('/'),
        rule: match[1],
      });
    }
  }
  assert.equal(exceptions.length, 16);
  for (const item of exceptions) assert.ok(JSX_A11Y_EXCEPTION_RULES.includes(item.rule), item.file);
  const files = [...new Set(exceptions.map((item) => item.file))].sort();
  assert.deepEqual(files, [
    'web/src/components/common/data-table.tsx',
    'web/src/components/common/safe-markdown/blocks.tsx',
    'web/src/components/common/safe-markdown/table.tsx',
    'web/src/components/mcp/tool-test-call-result.tsx',
    'web/src/pages/aggregates/aggregate-editor-parts.tsx',
    'web/src/pages/aggregates/ai-aggregate-fields.tsx',
    'web/src/pages/aggregates/keys/key-create-dialog.tsx',
    'web/src/pages/ai-workbench/conversation-timeline.tsx',
    'web/src/pages/ai-workbench/plan-approve-dialog.tsx',
    'web/src/pages/ai-workbench/proposal-tvbox-content.tsx',
    'web/src/pages/login/login-forms.tsx',
    'web/src/pages/resources/ai-model/test-result-panel.tsx',
    'web/src/pages/resources/list/new-resource-fields.tsx',
  ]);
});

// 533 个 modules .ts 进入禁用注释扫描集合（批次 4a–6e、10b/10c/10d/10e、10f、10g、10h）。
function assertModulesScanned(scanned: Set<string>) {
  const moduleFiles = [];
  for (const dir of [
    'auth',
    'settings',
    'ai-workbench',
    'audit-detail',
    'logs',
    'profile',
    'holidays',
    'b4',
    'b3b',
    'b3c',
    'b5a',
    'b5b',
    'b6a',
    'ai-gateway',
    'ai-tools',
    'backup',
    'tvbox',
    'vm-metrics',
    'monitor-services',
    'legado',
    'notifications',
    'monitor-hosts',
    'rule-formats',
    'proxy',
    'plugin-host',
  ]) {
    for (const entry of fs.readdirSync(path.join(repoRoot, 'src/modules', dir), {
      recursive: true,
    })) {
      const rel = path.join('src/modules', dir, String(entry)).split(path.sep).join('/');
      if (!rel.endsWith('.ts') || path.basename(rel).startsWith('__probe')) continue;
      moduleFiles.push(rel);
      assert.ok(scanned.has(rel), `${rel} 必须进入禁用注释扫描集合`);
    }
  }
  assert.equal(
    moduleFiles.length,
    dirTs('src/modules'),
    '批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h 与 B/C/D/PLAT-HTTP 批新增的 modules .ts 必须全部被禁用注释扫描（L1 plugins 17 个已于 4.26.0 移除）',
  );
}
