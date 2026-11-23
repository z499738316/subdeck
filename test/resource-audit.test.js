import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-resource-audit-test-'));
process.env.DATA_DIR = dataDir;

const { auditResources } = await import('../src/modules/resources/resource-audit.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function resource(index, overrides = {}) {
  return {
    id: index,
    name: `资源 ${index}`,
    slug: `resource-${index}`,
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'text\n',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    accessToken: '',
    enabled: true,
    ai: null,
    ...overrides,
  };
}

test('全量审计汇总错误、警告和干净资源', () => {
  const result = auditResources([
    resource(1, {
      name: '正常代理规则',
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN-SUFFIX,example.com,PROXY\n',
    }),
    resource(2, {
      name: '坏书源',
      kind: 'legado_book_source',
      content: JSON.stringify([{ bookSourceName: '缺少地址' }]),
    }),
    resource(3, {
      name: '缺 api 的 TVBox',
      kind: 'tvbox_json',
      content: JSON.stringify({
        sites: [{ key: 'a', name: 'A', api: '' }],
      }),
    }),
    resource(4, {
      name: '坏代理规则',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'bogus',
      content: 'FOO,bar,PROXY\n',
    }),
  ]);

  assert.equal(result.summary.resources, 4);
  assert.equal(result.summary.clean, 1);
  assert.equal(result.summary.withIssues, 3);
  assert.ok(result.summary.errors >= 1);
  assert.ok(result.summary.warnings >= 3);

  const book = result.items.find((item) => item.name === '坏书源');
  assert.equal(book.errors, 1);
  assert.match(book.issues[0].message, /缺少 bookSourceUrl/);

  const tvbox = result.items.find((item) => item.name === '缺 api 的 TVBox');
  assert.equal(tvbox.errors, 0);
  assert.match(tvbox.issues.map((item) => item.message).join('\n'), /缺少 api/);

  const proxy = result.items.find((item) => item.name === '坏代理规则');
  const proxyText = proxy.issues.map((item) => item.message).join('\n');
  assert.match(proxyText, /未知的规则 behavior/);
  assert.match(proxyText, /未识别的规则类型/);

  // 审计结果只包含 id/名称/类型和问题文本，不返回资源内容。
  assert.equal(JSON.stringify(result).includes('DOMAIN-SUFFIX'), false);
});
