import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeOpmlContent,
  opmlStats,
  renderOpmlXml,
  stripXmlControlCharacters,
} from '../src/shared/opml.js';

type FeedExtra = { category?: string; htmlUrl?: string };
type Feed = { title: string; xmlUrl: string; category?: string; htmlUrl?: string };
type OpmlContent = { version: number; title: string; feeds: Feed[] };

function feed(title: string, xmlUrl: string, extra: FeedExtra = {}): Feed {
  return { title, xmlUrl, ...extra };
}

function baseContent(overrides: Partial<OpmlContent> = {}) {
  return {
    version: 1,
    title: '家庭订阅',
    feeds: [
      feed('少数派', 'https://sspai.com/feed', { category: '科技', htmlUrl: 'https://sspai.com' }),
      feed('阮一峰', 'https://www.ruanyifeng.com/blog/atom.xml', { category: '科技' }),
      feed('新闻', 'https://news.example/rss', { category: '资讯' }),
      feed('无分类', 'https://none.example/feed'),
    ],
    ...overrides,
  };
}

/** 极简 XML 良构检查：只覆盖 OPML 输出的标签/属性子集。 */
function assertWellFormedXml(xml: string) {
  const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
  const stack: string[] = [];
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)((?:\s+[A-Za-z][A-Za-z0-9:-]*="[^"]*")*)\s*(\/?)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(body))) {
    const between = body.slice(lastIndex, match.index);
    assert.ok(!between.includes('<') && !between.includes('>'), `标签之间存在裸尖括号: ${between}`);
    lastIndex = tagRe.lastIndex;
    const [, closing, name, , selfClosing] = match;
    if (closing) {
      assert.equal(stack.pop(), name, `结束标签不匹配: ${name}`);
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  assert.equal(body.slice(lastIndex).includes('<'), false, '存在未匹配的标签');
  assert.deepEqual(stack, []);
}

test('合法清单归一化：去重保留首次、去空白、分类/URL 可选字段', () => {
  const content = baseContent({
    feeds: [
      feed(' 少数派 ', ' https://sspai.com/feed ', { category: ' 科技 ' }),
      feed('重复', 'https://sspai.com/feed', { category: '其他' }),
      feed('无分类', 'https://none.example/feed', { htmlUrl: 'https://none.example' }),
    ],
  });
  const result = normalizeOpmlContent(JSON.stringify(content));
  assert.deepEqual(result.errors, []);
  assert.equal(result.duplicates, 1);
  assert.match(result.warnings.join(''), /去重 1 条/);
  assert.ok(result.value, '规范化必须成功');
  const parsed = JSON.parse(result.value);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.feeds.length, 2);
  assert.deepEqual(parsed.feeds[0], {
    title: '少数派',
    xmlUrl: 'https://sspai.com/feed',
    category: '科技',
  });
  assert.deepEqual(parsed.feeds[1], {
    title: '无分类',
    xmlUrl: 'https://none.example/feed',
    htmlUrl: 'https://none.example',
  });
});

test('空列表、非法 URL、超长标题、userinfo 均返回字段级错误', () => {
  const empty = normalizeOpmlContent(JSON.stringify(baseContent({ feeds: [] })));
  assert.ok(empty.errors.length > 0);
  assert.equal(empty.errorDetails[0].field, 'feeds');

  for (const url of ['ftp://example.com/feed', 'https://user:pass@example.com/feed', 'not-a-url']) {
    const result = normalizeOpmlContent(
      JSON.stringify(baseContent({ feeds: [feed('坏地址', url)] })),
    );
    assert.ok(result.errors.length > 0, url);
    assert.match(result.errors.join(' '), /http|账号密码|URL/);
  }

  const longTitle = normalizeOpmlContent(JSON.stringify(baseContent({ title: 'x'.repeat(101) })));
  assert.match(longTitle.errors.join(' '), /100/);

  const longFeedTitle = normalizeOpmlContent(
    JSON.stringify(baseContent({ feeds: [feed('x'.repeat(101), 'https://a.example/feed')] })),
  );
  assert.match(longFeedTitle.errors.join(' '), /100/);

  const longCategory = normalizeOpmlContent(
    JSON.stringify(
      baseContent({
        feeds: [feed('A', 'https://a.example/feed', { category: 'x'.repeat(51) })],
      }),
    ),
  );
  assert.match(longCategory.errors.join(' '), /分类/);

  const tooMany = normalizeOpmlContent(
    JSON.stringify(
      baseContent({
        feeds: Array.from({ length: 501 }, (_, index) =>
          feed(`feed-${index}`, `https://example.com/${index}.xml`),
        ),
      }),
    ),
  );
  assert.match(tooMany.errors.join(' '), /500/);
});

