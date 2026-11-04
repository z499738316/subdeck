import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-import-test-'));
process.env.DATA_DIR = dataDir;

const {
  convertRuleImportContent,
  importResourceFromUrl,
  normalizeImportUrl,
} = await import('../src/resource-import.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { db, findResourceById, insertResource } = await import('../src/db.js');
const { HttpError } = await import('../src/errors.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function encrypt2423(plain, key, iv) {
  const cipher = crypto.createCipheriv(
    'aes-128-cbc',
    Buffer.from((key + '0'.repeat(16)).slice(0, 16), 'utf8'),
    Buffer.from((iv + '0'.repeat(16)).slice(0, 16), 'utf8')
  );
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([
    Buffer.from(`$#${key}#$`, 'utf8'),
    ciphertext,
    Buffer.from(iv, 'utf8'),
  ]).toString('hex');
}

function textResponse(value) {
  return new Response(value, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

test('GitHub blob / raw 页面地址自动转换为 raw.githubusercontent.com', () => {
  assert.equal(
    normalizeImportUrl('https://github.com/kooofu/yueduyuan/blob/main/%E5%B0%8F%E8%AF%B4.json'),
    'https://raw.githubusercontent.com/kooofu/yueduyuan/main/%E5%B0%8F%E8%AF%B4.json'
  );
  assert.equal(
    normalizeImportUrl('https://www.github.com/owner/repo/raw/main/source.json'),
    'https://raw.githubusercontent.com/owner/repo/main/source.json'
  );
  assert.equal(
    normalizeImportUrl('https://raw.githubusercontent.com/owner/repo/main/source.json'),
    'https://raw.githubusercontent.com/owner/repo/main/source.json'
  );
  assert.equal(
    normalizeImportUrl('https://example.com/owner/repo/blob/main/source.json'),
    'https://example.com/owner/repo/blob/main/source.json'
  );
});

test('YAML payload 规则会转换为逐行内容', () => {
  const content = convertRuleImportContent(
    'payload:\n  - "DOMAIN-SUFFIX,a.example,PROXY"\n  - DOMAIN,b.example,DIRECT\n'
  );
  assert.equal(content, 'DOMAIN-SUFFIX,a.example,PROXY\nDOMAIN,b.example,DIRECT\n');
});

test('纯文本规则保留内容并补齐结尾换行', () => {
  assert.equal(
    convertRuleImportContent('DOMAIN-SUFFIX,a.example,PROXY'),
    'DOMAIN-SUFFIX,a.example,PROXY\n'
  );
  assert.throws(
    () => convertRuleImportContent('<!doctype html><html></html>'),
    (err) => err instanceof HttpError && err.status === 502
  );
  assert.throws(
    () => convertRuleImportContent('  \n\n'),
    (err) => err instanceof HttpError && err.status === 502
  );
});

test('资源来源链接只接受合法的 http/https 地址', () => {
  const base = {
    name: '来源测试',
    slug: 'source-test',
    kind: 'raw',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
  };

  const valid = normalizeResourceInput({
    ...base,
    sourceUrl: 'https://example.com/config.json',
  });
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.value.sourceUrl, 'https://example.com/config.json');

  assert.match(
    normalizeResourceInput({ ...base, sourceUrl: 'not-a-url' }).errors.join('\n'),
    /不是合法的 URL/
  );
  assert.match(
    normalizeResourceInput({ ...base, sourceUrl: 'ftp://example.com/a.txt' }).errors.join('\n'),
    /只支持 http\/https/
  );
  assert.match(
    normalizeResourceInput({ ...base, sourceUrl: 'https://user:pass@example.com/a.txt' }).errors.join('\n'),
    /不能包含账号密码/
  );
});

test('sourceUrl 会随资源保存并在更新时保留', () => {
  const resource = insertResource({
    slug: 'imported-source',
    name: '导入来源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'DOMAIN-SUFFIX,a.example,PROXY\n',
    sourceUrl: 'https://example.com/rules.list',
    accessToken: '',
    enabled: true,
  });
  assert.equal(resource.sourceUrl, 'https://example.com/rules.list');
  assert.equal(findResourceById(resource.id).sourceUrl, 'https://example.com/rules.list');
});

test('从链接导入纯文本规则', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return textResponse('DOMAIN-SUFFIX,example.com,PROXY\n');
  };

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/lists/rules.list',
    kind: 'rules',
    ruleType: 'proxy',
  });

  assert.equal(result.kind, 'rules');
  assert.equal(result.ruleType, 'proxy');
  assert.equal(result.format, 'text');
  assert.equal(result.content, 'DOMAIN-SUFFIX,example.com,PROXY\n');
  assert.equal(result.suggestedName, 'rules');
  assert.equal(calls.length, 1);
});

