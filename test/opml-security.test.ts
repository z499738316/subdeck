/*
 * W2-3 OPML 保留分支的解析边界与 XML 渲染安全测试：
 * 服务端只做 JSON 规范化 + 转义渲染，无 XML 解析/外部实体/DTD 展开面；
 * 覆盖实体样式字符串不二次解码、属性注入转义、控制字符、超大/深嵌套 JSON、
 * 原型污染键与无网络/文件访问静态边界。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  escapeXml,
  normalizeOpmlContent,
  renderOpmlXml,
  stripXmlControlCharacters,
} from '../src/shared/opml.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function feed(title: string, xmlUrl = 'https://a.example.test/feed', category?: string) {
  return { title, xmlUrl, ...(category ? { category } : {}) };
}

test('OPML 渲染：DTD/实体样式字符串与属性注入仅作为文本转义，不执行/不二次解码', () => {
  const title = '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>&amp;';
  const body = JSON.stringify({
    version: 1,
    title,
    feeds: [
      feed('<script>alert(1)</script>', 'https://a.example.test/f?x=1&y=2', '" onload="x'),
      feed('&amp; literal'),
    ],
  });
  const xml = renderOpmlXml(body);
  assert.ok(!xml.includes('<!DOCTYPE'), '输出不得出现原始 DTD');
  assert.ok(!xml.includes('<script>'), '输出不得出现原始标签');
  assert.ok(
    xml.includes(
      '&lt;!DOCTYPE x [&lt;!ENTITY e SYSTEM &quot;file:///etc/passwd&quot;&gt;]&gt;&amp;amp;',
    ),
  );
  assert.ok(xml.includes('text="&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.ok(xml.includes('text="&quot; onload=&quot;x"'));
  assert.ok(xml.includes('text="&amp;amp; literal"'), '既有实体样式字符串需再次转义');
  assert.ok(xml.includes('xmlUrl="https://a.example.test/f?x=1&amp;y=2"'));
  assert.equal(escapeXml('a&b<c>d"e\'f'), 'a&amp;b&lt;c&gt;d&quot;e&apos;f');
});

test('OPML 渲染：控制字符剥离与 CRLF/非法属性值不破坏输出', () => {
  assert.equal(stripXmlControlCharacters('a\u0000b\u0001c\td\ne\rf'), 'abc\td\ne\rf');
  const xml = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: `标题\u0000\u0008`,
      feeds: [feed('第一\n条', 'https://a.example.test/feed', '分类\u001f')],
    }),
  );
  assert.ok(!xml.includes('\u0000') && !xml.includes('\u0008') && !xml.includes('\u001f'));
  assert.ok(xml.includes('<title>标题</title>'));
  assert.ok(xml.includes('text="分类"'));
});

test('OPML 规范化：超深嵌套/超大字段/异常类型失败但不崩溃、不返回部分结果', () => {
  const deep = `${'['.repeat(20_000)}0${']'.repeat(20_000)}`;
  const deepResult = normalizeOpmlContent(deep);
  assert.ok(deepResult.errors.length > 0);
  assert.equal(deepResult.value, null);

  const bigTitle = normalizeOpmlContent(
    JSON.stringify({ version: 1, title: 'x'.repeat(100_000), feeds: [feed('a')] }),
  );
  assert.ok(bigTitle.errors.some((item) => item.includes('100')));
  assert.equal(bigTitle.value, null);

  const hugeUnknown = JSON.stringify({
    version: 1,
    title: 'ok',
    extra: 'y'.repeat(1024 * 1024),
    feeds: [feed('a', 'https://a.example.test/feed', 'c')],
  });
  const normalized = normalizeOpmlContent(hugeUnknown);
  assert.deepEqual(normalized.errors, []);
  assert.ok(normalized.value);
  assert.equal(normalized.value.includes('yyyy'), false);
});

test('OPML 原型污染防护：__proto__/constructor 字段不污染原型，输出仅含白名单字段', () => {
  const raw = JSON.stringify({
    version: 1,
    title: 'safe',
    ['__proto__']: { polluted: true },
    feeds: [
      {
        title: 'feed',
        xmlUrl: 'https://a.example.test/feed',
        ['__proto__']: { polluted: true },
        constructor: 'not-a-feed',
      },
    ],
  });
  const result = normalizeOpmlContent(raw);
  assert.deepEqual(result.errors, []);
  assert.ok(result.value);
  const parsed = JSON.parse(result.value) as { feeds: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(parsed.feeds[0]).sort(), ['title', 'xmlUrl']);
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
  const xml = renderOpmlXml(raw);
  assert.ok(!xml.includes('polluted'));
  assert.ok(xml.includes('text="feed"'));
});

test('OPML 静态边界：仅用 XMLBuilder 输出，禁止任何 XML 解析入口与网络/文件访问', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/shared/opml.ts'), 'utf8');
  for (const needle of [
    'DOMParser',
    'XMLParser',
    'XMLValidator',
    'parseFromString',
    'parseXml',
    'decodeXml',
    "from 'node:fs'",
    "from 'node:http'",
    "from 'node:https'",
    "from 'node:net'",
    'child_process',
    'eval(',
    'new Function',
  ]) {
    assert.equal(source.includes(needle), false, `opml.ts 不得包含 ${needle}`);
  }
  assert.match(
    source,
    /import\s*\{\s*XMLBuilder\s*\}\s*from\s*'fast-xml-parser'/,
    'opml.ts 只能从 fast-xml-parser 引入 XMLBuilder',
  );
  assert.equal((source.match(/from\s*'fast-xml-parser'/g) || []).length, 1);
  assert.match(source, /new\s+XMLBuilder\(/);
  assert.match(source, /\.build\(/);
  assert.match(source, /JSON\.parse\(/);
});
