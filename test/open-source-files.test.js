import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * B8 开源文件契约：许可证/元数据/社区文件/英文文档/公开树报告。
 * 只读静态断言，不访问网络、不写仓库。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
const pkg = JSON.parse(read('package.json'));
const version = pkg.version;
// 4.1 起 current 文档只描述根路径；/deck 只能作为“已移除/404”的历史说明出现。
// 排除 CHANGELOG 历史段、docs/archive 与 docs/reports（非 current）。
const CURRENT_DOCS = [
  'AGENTS.md',
  'CLAUDE.md',
  'DESIGN.md',
  'README.md',
  'README.en.md',
  'docs/README.md',
  'docs/architecture.md',
  'docs/coding-standards.md',
  'docs/usage.md',
  'docs/en/deployment.md',
  'docs/en/security.md',
  'docs/open-source.md',
  'docs/subscription-content-fallback.md',
  'docs/schema-3.0.md',
  'docs/migrations/3.0-upgrade.md',
  'docs/ai-assistant-mcp.md',
  'docs/ai-model-types.md',
  'docs/test-data-fixture.md',
  'docs/tech-debt.md',
  'docs/pipeline-artifacts.md',
];
const ACTIVE_DECK_PREFIX =
  /\/deck\/(?:assets|js|css|theme-init\.js|index\.html)|https?:\/\/[^\s/]+\/deck(?:[/?#\s`])|(?:served|available|accessible|deployed|hosted|mounted|exposed|open|visit|access)[^.\n]{0,30}\/deck(?![\w/])/i;

function frontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => line.match(/^([\w-]+):\s*(.*)$/))
      .filter(Boolean)
      .map((match) => [match[1], match[2].trim().replace(/^\[|\]$/g, '')]),
  );
}

test('LICENSE：AGPL-3.0 原文 + 项目版权行 + 许可证副本一致', () => {
  const license = read('LICENSE');
  assert.match(license, /Copyright \(C\) 2026 Subdeck Contributors/);
  assert.match(license, /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.equal(license, read('licenses/Sub-Deck-AGPL-3.0.txt'));
});

test('package 元数据：组织占位、无个人邮箱、保留 private', () => {
  assert.equal(pkg.license, 'AGPL-3.0-only');
  assert.equal(pkg.private, true);
  assert.equal(pkg.author, 'Subdeck Contributors');
  assert.match(pkg.repository.url, /^https:\/\/github\.com\/your-org\/subdeck(?:\.git)?$/);
  assert.match(pkg.homepage, /^https:\/\/github\.com\/your-org\/subdeck/);
  assert.match(pkg.bugs.url, /^https:\/\/github\.com\/your-org\/subdeck\/issues$/);
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.length >= 5);
  const emails = JSON.stringify(pkg).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  for (const email of emails) assert.match(email.split('@').at(-1), /(^|\.)example\.(com|test)$/);
  assert.equal(typeof pkg.scripts['licenses:check'], 'string');
  assert.equal(typeof pkg.scripts['public:check'], 'string');
});

test('社区文件齐全且关键条款可执行', () => {
  for (const file of [
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    'CLA.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/CODEOWNERS',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    '.github/ISSUE_TEMPLATE/feature_request.yml',
    '.github/ISSUE_TEMPLATE/config.yml',
    '.github/dependabot.yml',
  ])
    assert.ok(exists(file), `缺少 ${file}`);
  const contributing = read('CONTRIBUTING.md');
  for (const text of [
    'npm ci',
    'DATA_DIR=/tmp/subdeck-data',
    'npx playwright install',
    'gate:dev',
    'CLA',
    'private: true',
  ])
    assert.ok(contributing.includes(text), `CONTRIBUTING 缺少 ${text}`);
  const security = read('SECURITY.md');
  for (const text of [
    'Security Advisories',
    'security@example.com',
    '3.0.x',
    'best effort',
    'secret.key',
    'HTTPS',
  ])
    assert.ok(security.includes(text), `SECURITY 缺少 ${text}`);
  const cla = read('CLA.md');
  for (const text of ['再许可', 'AGPL-3.0-only', '专利', '担保', '有权提交'])
    assert.ok(cla.includes(text), `CLA 缺少 ${text}`);
  const template = read('.github/PULL_REQUEST_TEMPLATE.md');
  assert.match(template, /CLA/);
  assert.match(template, /I have read the CLA and agree to its terms\./);
  assert.match(read('.github/CODEOWNERS'), /@your-org\/maintainers/);
  assert.match(read('.github/ISSUE_TEMPLATE/config.yml'), /blank_issues_enabled: false/);
});

test('社区/安全/行为准则文件无个人邮箱', () => {
  for (const file of ['CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CLA.md']) {
    const emails = read(file).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (const email of emails) {
      const domain = email.split('@').at(-1).toLowerCase();
      assert.ok(/(^|\.)example\.(com|test)$/.test(domain), `${file} 出现非示例邮箱域：${domain}`);
    }
  }
});