test('OPML 2.0 渲染：分类嵌套、字段、XML 转义与非法控制字符', () => {
  const content = JSON.stringify({
    version: 1,
    title: `A & < > " '`,
    feeds: [
      feed(`Tech & <news>`, 'https://a.example/feed?x=1&y=2', {
        category: `分类 "A" & <B>`,
        htmlUrl: 'https://a.example/?a=1&b=2',
      }),
      feed(`第二\x01条`, 'https://b.example/feed', { category: '资讯' }),
      feed('无分类', 'https://c.example/feed'),
    ],
  });
  const xml = renderOpmlXml(content);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<opml version="2\.0">/);
  assert.match(xml, /<head>\s*<title>A &amp; &lt; &gt; &quot; &apos;<\/title>/);
  assert.match(
    xml,
    /<outline text="分类 &quot;A&quot; &amp; &lt;B&gt;" title="分类 &quot;A&quot; &amp; &lt;B&gt;">/,
  );
  assert.match(xml, /<outline type="rss" text="Tech &amp; &lt;news&gt;"/);
  assert.match(xml, /xmlUrl="https:\/\/a\.example\/feed\?x=1&amp;y=2"/);
  assert.match(xml, /htmlUrl="https:\/\/a\.example\/\?a=1&amp;b=2"/);
  assert.ok(xml.includes('第二条'));
  assert.ok(!xml.includes('\x01'));
  assert.equal((xml.match(/<outline /g) || []).length, 5); // 2 个分类 + 3 个 feed
  assertWellFormedXml(xml);
});

test('分类按首次出现顺序分组，无分类 feed 排在最前，保持源顺序', () => {
  const xml = renderOpmlXml(
    JSON.stringify({
      version: 1,
      title: '顺序',
      feeds: [
        feed('a1', 'https://a1.example/feed', { category: 'A' }),
        feed('u1', 'https://u1.example/feed'),
        feed('b1', 'https://b1.example/feed', { category: 'B' }),
        feed('a2', 'https://a2.example/feed', { category: 'A' }),
      ],
    }),
  );
  assert.ok(xml.indexOf('u1') < xml.indexOf('A'));
  // 分类按首次出现顺序：A 组（a1、a2）在 B 组（b1）之前。
  assert.ok(xml.indexOf('a1') < xml.indexOf('a2'));
  assert.ok(xml.indexOf('a2') < xml.indexOf('b1'));
  assert.equal((xml.match(/text="A"/g) || []).length, 1);
  assertWellFormedXml(xml);
});

test('损坏/空内容仍输出合法 OPML，统计为 0', () => {
  const xml = renderOpmlXml('{broken', { fallbackTitle: '备用标题' });
  assert.match(xml, /<title>备用标题<\/title>/);
  assertWellFormedXml(xml);
  assert.deepEqual(opmlStats('{broken'), { feeds: 0, categories: 0, entries: 0 });
  assert.equal(stripXmlControlCharacters('a\u0000b\u000bc\td'), 'abc\td');
});

test('空内容与空 feeds 渲染合法 OPML XML（导出与保存口径一致）', () => {
  for (const raw of [
    '',
    JSON.stringify({ version: 1, title: '', feeds: [] }),
    JSON.stringify({ version: 1, title: '空清单', feeds: [] }),
    '{broken',
  ]) {
    const xml = renderOpmlXml(raw, { fallbackTitle: '备用标题' });
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(xml, /<opml version="2\.0">/);
    assert.match(xml, /<title>/);
    assert.match(xml, /<\/opml>\n$/);
    assertWellFormedXml(xml);
  }
});