test('从链接导入 2423 加密的 TVBox 源并输出标准 JSON', async () => {
  const plain = JSON.stringify({
    sites: [{ key: 'demo', name: '示例', type: 0, api: 'http://example.com/api' }],
  });
  const payload = encrypt2423(plain, 'testkey', 'abcdefghijklm');
  globalThis.fetch = async () => textResponse(payload);

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/tvbox/encrypted.json',
    kind: 'tvbox_json',
  });

  assert.equal(result.decodedKind, '2423');
  const parsed = JSON.parse(result.content);
  assert.equal(parsed.sites[0].key, 'demo');
  assert.equal(result.suggestedName, 'encrypted');
});

test('从链接导入带原始控制字符的 TVBox 源并输出合法 JSON', async () => {
  globalThis.fetch = async () =>
    textResponse(
      '{"sites":[{"key":"demo","name":"示例","api":"http://example.com/api","ext":{"简介":"第一行\r\n第二行"}}]}'
    );

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/tvbox/control.json',
    kind: 'tvbox_json',
  });

  const parsed = JSON.parse(result.content);
  assert.equal(parsed.sites[0].ext['简介'], '第一行\r\n第二行');
});

test('从链接导入 TVBox 多仓并解析相对子地址', async () => {
  globalThis.fetch = async () =>
    textResponse(
      JSON.stringify({
        urls: [
          { name: '单资源 A', url: './a.json' },
          { name: '单资源 B', url: 'https://cdn.example.com/b.json' },
        ],
      })
    );

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/tvbox/index.json',
    kind: 'tvbox_json',
  });

  assert.deepEqual(JSON.parse(result.content).urls, [
    { name: '单资源 A', url: 'https://1.1.1.1/tvbox/a.json' },
    { name: '单资源 B', url: 'https://cdn.example.com/b.json' },
  ]);
});

test('导入 TVBox 源时按最终地址解析相对 jar', async () => {
  globalThis.fetch = async () =>
    textResponse(
      JSON.stringify({
        spider: 'spider.jar',
        sites: [
          {
            key: 'demo',
            name: '示例',
            type: 3,
            api: 'http://example.com/api',
            jar: './site.jar',
          },
        ],
      })
    );

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/tvbox/config.json',
    kind: 'tvbox_json',
  });

  const parsed = JSON.parse(result.content);
  assert.equal(parsed.spider, 'https://1.1.1.1/tvbox/spider.jar');
  assert.equal(parsed.sites[0].jar, 'https://1.1.1.1/tvbox/site.jar');
});

test('导入链接拒绝内网地址和未知类型', async () => {
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    return textResponse('x');
  };

  await assert.rejects(
    importResourceFromUrl({ url: 'http://127.0.0.1/secret.txt', kind: 'raw' }),
    (err) => err instanceof HttpError && err.status === 400 && /内网/.test(err.message)
  );
  assert.equal(fetched, false);

  await assert.rejects(
    importResourceFromUrl({ url: 'https://example.com/a.txt', kind: 'unknown' }),
    (err) => err instanceof HttpError && err.status === 400
  );
});
