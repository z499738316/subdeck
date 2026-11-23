import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-proxy-rules-test-'));
process.env.DATA_DIR = dataDir;

const { analyzeProxyRules, normalizeRuleProviderYaml, splitRuleFields } = await import(
  '../src/modules/proxy/service.js'
);
const { normalizeResourceInput, renderPublicContent } = await import('../src/resources.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('classical 规则支持嵌套逗号的逻辑规则', () => {
  const content = [
    '# 注释',
    'DOMAIN-SUFFIX,example.com,PROXY',
    'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    'AND,((DOMAIN,example.com),(NETWORK,UDP)),PROXY',
    'MATCH,DIRECT',
  ].join('\n');

  const result = analyzeProxyRules(content, { behavior: 'classical', format: 'text' });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.stats.rules, 4);
  assert.equal(result.stats.comments, 1);
  assert.deepEqual(
    splitRuleFields('AND,((DOMAIN,example.com),(NETWORK,UDP)),PROXY'),
    ['AND', '((DOMAIN,example.com),(NETWORK,UDP))', 'PROXY']
  );
});

test('未知类型、缺少逗号和缺少策略会给出提示', () => {
  const result = analyzeProxyRules(
    ['FOO,bar,PROXY', 'DOMAIN-SUFFIX', 'MATCH,'].join('\n'),
    { behavior: 'classical', format: 'text' }
  );
  const warnings = result.warnings.join('\n');
  assert.match(warnings, /未识别的规则类型/);
  assert.match(warnings, /缺少英文逗号/);
  assert.match(warnings, /缺少策略名/);
  assert.equal(result.stats.unknownTypes, 1);
});

test('规则类型小写会提示，但不影响可识别的类型', () => {
  const result = analyzeProxyRules('domain-suffix,example.com,PROXY\n', {
    behavior: 'classical',
    format: 'text',
  });
  assert.match(result.warnings.join('\n'), /不是大写/);
  assert.equal(result.stats.unknownTypes, 0);
});

test('classical payload 会按类型校验 IP、端口和域名', () => {
  const result = analyzeProxyRules(
    [
      'IP-CIDR,10.0.0.0/99,PROXY',
      'DST-PORT,70000,PROXY',
      'DOMAIN,https://example.com/path,PROXY',
    ].join('\n'),
    { behavior: 'classical', format: 'text' }
  );
  assert.match(result.warnings.join('\n'), /payload 格式不正确/);
  assert.equal(result.stats.invalidPayloads, 3);
});

test('domain / ipcidr behavior 会检查纯域名和 CIDR 写法', () => {
  const domain = analyzeProxyRules('example.com\nDOMAIN-SUFFIX,a.example,PROXY\n', {
    behavior: 'domain',
    format: 'text',
  });
  assert.match(domain.warnings.join('\n'), /domain 规则包含英文逗号/);
  assert.equal(domain.stats.invalidPayloads, 1);

  const ip = analyzeProxyRules('10.0.0.0/8\nnot-an-ip\n', {
    behavior: 'ipcidr',
    format: 'text',
  });
  assert.match(ip.warnings.join('\n'), /不是合法的 IP \/ CIDR/);
  assert.equal(ip.stats.invalidPayloads, 1);
});

test('YAML 结构、// 注释和重复行会给出提示', () => {
  const yaml = analyzeProxyRules('payload:\n  - "DOMAIN-SUFFIX,a.example,PROXY"\n', {
    behavior: 'classical',
    format: 'yaml',
  });
  assert.match(yaml.warnings.join('\n'), /YAML/);

  const comments = analyzeProxyRules('// old comment\n; old comment\n# ok\n', {
    behavior: 'classical',
    format: 'text',
  });
  assert.match(comments.warnings.join('\n'), /\/\/ 或 ;/);

  const duplicate = analyzeProxyRules(
    'DOMAIN,a.example,PROXY\nDOMAIN,a.example,PROXY\n',
    { behavior: 'classical', format: 'text' }
  );
  assert.match(duplicate.warnings.join('\n'), /完全重复/);
  assert.equal(duplicate.stats.duplicates, 1);
});