test('英文文档与索引：版本一致、frontmatter 完整', () => {
  assert.ok(exists('README.en.md'));
  const readme = read('README.en.md');
  for (const text of [
    'Overview',
    'Features',
    'Quick start',
    'Environment',
    'Public endpoints',
    'Documentation',
    'License',
    'Docker',
    'DATA_DIR',
    '/api/v1',
    'site root',
    'secret.key',
    'AGPL-3.0-only',
  ])
    assert.ok(readme.toLowerCase().includes(text.toLowerCase()), `README.en 缺少 ${text}`);
  assert.ok(readme.includes(version), 'README.en 版本应与 package.json 一致');
  assert.ok(readme.includes('Chinese'), 'README.en 应说明 UI 仍为中文');
  const topics = new Map();
  for (const file of ['docs/en/deployment.md', 'docs/en/security.md']) {
    const data = frontmatter(read(file));
    assert.ok(data, `${file} 缺少 frontmatter`);
    assert.equal(data.status, 'current');
    assert.ok(data.owner && data.updated && data.canonical_for);
    const topic = String(data.canonical_for)
      .replace(/^\[|\]$/g, '')
      .replace(/["']/g, '');
    assert.ok(topic && !topics.has(topic), `${file} canonical_for 重复`);
    topics.set(topic, file);
  }
  const deployment = read('docs/en/deployment.md');
  for (const text of [
    'Backup',
    'Upgrade',
    'Rollback',
    'buildx',
    'AGENT_TEST_BUILD',
    'ghcr.io/your-org/subdeck',
  ])
    assert.ok(deployment.includes(text), `英文部署缺少 ${text}`);
  const security = read('docs/en/security.md');
  for (const text of [
    'threat model',
    'single administrator',
    'HTTPS',
    'secret.key',
    'Security Advisories',
    'AGPL',
  ])
    assert.ok(security.toLowerCase().includes(text.toLowerCase()), `英文安全缺少 ${text}`);
  const indexPath = 'docs/README.md';
  assert.match(read(indexPath), /README\.en\.md/);
  assert.match(read(indexPath), /docs\/en\/deployment\.md/);
  assert.match(read(indexPath), /docs\/en\/security\.md/);
});

test('current 文档不再使用 /deck 部署前缀', () => {
  for (const file of CURRENT_DOCS) {
    const match = ACTIVE_DECK_PREFIX.exec(read(file));
    assert.equal(match, null, `${file}: 不得再使用 /deck 部署前缀（${match?.[0] || ''}）`);
  }
});

test('中文 README 保留且版本/规范版本一致', () => {
  const readme = read('README.md');
  assert.match(readme, new RegExp(`当前版本：\\*\\*${version.replace(/[.]/g, '\\.')}\\*\\*`));
  assert.match(readme, /v3\.3/);
  assert.doesNotMatch(readme, /v3\.1/);
  assert.match(readme, /README\.en\.md/);
  assert.match(readme, /CONTRIBUTING\.md/);
  assert.match(readme, /CLA\.md/);
});

// 内部审计报告被 scripts/open-source-manifest.json 的 `docs/reports/**` 排除，不随公开仓库发布；
// 公开树运行时这些文件不存在，对应断言跳过，保证公开树 npm test 自包含。
const INTERNAL_REPORT_FILES = [
  'docs/reports/rewrite-3.0/b8-report.md',
  'docs/reports/rewrite-3.0/b8-redaction-report.md',
];
const hasInternalReports = INTERNAL_REPORT_FILES.every(exists);

test('公开树文档齐全', () => {
  assert.ok(exists('docs/open-source.md'), '缺少 docs/open-source.md');
  const openSource = read('docs/open-source.md');
  const data = frontmatter(openSource);
  assert.equal(data?.status, 'current');
  assert.equal(
    String(data?.canonical_for)
      .replace(/^\[|\]$/g, '')
      .replace(/["']/g, ''),
    'open-source',
  );
  for (const text of ['open-source-manifest.json', 'public:check', 'exclude', '待用户确认'])
    assert.ok(openSource.includes(text), `open-source.md 缺少 ${text}`);
});

test(
  '内部 B8 报告齐全（不随公开仓库发布，公开树跳过）',
  { skip: hasInternalReports ? false : 'docs/reports/** 被公开清单排除' },
  () => {
    const report = read('docs/reports/rewrite-3.0/b8-report.md');
    for (let index = 1; index <= 10; index += 1)
      assert.ok(
        report.includes(`B8-AC-${String(index).padStart(2, '0')}`),
        `B8 报告缺少 AC-${index}`,
      );
    for (const text of ['B9', '待用户确认', '未公开仓库', '未重写 git 历史', '未推送镜像'])
      assert.ok(report.includes(text), `B8 报告缺少 ${text}`);
    const redaction = read('docs/reports/rewrite-3.0/b8-redaction-report.md');
    for (const text of ['public:check', 'scanned=', 'hits=0', '排除', 'merge-base'])
      assert.ok(redaction.includes(text), `脱敏报告缺少 ${text}`);
  },
);
