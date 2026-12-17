/**
 * W4-4 LTS/支持窗口/弃用流程与 SECURITY 同步：版本从 package.json 动态推导，不写死 4.22.x。
 * 纯静态读取，可在公开导出树运行。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string };
const [major, minor] = pkg.version.split('.');
const supportedLine = `${major}.${minor}.x`;

function frontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
      .filter((item): item is RegExpExecArray => item !== null)
      .map((item) => [
        item[1],
        item[2]
          .trim()
          .replace(/^\[|\]$/g, '')
          .replace(/"/g, ''),
      ]),
  );
}

test('发布策略文档 frontmatter、索引与 README 可达', () => {
  const doc = read('docs/release-policy.md');
  const meta = frontmatter(doc);
  assert.equal(meta.status, 'current');
  assert.equal(meta.canonical_for, 'release-policy');
  assert.ok(meta.owner && meta.updated);
  assert.match(read('docs/README.md'), /docs\/release-policy\.md/);
  assert.match(read('README.md'), /docs\/release-policy\.md/);
});

test('支持线由 package.json 推导并与 SECURITY/英文安全文档一致', () => {
  const doc = read('docs/release-policy.md');
  const security = read('SECURITY.md');
  const enSecurity = read('docs/en/security.md');
  assert.ok(doc.includes(supportedLine), `release-policy 应包含 ${supportedLine}`);
  assert.ok(security.includes(supportedLine), `SECURITY 应包含 ${supportedLine}`);
  assert.ok(security.includes(`升级到 ${supportedLine}`), 'SECURITY 升级提示应与支持线一致');
  assert.match(security, new RegExp(`\\|\\s*${major}\\.${minor}\\.x\\s*\\|\\s*是\\s*\\|`));
  assert.ok(enSecurity.includes(`current ${major}.${minor}.x line`));
  assert.ok(doc.includes('不设并行 LTS 分支'));
  assert.ok(doc.includes('项目所有者单独确认'));
  assert.ok(doc.includes('SECURITY.md'));
});

test('版本语义、升级备份与弃用流程完整', () => {
  const doc = read('docs/release-policy.md');
  for (const needle of [
    '4.x',
    'minor',
    '不兼容',
    'major',
    '旧 → 新',
    'docs/usage.md',
    'docs/migrations/3.0-upgrade.md',
    'docs/en/deployment.md',
    '弃用',
    'CHANGELOG',
    '不静默移除',
    '旧版兼容层',
    '公开链接',
  ]) {
    assert.ok(doc.includes(needle), `release-policy 缺少：${needle}`);
  }
});

test('发布顺序、前置检查、版本一致性与同步流程已记录', () => {
  const doc = read('docs/release-policy.md');
  for (const needle of [
    '版本同步 → 前置检查 → 打 tag → 发布工作流 → 验证签名与版本一致',
    'release-precheck',
    '--check-tag',
    'release-consistency',
    'public-snapshot-sync',
    'public:check',
    'hits=0',
    'dry-run',
    '--confirm',
    '--write',
    '--push',
    '不重写',
    '非快进',
  ]) {
    assert.ok(doc.includes(needle), `release-policy 缺少：${needle}`);
  }
  assert.ok(doc.includes('只读'));
  assert.ok(doc.includes('GitHub'));
  assert.ok(doc.includes('Gitee'));
  assert.ok(doc.includes('Docker Hub'));
});

test('不新增英文文档且英文支持线口径保持', () => {
  const rootEn = fs
    .readdirSync(ROOT)
    .filter((name) => name.endsWith('.en.md'))
    .sort();
  assert.deepEqual(rootEn, ['README.en.md']);
  const enDocs = fs
    .readdirSync(path.join(ROOT, 'docs/en'))
    .filter((n) => n.endsWith('.md'))
    .sort();
  assert.deepEqual(enDocs, ['deployment.md', 'security.md']);
  assert.ok(read('docs/en/security.md').includes(`current ${major}.${minor}.x line`));
  assert.ok(read('SECURITY.md').includes('升级到 ' + supportedLine));
});

test('版本一致性 GitHub 回退、Gitee 可见性阻塞与 provenance 绑定口径已记录', () => {
  const doc = read('docs/release-policy.md');
  for (const needle of [
    '/releases/latest',
    '仅当',
    '404',
    '/repos/<owner>/<repo>/tags?per_page=100',
    'tag 回退',
    '无法查询',
    '可见性/环境阻塞',
    'fake-IP',
    '退出码',
    '`2`',
    'attestation-manifest',
    'vnd.docker.reference.digest',
    '平台 manifest digest',
  ]) {
    assert.ok(doc.includes(needle), `release-policy 缺少：${needle}`);
  }
  const en = read('docs/en/deployment.md');
  for (const needle of [
    'attestation-manifest',
    'vnd.docker.reference.digest',
    'platform manifest',
  ]) {
    assert.ok(en.includes(needle), `en/deployment 缺少：${needle}`);
  }
});
