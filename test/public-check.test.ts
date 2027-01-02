import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPORT_STRUCTURE_TESTS,
  formatScanSummary,
  globToRegExp,
  internalReferenceViolations,
  listPublishFiles,
  listTrackedFiles,
  loadManifest,
  runExportTests,
  scanTree,
  sensitivePathViolations,
} from '../scripts/public-check.ts';

/*
 * B8 公开树扫描器：纯函数 + 临时树夹具。
 * 负向值全部运行时拼接，避免测试源码自己出现完整真实形态。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = loadManifest();
const excluded = manifest.exclude;
assert.ok(excluded, 'manifest.exclude 缺失');
const internalExclude = excluded.find((entry) => entry.reason?.includes('内部 AI 流水线'));
assert.ok(internalExclude, '缺少内部 AI 流水线排除项');
const internalPrefix = internalExclude.pattern.replace(/\/\*\*$/, '');

function makeTree(files: Record<string, string | Buffer>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-test-'));
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return dir;
}

const privateIp = [10, 1, 2, 3].join('.');
const deniedHost = ['acme', 'cc'].join('.');
const deniedUrl = ['https://', deniedHost, '/x'].join('');
const deniedEmail = ['user@', deniedHost].join('');
const deniedPath = ['', 'opt', 'internal', 'x'].join('/');
const privateKeyShape = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

test('globToRegExp：排除内部路径、保留公开文件', () => {
  const re = globToRegExp(internalExclude.pattern);
  assert.equal(re.test(`${internalPrefix}/pipeline/t/03-dev.md`), true);
  assert.equal(re.test('docs/archive/old.md'), false);
  const docs = globToRegExp('docs/archive/**');
  assert.equal(docs.test('docs/archive/old.md'), true);
  assert.equal(docs.test('docs/usage.md'), false);
});

test('允许占位不命中：example/TEST-NET/loopback/示例邮箱/容器路径', () => {
  const dir = makeTree({
    'ok.md': [
      'https://example.com/x',
      'https://api.example.test/v1',
      '192.0.2.10',
      '198.51.100.7',
      '203.0.113.9',
      '127.0.0.1',
      '2001:db8::1',
      'security@example.com',
      '/data',
      '/tmp/subdeck',
    ].join('\n'),
  });
  try {
    const { scanned, hits } = scanTree(dir, manifest);
    assert.ok(scanned >= 1);
    assert.deepEqual(hits, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('负向注入：非允许 host/IP/邮箱/路径/私钥形态命中且不回显值', () => {
  const dir = makeTree({
    'bad.md': [deniedUrl, privateIp, deniedEmail, deniedPath, privateKeyShape].join('\n'),
  });
  try {
    const { hits } = scanTree(dir, manifest);
    const categories = new Set(hits.map((hit) => hit.category));
    for (const category of ['url-host', 'ipv4', 'email', 'credential-path', 'secret'])
      assert.ok(categories.has(category), `缺少类别 ${category}`);
    const serialized = JSON.stringify(hits);
    for (const value of [deniedHost, privateIp, deniedEmail, deniedPath, privateKeyShape])
      assert.ok(!serialized.includes(value), '命中输出不得包含命中值');
    for (const hit of hits) assert.deepEqual(Object.keys(hit).sort(), ['category', 'file', 'line']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('模板占位符仅在 path/query/端口/userinfo 时不跳过真实 host 校验', () => {
  const dir = makeTree({
    'template.ts': [
      ['const url = `https://', deniedHost, '/api/${id}`;'].join(''),
      ['const next = `https://', deniedHost, '/x?to=${encodeURIComponent(target)}`;'].join(''),
      ['const portUrl = `https://', deniedHost, ':${port}/v1`;'].join(''),
      ['const authUrl = `https://${user}@', deniedHost, '/v1`;'].join(''),
    ].join('\n'),
  });
  try {
    const { hits } = scanTree(dir, manifest);
    const hostHits = hits.filter(
      (hit) => hit.file === 'template.ts' && hit.category === 'url-host',
    );
    assert.equal(
      hostHits.length,
      4,
      `真实 host + 模板路径/端口/userinfo 必须命中：${JSON.stringify(hits)}`,
    );
    assert.ok(!JSON.stringify(hostHits).includes(deniedHost), '命中不回显 host');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('非短名单 TLD、含 +/括号 URL、sk-ant 等密钥形态均命中', () => {
  const host = (name: string, tld: string) => ['acme', tld].join('.');
  const lines = [
    ['https://', host('acme', 'dev'), '/x'].join(''),
    ['https://', host('acme', 'app'), '/search?q=a+b&x=(y)'].join(''),
    ['https://', host('acme', 'ai'), '/v1'].join(''),
    ['https://', host('acme', 'sh'), '/run'].join(''),
    ['bare ', host('acme', 'xyz')].join(''),
    ['sk-', 'ant-', 'api03-', 'A'.repeat(24)].join(''),
    ['glpat-', 'B'.repeat(24)].join(''),
    ['npm_', 'C'.repeat(36)].join(''),
  ];
  const dir = makeTree({ 'canary.md': lines.join('\n') });
  try {
    const { hits } = scanTree(dir, manifest);
    const categories = hits.map((hit) => hit.category);
    assert.ok(
      categories.filter((item) => item === 'url-host').length >= 4,
      'URL host 不按 TLD 放行',
    );
    assert.ok(categories.includes('domain'), '裸域名应命中');
    assert.ok(categories.filter((item) => item === 'secret').length >= 3, '密钥形态应命中');
    const serialized = JSON.stringify(hits);
    for (const value of [host('acme', 'dev'), host('acme', 'xyz'), 'sk-', 'glpat-', 'npm_'])
      assert.ok(!serialized.includes(value), '命中输出不得包含命中值');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('扫描盲区：无点/下划线/IDN host 与含 | 的 URL 命中；源码裸域名不判定', () => {
  const idnHost = `${String.fromCodePoint(0x4f8b, 0x5b50)}.${String.fromCodePoint(0x6d4b, 0x8bd5)}`;
  const dir = makeTree({
    'hosts.md': [
      ['http://', 'intranet/'].join(''),
      ['http://', 'intra_net/'].join(''),
      ['https://', idnHost, '/x'].join(''),
      ['https://', ['acme', 'dev'].join('.'), '/x|y'].join(''),
    ].join('\n'),
    'source.js': ['const origin = "acme', '.dev";'].join(''),
  });
  try {
    const { hits } = scanTree(dir, manifest);
    const hostHits = hits.filter((hit) => hit.file === 'hosts.md' && hit.category === 'url-host');
    assert.ok(hostHits.length >= 4, `无点/下划线/IDN/竖线 URL 应命中：${JSON.stringify(hits)}`);
    // 登记盲区：源码里的裸域名不做判定（obj.prop 误报过多）；URL 形式仍全量扫描源码。
    assert.deepEqual(
      hits.filter((hit) => hit.file === 'source.js'),
      [],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('非 PNG 二进制按可读字符串检查高信号类别', () => {
  const payload = Buffer.concat([
    Buffer.from([0x00, 0x01, 0x02, 0x03]),
    Buffer.from(deniedUrl, 'latin1'),
    Buffer.from([0x00]),
  ]);
  const clean = Buffer.from([0x00, 0x01, 0x02, 0x03]);
  const dir = makeTree({ 'payload.bin': payload, 'clean.bin': clean });
  try {
    const { hits } = scanTree(dir, manifest);
    assert.ok(hits.some((hit) => hit.file === 'payload.bin' && hit.category === 'url-host'));
    assert.ok(!hits.some((hit) => hit.file === 'clean.bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清单正则写错时 fail-closed，不静默忽略', () => {
  const broken = structuredClone(manifest);
  const forbidden = broken.allowlist?.paths?.forbidden;
  assert.ok(forbidden, '清单缺少 allowlist.paths.forbidden');
  forbidden.push({ pattern: '([', reason: 'invalid' });
  const dir = makeTree({ 'note.md': 'plain' });
  try {
    assert.throws(() => scanTree(dir, broken), /allowlist\.paths\.forbidden 含无效正则/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('发布清单自身参与扫描（无 SKIP_SCAN 自跳过）', () => {
  const injected = makeTree({
    'scripts/open-source-manifest.json': JSON.stringify({
      canary: `https://${['acme', 'dev'].join('.')}/x`,
    }),
  });
  const self = makeTree({
    'scripts/open-source-manifest.json': fs.readFileSync(
      path.join(root, 'scripts/open-source-manifest.json'),
      'utf8',
    ),
  });
  try {
    const injectedHits = scanTree(injected, manifest).hits;
    assert.ok(
      injectedHits.some((hit) => hit.file === 'scripts/open-source-manifest.json'),
      '清单文件不得被跳过',
    );
    assert.deepEqual(scanTree(self, manifest).hits, [], '清单自身必须 0 命中');
  } finally {
    fs.rmSync(injected, { recursive: true, force: true });
    fs.rmSync(self, { recursive: true, force: true });
  }
});

test('敏感文件类进入发布集即命中（含 .env.example 例外）', () => {
  const files = [
    'data/subdeck.db',
    'public/index.html',
    'dist/server.js',
    'dist/src/app.js',
    'server.tsbuildinfo',
    '.testdata/master/subdeck.db',
    'node_modules/fastify/index.js',
    'secret.key',
    '.env',
    '.env.local',
    'deploy/certs/server.pem',
    'certs/client.key',
    'docs/usage.md',
    '.env.example',
  ];
  const violations = sensitivePathViolations(files);
  const flagged = new Set(violations.map((item) => item.file));
  for (const file of files.slice(0, 12)) assert.ok(flagged.has(file), `${file} 应命中`);
  assert.ok(!flagged.has('docs/usage.md'));
  assert.ok(!flagged.has('.env.example'), '.env.example 是公开占位，不应命中');
  assert.deepEqual(sensitivePathViolations(listTrackedFiles()), [], '当前仓库发布集无敏感文件');
});

test('仓库外 denylist 可注入且未写入清单', () => {
  const internalRoot = ['', 'srv', 'private-root'].join('/');
  const env = {
    SUB_DECK_PUBLIC_DENY_PATHS: JSON.stringify([{ pattern: internalRoot, reason: 'canary' }]),
  };
  const dir = makeTree({ 'note.md': `${internalRoot}/state` });
  try {
    assert.ok(
      scanTree(dir, manifest, env).hits.some((hit) => hit.category === 'credential-path'),
      '外部 denylist 应命中',
    );
    assert.deepEqual(scanTree(dir, manifest, {}).hits, [], '未注入时不应命中');
    assert.throws(
      () => scanTree(dir, manifest, { SUB_DECK_PUBLIC_DENY_PATHS: 'not-json' }),
      /SUB_DECK_PUBLIC_DENY_PATHS 必须是 JSON 数组/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('二进制 PNG 只扫描可读字符串，不误报普通二进制', () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
    Buffer.from(deniedUrl, 'latin1'),
  ]);
  const bin = Buffer.from([0x00, 0x01, 0x02, 0x03]);
  const dir = makeTree({ 'shot.png': png, 'blob.bin': bin });
  try {
    const { hits } = scanTree(dir, manifest);
    assert.ok(hits.some((hit) => hit.file === 'shot.png' && hit.category === 'url-host'));
    assert.ok(!hits.some((hit) => hit.file === 'blob.bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('发布集路径校验拒绝父目录/末级符号链接与危险路径', () => {
  const dir = makeTree({ 'docs/a.md': '# a\n' });
  try {
    fs.symlinkSync('docs', path.join(dir, 'linked'));
    fs.symlinkSync('docs/a.md', path.join(dir, 'file-link.md'));
    const files = listPublishFiles(
      manifest,
      ['docs/a.md', 'linked/a.md', 'file-link.md', '-evil.md', '../escape.md'],
      dir,
    );
    assert.deepEqual(files, ['docs/a.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清单 include 参与过滤；内部引用守卫只放行策略声明文件', () => {
  assert.deepEqual(
    listPublishFiles({ ...manifest, include: ['docs/**'] }, ['README.md', 'docs/usage.md']),
    ['docs/usage.md'],
  );
  const internalDir = `.${'claude'}`;
  const internalCli = ['feishu', 'pipeline'].join('-');
  const dir = makeTree({
    '.dockerignore': internalDir,
    'scripts/tool.mjs': `const dir = '${internalDir}/pipeline';`,
    'tools/internal.mjs': `// ${internalCli} state machine`,
  });
  try {
    const violations = internalReferenceViolations(dir);
    assert.ok(violations.some((item) => item.file === 'scripts/tool.mjs'));
    assert.ok(violations.some((item) => item.file === 'tools/internal.mjs'));
    assert.ok(!violations.some((item) => item.file === '.dockerignore'), '策略声明文件应放行');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('末行汇总同时包含 hits 与 export_failures，失败不得只显示 hits=0', () => {
  assert.equal(
    formatScanSummary({ scanned: 42, hits: 0, exportFailures: 0 }),
    'scanned=42 hits=0 export_failures=0',
  );
  assert.equal(
    formatScanSummary({ scanned: 42, hits: 0, exportFailures: 1 }),
    'scanned=42 hits=0 export_failures=1',
  );
  assert.match(formatScanSummary({ scanned: 0, hits: 1, exportFailures: 1 }), /export_failures=1$/);
});

test('导出树验证覆盖读取 docs 的公开测试（含归档用例）', () => {
  for (const required of ['test/open-source-files.test.ts', 'test/fastify-b2-report.test.ts'])
    assert.ok(EXPORT_STRUCTURE_TESTS.includes(required), `缺少导出树验证：${required}`);
  // 批次 8a：文档静态断言测试迁为 .ts，导出树清单必须同步；不得残留 .js。
  // 批次 5：文档守卫改名为 ai-workbench-mcp-doc（新文档承接）。
  assert.ok(
    EXPORT_STRUCTURE_TESTS.includes('test/ai-workbench-mcp-doc.test.ts'),
    '导出树验证必须指向 ai-workbench-mcp-doc.test.ts',
  );
  assert.equal(
    EXPORT_STRUCTURE_TESTS.includes('test/ai-workbench-mcp-doc.test.js'),
    false,
    '导出树验证不得残留 .js 兼容副本',
  );
  // 批次 8b：b7 两个结构测试迁为 .ts，导出树清单必须同步；不得残留 .js。
  for (const file of ['test/b7-structure-invariants.test.ts', 'test/b7-legacy-removal.test.ts'])
    assert.ok(EXPORT_STRUCTURE_TESTS.includes(file), `导出树验证必须指向 ${file}`);
  for (const file of ['test/b7-structure-invariants.test.js', 'test/b7-legacy-removal.test.js'])
    assert.equal(EXPORT_STRUCTURE_TESTS.includes(file), false, `导出树验证不得残留 ${file}`);
  // 批次 8c：docs-check/e2e-path-safety/dockerfile-vm-bundle/english-docs 迁为 .ts，导出树清单必须同步；不得残留 .js。
  for (const file of [
    'test/docs-check.test.ts',
    'test/e2e-path-safety.test.ts',
    'test/dockerfile-vm-bundle.test.ts',
    'test/english-docs.test.ts',
  ])
    assert.ok(EXPORT_STRUCTURE_TESTS.includes(file), `导出树验证必须指向 ${file}`);
  for (const file of [
    'test/docs-check.test.js',
    'test/e2e-path-safety.test.js',
    'test/dockerfile-vm-bundle.test.js',
    'test/english-docs.test.js',
  ])
    assert.equal(EXPORT_STRUCTURE_TESTS.includes(file), false, `导出树验证不得残留 ${file}`);
  // 批次 8d：fastify-b2-report 迁为 .ts，导出树清单必须同步；不得残留 .js，清单仍为 11 项。
  assert.ok(
    EXPORT_STRUCTURE_TESTS.includes('test/fastify-b2-report.test.ts'),
    '导出树验证必须指向 fastify-b2-report.test.ts',
  );
  assert.equal(
    EXPORT_STRUCTURE_TESTS.includes('test/fastify-b2-report.test.js'),
    false,
    '导出树验证不得残留 fastify-b2-report.test.js',
  );
  // 批次 8f：open-source-manifest/open-source-files 迁为 .ts，导出树清单必须同步；不得残留 .js。
  for (const file of ['test/open-source-manifest.test.ts', 'test/open-source-files.test.ts'])
    assert.ok(EXPORT_STRUCTURE_TESTS.includes(file), `导出树验证必须指向 ${file}`);
  for (const file of ['test/open-source-manifest.test.js', 'test/open-source-files.test.js'])
    assert.equal(EXPORT_STRUCTURE_TESTS.includes(file), false, `导出树验证不得残留 ${file}`);
  // 批次 8h：vm-docs-contract 迁为 .ts，导出树清单必须同步；不得残留 .js。
  assert.ok(EXPORT_STRUCTURE_TESTS.includes('test/vm-docs-contract.test.ts'), '必须指向 .ts');
  assert.equal(
    EXPORT_STRUCTURE_TESTS.includes('test/vm-docs-contract.test.js'),
    false,
    '不得残留 .js',
  );
  for (const file of EXPORT_STRUCTURE_TESTS)
    assert.equal(fs.existsSync(path.join(root, file)), true, `导出树测试不存在：${file}`);
});

test('导出树验证包含 W4 新增公开文档测试且无重复', () => {
  for (const file of [
    'test/i18n-policy.test.ts',
    'test/api-reference-doc.test.ts',
    'test/api-reference-drift.test.ts',
    'test/release-policy.test.ts',
    'test/plugin-decision.test.ts',
  ]) {
    assert.ok(EXPORT_STRUCTURE_TESTS.includes(file), `导出树验证必须包含 ${file}`);
  }
  assert.equal(new Set(EXPORT_STRUCTURE_TESTS).size, 16, '导出树验证清单为 16 项且无重复');
});

test('导出树结构测试失败时返回非 0（空目录负例）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-export-'));
  try {
    const result = runExportTests(dir, { timeout: 120_000 });
    assert.notEqual(result.status, 0, '空目录缺少导出树测试，必须非 0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