test('保存代理规则时自动把 YAML payload 转换为逐行内容', () => {
  const domain = normalizeResourceInput({
    name: '域名规则',
    slug: 'domain-yaml',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'text',
    content: [
      'payload:',
      "  - '+.a.example'",
      '  - "*.b.example"',
      '  - plain-c.example  # 行尾注释',
    ].join('\n'),
  });
  assert.deepEqual(domain.errors, []);
  assert.equal(domain.value.content, '+.a.example\n*.b.example\nplain-c.example\n');
  assert.match(domain.warnings.join('\n'), /已将 YAML 规则集转换为逐行格式（3 条规则）/);
  assert.doesNotMatch(domain.warnings.join('\n'), /payload:/);

  const fullConfig = normalizeResourceInput({
    name: '完整配置',
    slug: 'rules-yaml',
    kind: 'rules',
    ruleType: 'proxy',
    format: 'yaml',
    content: [
      'mixed-port: 7890',
      'rule-providers:',
      '  rules:',
      '    type: http',
      '    behavior: classical',
      'rules:',
      '  - DOMAIN-SUFFIX,a.example,PROXY',
      "  - 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve'",
      'proxy-groups:',
      '  - name: PROXY',
    ].join('\n'),
  });
  assert.deepEqual(fullConfig.errors, []);
  assert.equal(
    fullConfig.value.content,
    'DOMAIN-SUFFIX,a.example,PROXY\nIP-CIDR,10.0.0.0/8,DIRECT,no-resolve\n'
  );

  const listOnly = normalizeRuleProviderYaml("- 'DOMAIN,a.example,DIRECT'\n- DOMAIN,b.example,DIRECT\n");
  assert.equal(listOnly.converted, true);
  assert.equal(listOnly.content, 'DOMAIN,a.example,DIRECT\nDOMAIN,b.example,DIRECT\n');

  // 无缩进的 YAML 列表（indentless sequence）同样是合法 rule-provider。
  const indentless = normalizeRuleProviderYaml(
    "payload:\n- 'DOMAIN,a.example,DIRECT'\n- DOMAIN,b.example,DIRECT\n"
  );
  assert.equal(indentless.converted, true);
  assert.equal(indentless.content, 'DOMAIN,a.example,DIRECT\nDOMAIN,b.example,DIRECT\n');
});

test('发布旧版 YAML 资源时不会二次包裹 payload', () => {
  const base = {
    name: '旧 YAML',
    slug: 'legacy-yaml',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    interval: 86400,
    content: "payload:\n  - 'DOMAIN-SUFFIX,a.example,PROXY'\n  - DOMAIN,b.example,DIRECT\n",
  };
  const text = renderPublicContent({ ...base, format: 'text' });
  assert.equal(text.body, 'DOMAIN-SUFFIX,a.example,PROXY\nDOMAIN,b.example,DIRECT\n');

  const yaml = renderPublicContent({ ...base, format: 'yaml' });
  assert.equal(
    yaml.body,
    'payload:\n  - "DOMAIN-SUFFIX,a.example,PROXY"\n  - "DOMAIN,b.example,DIRECT"\n'
  );
  assert.equal((yaml.body.match(/payload:/g) || []).length, 1);
});

test('保存代理规则时对未知 behavior / format 给出警告并回退', () => {
  const result = normalizeResourceInput({
    name: '规则回退',
    slug: 'proxy-fallback',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'bogus',
    format: 'toml',
    content: 'MATCH,DIRECT\n',
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.behavior, 'classical');
  assert.equal(result.value.format, 'text');
  assert.match(result.warnings.join('\n'), /未知的规则 behavior/);
  assert.match(result.warnings.join('\n'), /未知的规则输出格式/);
});
