/*
 * DEP-P1 OPML：fast-xml-parser XMLBuilder 负责 XML 输出；
 * 规范化/限制/容错/转义/逐字节兼容与无 XML 解析入口。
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

test('OPML 输出逐字节：空清单/回退标题/单 feed/分类顺序', () => {
  assert.equal(
    renderOpmlXml('{broken', { fallbackTitle: '备用标题' }),
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<opml version="2.0">\n' +
      '  <head>\n' +
      '    <title>备用标题</title>\n' +
      '  </head>\n' +
      '  <body>\n' +
      '  </body>\n' +
      '</opml>\n',
  );
  const one = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: '标题 & <X>',
      feeds: [{ title: 'Feed & <B>', xmlUrl: 'https://a.example/feed?x=1&y=2' }],
    }),
  );
  assert.equal(
    one,
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<opml version="2.0">\n' +
      '  <head>\n' +
      '    <title>标题 &amp; &lt;X&gt;</title>\n' +
      '  </head>\n' +
      '  <body>\n' +
      '    <outline type="rss" text="Feed &amp; &lt;B&gt;" title="Feed &amp; &lt;B&gt;" xmlUrl="https://a.example/feed?x=1&amp;y=2"/>\n' +
      '  </body>\n' +
      '</opml>\n',
  );
  const grouped = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: '分组',
      feeds: [
        { title: '无分类', xmlUrl: 'https://u.example/feed' },
        { title: 'a1', xmlUrl: 'https://a1.example/feed', category: 'A' },
        { title: 'b1', xmlUrl: 'https://b1.example/feed', category: 'B' },
        { title: 'a2', xmlUrl: 'https://a2.example/feed', category: 'A' },
      ],
    }),
  );
  assert.ok(grouped.indexOf('无分类') < grouped.indexOf('text="A"'));
  assert.ok(grouped.indexOf('a1') < grouped.indexOf('a2'));
  assert.ok(grouped.indexOf('a2') < grouped.indexOf('b1'));
  assert.equal((grouped.match(/text="A"/g) || []).length, 1);
  assert.ok(grouped.includes('    <outline text="A" title="A">\n'));
  assert.ok(grouped.includes('      <outline type="rss"'));
});

test('OPML 转义/控制字符/属性注入/DTD 文本不展开、不出现原始标签', () => {
  const title = '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>&amp;';
  const xml = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: `A\u0000\u0008\tB & < > " ' ${title}`,
      feeds: [
        {
          title: '<script>alert(1)</script>',
          xmlUrl: 'https://a.example/f?x=1&y=2',
          category: '" onload="x',
          htmlUrl: 'https://a.example/?a=1&b=2',
        },
        { title: '&amp; literal', xmlUrl: 'https://b.example/feed' },
      ],
    }),
  );
  assert.ok(!xml.includes('\u0000') && !xml.includes('\u0008'));
  assert.ok(!xml.includes('<!DOCTYPE'));
  assert.ok(!xml.includes('<script>'));
  assert.ok(
    xml.includes(
      '&lt;!DOCTYPE x [&lt;!ENTITY e SYSTEM &quot;file:///etc/passwd&quot;&gt;]&gt;&amp;amp;',
    ),
  );
  assert.ok(xml.includes('text="&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.ok(xml.includes('text="&quot; onload=&quot;x"'));
  assert.ok(xml.includes('title="&quot; onload=&quot;x"'));
  assert.ok(xml.includes('text="&amp;amp; literal"'));
  assert.ok(xml.includes('xmlUrl="https://a.example/f?x=1&amp;y=2"'));
  assert.ok(xml.includes('htmlUrl="https://a.example/?a=1&amp;b=2"'));
  assert.equal(escapeXml('a&b<c>d"e\'f'), 'a&amp;b&lt;c&gt;d&quot;e&apos;f');
  assert.equal(stripXmlControlCharacters('a\u0000b\u000bc\td\ne\rf'), 'abc\td\ne\rf');
  assert.equal(stripXmlControlCharacters('x￾￿y'), 'xy');
});

test('OPML 规范化/限制/容错保持：超限/非法 URL/userinfo/去重/损坏内容', () => {
  const tooMany = normalizeOpmlContent(
    JSON.stringify({
      version: 1,
      title: 't',
      feeds: Array.from({ length: 501 }, (_, index) => ({
        title: `f${index}`,
        xmlUrl: `https://e.example/${index}.xml`,
      })),
    }),
  );
  assert.ok(tooMany.errors.some((item) => item.includes('500')));
  assert.equal(tooMany.value, null);
  const badUrl = normalizeOpmlContent(
    JSON.stringify({
      version: 1,
      title: 't',
      feeds: [{ title: 'x', xmlUrl: 'https://u:p@e.example/feed' }],
    }),
  );
  assert.ok(badUrl.errors.some((item) => item.includes('账号密码')));
  const duplicate = normalizeOpmlContent(
    JSON.stringify({
      version: 1,
      title: 't',
      feeds: [
        { title: 'first', xmlUrl: 'https://e.example/feed' },
        { title: 'second', xmlUrl: 'https://e.example/feed' },
      ],
    }),
  );
  assert.equal(duplicate.duplicates, 1);
  assert.ok(duplicate.value?.includes('first'));
  assert.ok(!duplicate.value?.includes('second'));
  const badJson = renderOpmlXml('{broken', { fallbackTitle: '' });
  assert.ok(badJson.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'));
  assert.ok(badJson.includes('<title>订阅清单</title>'));
  assert.ok(badJson.endsWith('</opml>\n'));
  const proto = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: 'safe',
      ['__proto__']: { polluted: true },
      feeds: [{ title: 'feed', xmlUrl: 'https://e.example/feed', ['__proto__']: { x: 1 } }],
    }),
  );
  assert.ok(!proto.includes('polluted'));
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
});

test('OPML 静态：仅 XMLBuilder 渲染、无 XMLParser/解析入口与网络文件访问', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/shared/opml.ts'), 'utf8');
  assert.match(
    source,
    /import\s*\{\s*XMLBuilder\s*\}\s*from\s*'fast-xml-parser'/,
    '必须使用 fast-xml-parser XMLBuilder',
  );
  assert.match(source, /new\s+XMLBuilder\(/);
  assert.match(source, /\.build\(/);
  for (const needle of [
    'XMLParser',
    'XMLValidator',
    'DOMParser',
    'parseFromString',
    'decodeXml',
    'node:fs',
    'node:http',
    'node:https',
    'node:net',
    'child_process',
    'eval(',
    'new Function',
  ]) {
    assert.equal(source.includes(needle), false, `不得包含 ${needle}`);
  }
});
