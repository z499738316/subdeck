/**
 * 社区文件静态契约：存在性、占位邮箱、CLA 授权要点与敏感信息占位。
 * 只读仓库文件，不做网络请求。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const COMMUNITY_FILES = [
  'CONTRIBUTING.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  'CLA.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/CODEOWNERS',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/ISSUE_TEMPLATE/feature_request.yml',
  '.github/ISSUE_TEMPLATE/config.yml',
];
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string };
const [major, minor] = pkg.version.split('.');
const supportedLine = `${major}.${minor}.x`;

test('社区文件齐全', () => {
  for (const file of COMMUNITY_FILES) assert.ok(fs.existsSync(path.join(root, file)), file);
});

test('贡献指南覆盖环境、命令与 CLA 签署', () => {
  const text = read('CONTRIBUTING.md');
  for (const needle of [
    'Node.js 26.13',
    'npm ci',
    '/tmp/subdeck-data',
    'npx playwright install',
    'npm run gate:dev',
    'npm test',
    'npm run test:web',
    'npm run e2e',
    'npm run docs:check',
    'npm run licenses:check',
    'npm run public:check',
    'private: true',
    'I have read the CLA and agree to its terms.',
  ])
    assert.ok(text.includes(needle), `CONTRIBUTING.md 缺少：${needle}`);
});

test('SECURITY 提供私密报告、支持版本与边界', () => {
  const text = read('SECURITY.md');
  for (const needle of [
    'security/advisories',
    'godofwar@gow.cc',
    supportedLine,
    'best effort',
    '3 个工作日',
    'secret.key',
    'HTTPS',
    'AGPL-3.0-only',
    'TOTP',
    'auth_sessions',
  ])
    assert.ok(text.includes(needle), `SECURITY.md 缺少：${needle}`);
  assert.ok(
    text.includes(`升级到 ${supportedLine}`),
    `SECURITY.md 支持版本应指向 ${supportedLine}`,
  );
  assert.doesNotMatch(text, /默认没有 MFA/, 'SECURITY.md 不得再声明默认没有 MFA');
  assert.ok(!text.includes('4.20.x'), 'SECURITY.md 不得残留 4.20.x');
});

test('CLA 含版权/再许可/专利/担保要点', () => {
  const text = read('CLA.md');
  for (const needle of [
    'Copyright (C) 2026 godofwar',
    'AGPL-3.0-only',
    '商业许可',
    '再许可',
    '专利',
    '永久',
    '担保',
    '有权提交',
  ])
    assert.ok(text.includes(needle), `CLA.md 缺少：${needle}`);
});

test('PR 模板含 CLA 勾选、测试与不兼容变更', () => {
  const text = read('.github/PULL_REQUEST_TEMPLATE.md');
  assert.match(text, /-\s*\[ \][^\n]*CLA/);
  assert.ok(text.includes('I have read the CLA and agree to its terms.'));
  assert.ok(text.includes('不兼容变更'));
  assert.ok(text.includes('旧 → 新'));
  assert.ok(text.includes('测试命令与结果'));
});

test('Issue 模板覆盖复现、动机与脱敏提醒', () => {
  const bug = read('.github/ISSUE_TEMPLATE/bug_report.yml');
  for (const needle of ['版本', '部署方式', '复现步骤', '脱敏', 'secret.key'])
    assert.ok(bug.includes(needle), `bug_report.yml 缺少：${needle}`);
  const feature = read('.github/ISSUE_TEMPLATE/feature_request.yml');
  for (const needle of ['动机', '期望方案', '替代方案'])
    assert.ok(feature.includes(needle), `feature_request.yml 缺少：${needle}`);
  const config = read('.github/ISSUE_TEMPLATE/config.yml');
  assert.ok(config.includes('blank_issues_enabled: false'));
  assert.ok(config.includes('security/advisories'));
  assert.ok(config.includes('CONTRIBUTING.md'));
});

test('行为准则使用 Contributor Covenant 占位联系渠道', () => {
  const text = read('CODE_OF_CONDUCT.md');
  assert.ok(text.includes('Contributor Covenant 2.1'));
  assert.ok(text.includes('godofwar@gow.cc'));
});

test('社区文件只允许示例邮箱与维护者公开联系邮箱', () => {
  const email = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
  for (const file of COMMUNITY_FILES) {
    for (const match of read(file).matchAll(email)) {
      const domain = match[1].toLowerCase();
      assert.ok(
        domain === 'example.com' || domain === 'example.test' || domain === 'gow.cc',
        `${file} 含非允许邮箱域名：${domain}`,
      );
    }
  }
});
