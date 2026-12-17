import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OPML_CATEGORY_MAX,
  OPML_MAX_CATEGORIES,
  OPML_MAX_FEEDS,
  OPML_TITLE_MAX,
  OPML_URL_MAX,
  OPML_XML_MAX_NODES,
  opmlToXml,
  parseOpmlImport,
  parseOpmlXml,
  serializeOpml,
  serializeOpmlEditor,
  type OpmlDoc,
} from './opml-content';

const VALID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!-- comment before root -->
<?pi ignore?>
<opml version="2.0">
  <head><title>我的 &amp; 清单</title></head>
  <body>
    <outline text="A &amp; &lt;B&gt; &quot;Q&quot; &#x27;S&#x27;" title="A &amp; &lt;B&gt; &quot;Q&quot; &#x27;S&#x27;" xmlUrl="https://a.example/feed?x=1&amp;y=2" htmlUrl="https://a.example" type="rss" extra="ignored" />
    <outline text="未分类">
      <outline text="Flat" xmlUrl="https://flat.example/feed" />
    </outline>
    <outline text="科技">
      <outline text="RSS" xmlUrl="https://rss.example/feed" htmlUrl="https://rss.example" />
      <outline text="子分类">
        <outline text="Nested" xmlUrl="https://nested.example/feed" />
      </outline>
    </outline>
    <outline text="无地址的叶子" />
    <unknown><outline text="Ignored" xmlUrl="https://ignored.example/feed" /></unknown>
  </body>
</opml>`;

const EXPECTED_XML_OUTPUT = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>A &amp; &lt; &gt; &quot; &apos;</title>
  </head>
  <body>
    <outline type="rss" text="无分类" title="无分类" xmlUrl="https://c.example/feed"/>
    <outline text="分类 &quot;A&quot; &amp; &lt;B&gt;" title="分类 &quot;A&quot; &amp; &lt;B&gt;">
      <outline type="rss" text="Tech &amp; &lt;news&gt;" title="Tech &amp; &lt;news&gt;" xmlUrl="https://a.example/feed?x=1&amp;y=2" htmlUrl="https://a.example/?a=1&amp;b=2"/>
    </outline>
    <outline text="资讯" title="资讯">
      <outline type="rss" text="第二条" title="第二条" xmlUrl="https://b.example/feed"/>
    </outline>
  </body>
</opml>
`;

function feedXml(
  index: number,
  attrs: { title?: string; url?: string; category?: string } = {},
): string {
  const title = attrs.title ?? `feed-${index}`;
  const url = attrs.url ?? `https://example.com/${index}.xml`;
  const outline = `<outline text="${title}" title="${title}" xmlUrl="${url}"/>`;
  return attrs.category ? `<outline text="${attrs.category}">${outline}</outline>` : outline;
}

function opmlXml(body: string, title = '清单'): string {
  return `<opml version="2.0"><head><title>${title}</title></head><body>${body}</body></opml>`;
}

function errorText(result: ReturnType<typeof parseOpmlXml>): string {
  return result.ok ? '' : result.errors.join('；');
}

function readParserSource(): string {
  const candidates = [
    'web/src/pages/resources/editor/opml-content.ts',
    'src/pages/resources/editor/opml-content.ts',
  ].map((rel) => path.resolve(process.cwd(), rel));
  const found = candidates.find((candidate) => existsSync(candidate));
  return found ? readFileSync(found, 'utf8') : '';
}

function spyNetwork() {
  const fetchSpy = vi.fn(() => {
    throw new Error('network forbidden');
  });
  const xhrSpy = vi.fn(() => {
    throw new Error('xhr forbidden');
  });
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('XMLHttpRequest', xhrSpy);
  return { fetchSpy, xhrSpy };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OPML XML 解析（客户端 DOMParser）', () => {
  it('解析标题、分类嵌套、实体解码与未知元素容忍', () => {
    const network = spyNetwork();
    const result = parseOpmlXml(VALID_XML);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toBe(0);
    expect(result.doc.title).toBe('我的 & 清单');
    expect(result.doc.feeds).toEqual([
      {
        title: `A & <B> "Q" 'S'`,
        xmlUrl: 'https://a.example/feed?x=1&y=2',
        htmlUrl: 'https://a.example',
      },
      { title: 'Flat', xmlUrl: 'https://flat.example/feed', category: '未分类' },
      {
        title: 'RSS',
        xmlUrl: 'https://rss.example/feed',
        htmlUrl: 'https://rss.example',
        category: '科技',
      },
      { title: 'Nested', xmlUrl: 'https://nested.example/feed', category: '科技 / 子分类' },
    ]);
    expect(result.doc.version).toBe(1);
    expect(network.fetchSpy).not.toHaveBeenCalled();
    expect(network.xhrSpy).not.toHaveBeenCalled();
  });

  it('按 xmlUrl 去重保留首次出现并返回 removed', () => {
    const body = [
      feedXml(1, { title: 'First', url: ' https://dup.example/feed ' }),
      feedXml(2, { title: 'Second', url: 'https://dup.example/feed' }),
      feedXml(3, { title: 'Third', url: 'https://other.example/feed' }),
      feedXml(4, { title: 'Fourth', url: 'https://dup.example/feed' }),
    ].join('');
    const result = parseOpmlXml(opmlXml(body));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toBe(2);
    expect(result.doc.feeds.map((feed) => feed.title)).toEqual(['First', 'Third']);
  });

  it('空 body 与仅注释的 body 都返回合法空清单', () => {
    for (const body of ['', '<!-- nothing -->']) {
      const result = parseOpmlXml(opmlXml(body, ''));
      expect(result).toEqual({ ok: true, doc: { version: 1, title: '', feeds: [] }, removed: 0 });
    }
  });

  it('feed 标题优先 title 属性，其次 text；忽略无 xmlUrl 叶子', () => {
    const body =
      '<outline title="TitleAttr" text="TextAttr" xmlUrl="https://a.example/feed"/>' +
      '<outline text="OnlyText" xmlUrl="https://b.example/feed"/>' +
      '<outline text="Leaf" /> <outline text="Leaf2"><not-outline/></outline>';
    const result = parseOpmlXml(opmlXml(body));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.feeds.map((feed) => feed.title)).toEqual(['TitleAttr', 'OnlyText']);
  });
});

describe('OPML XML 安全拒绝', () => {
  it('解析前拒绝 DTD/ENTITY（大小写与空白变体）且不调用 DOMParser/网络', () => {
    const parserSpy = vi.fn(() => {
      throw new Error('DOMParser must not be called');
    });
    vi.stubGlobal('DOMParser', parserSpy);
    const network = spyNetwork();
    const variants = [
      '<!DOCTYPE opml SYSTEM "http://evil.example/a.dtd"><opml/>',
      '<! doctype opml><opml/>',
      '<!ENTITY xxe SYSTEM "file:///etc/passwd"><opml/>',
      '<! entity xxe "boom"><opml/>',
    ];
    for (const raw of variants) {
      const result = parseOpmlXml(raw);
      expect(result).toEqual({ ok: false, errors: ['文件包含 DTD 或 ENTITY，无法导入'] });
    }
    expect(parserSpy).not.toHaveBeenCalled();
    expect(network.fetchSpy).not.toHaveBeenCalled();
    expect(network.xhrSpy).not.toHaveBeenCalled();
  });

  it('畸形 XML/未定义实体返回固定中文错误，不回显 parsererror 或原文', () => {
    for (const raw of ['<opml><body>', 'not xml', '<opml>&undefined;</opml>', '<a><b></a>']) {
      const result = parseOpmlXml(raw);
      expect(result).toEqual({ ok: false, errors: ['无法解析 OPML XML，请检查文件格式'] });
    }
  });

  it('要求 opml 根与 body 结构', () => {
    expect(errorText(parseOpmlXml('<rss><channel/></rss>'))).toContain('opml');
    expect(errorText(parseOpmlXml('<opml version="2.0"><head/></opml>'))).toContain('body');
  });
});

describe('OPML XML 安全拒绝：字段限制与资源上限', () => {
  it('非 http(s)、凭据 URL、超长 URL/分类/标题与空标题给出明确错误', () => {
    const cases: Array<[string, RegExp]> = [
      [feedXml(1, { url: 'ftp://example.com/feed' }), /第 1 条 feed 地址必须是 http\(s\)/],
      [feedXml(1, { url: 'https://u:p@example.com/feed' }), /不能包含凭据/],
      [feedXml(1, { url: `https://example.com/${'a'.repeat(OPML_URL_MAX)}` }), /1000/],
      [feedXml(1, { category: 'x'.repeat(OPML_CATEGORY_MAX + 1) }), /50/],
      [feedXml(1, { title: 'x'.repeat(OPML_TITLE_MAX + 1) }), /100/],
      ['<outline xmlUrl="https://a.example/feed"/>', /标题不能为空/],
    ];
    for (const [body, pattern] of cases) {
      expect(errorText(parseOpmlXml(opmlXml(body)))).toMatch(pattern);
    }
    const longTitle = errorText(parseOpmlXml(opmlXml(feedXml(1), 'x'.repeat(OPML_TITLE_MAX + 1))));
    expect(longTitle).toContain(`OPML 标题不能超过 ${OPML_TITLE_MAX} 个字符`);
    expect(errorText(parseOpmlXml(opmlXml(feedXml(1), '')))).toContain('OPML 标题不能为空');
  });

  it('超过 4 MB 的 UTF-8 内容与超过 500 条 Feed 被拒绝', () => {
    const big = `${opmlXml('')}${'中'.repeat(1_400_000)}`;
    expect(parseOpmlXml(big)).toEqual({
      ok: false,
      errors: ['文件超过 4 MB，请先在本地精简后再导入'],
    });
    const body = Array.from({ length: OPML_MAX_FEEDS + 1 }, (_, index) => feedXml(index)).join('');
    expect(errorText(parseOpmlXml(opmlXml(body)))).toContain(`Feed 最多 ${OPML_MAX_FEEDS} 条`);
  });

  it('拒绝过深分类嵌套与超量节点', () => {
    const open = Array.from({ length: 20 }, (_, index) => `<outline text="c${index}">`).join('');
    const close = '</outline>'.repeat(20);
    const deep = `${open}${feedXml(1)}${close}`;
    expect(errorText(parseOpmlXml(opmlXml(deep)))).toContain('分类层级不能超过 10 层');
    const many = Array.from(
      { length: OPML_XML_MAX_NODES + 1 },
      (_, index) => `<outline text="n${index}"/>`,
    ).join('');
    expect(errorText(parseOpmlXml(opmlXml(many)))).toContain('节点数不能超过 5000 个');
  });

  it('解析路径源码无网络请求与 HTML 注入 API', () => {
    const source = readParserSource();
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/XMLHttpRequest|innerHTML|dangerouslySetInnerHTML/);
    expect(source).toMatch(/<\\s\*!\\s\*\(\?:DOCTYPE\|ENTITY\)/);
  });
});

describe('OPML 导入（XML / content JSON 归一）', () => {
  it('XML 导入写出规范 content JSON，与 serializeOpml 形状一致', () => {
    const result = parseOpmlImport(VALID_XML);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toBe(0);
    expect(result.content).toBe(serializeOpml(result.doc));
    expect(result.content).toBe(
      JSON.stringify({
        version: 1,
        title: '我的 & 清单',
        feeds: result.doc.feeds,
      }),
    );
  });

  it('content JSON 导入保留兼容裁剪、去重并校验 URL', () => {
    const json = JSON.stringify({
      title: 't'.repeat(120),
      feeds: [
        { title: ' A ', xmlUrl: ' https://a.example/feed ', category: ' 科技 ', htmlUrl: ' ' },
        { title: 'B', xmlUrl: 'https://a.example/feed', category: '其他' },
        { title: 'C', xmlUrl: 'https://b.example/feed', category: 'c'.repeat(80) },
      ],
    });
    const result = parseOpmlImport(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toBe(1);
    const parsed = JSON.parse(result.content) as OpmlDoc;
    expect(parsed.title).toHaveLength(OPML_TITLE_MAX);
    expect(parsed.feeds).toEqual([
      { title: 'A', xmlUrl: 'https://a.example/feed', category: '科技' },
      { title: 'C', xmlUrl: 'https://b.example/feed', category: 'c'.repeat(OPML_CATEGORY_MAX) },
    ]);
    const invalid = parseOpmlImport(
      JSON.stringify({ title: 't', feeds: [{ title: 'x', xmlUrl: 'ftp://a.example' }] }),
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.errors.join('')).toContain('必须是 http(s)');
    const broken = parseOpmlImport('{broken');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.errors[0]).toContain('不是合法的 OPML JSON');
    const tooMany = parseOpmlImport(
      JSON.stringify({
        title: 't',
        feeds: Array.from({ length: OPML_MAX_FEEDS + 1 }, (_, index) => ({
          title: `f${index}`,
          xmlUrl: `https://example.com/${index}`,
        })),
      }),
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.errors).toContain(`Feed 最多 ${OPML_MAX_FEEDS} 条`);
  });
});

describe('OPML 导入边界（parseOpmlImport）', () => {
  it('DTD 与超限 XML 在 parseOpmlImport 同样失败', () => {
    const dtd = parseOpmlImport('<!DOCTYPE opml><opml><body/></opml>');
    expect(dtd).toEqual({ ok: false, errors: ['文件包含 DTD 或 ENTITY，无法导入'] });
    const deep = parseOpmlImport(opmlXml(feedXml(1, { url: 'ftp://a.example/feed' })));
    expect(deep.ok).toBe(false);
  });
});

describe('OPML 2.0 导出与后端 renderOpmlXml 语义一致', () => {
  it('固定夹具输出与后端一致的完整 XML：转义、控制字符、分类分组与顺序', () => {
    const doc: OpmlDoc = {
      version: 1,
      title: `A & < > " '`,
      feeds: [
        {
          title: `Tech & <news>`,
          xmlUrl: 'https://a.example/feed?x=1&y=2',
          htmlUrl: 'https://a.example/?a=1&b=2',
          category: `分类 "A" & <B>`,
        },
        {
          title: `第二\x01条`,
          xmlUrl: 'https://b.example/feed',
          category: '资讯',
        },
        { title: '无分类', xmlUrl: 'https://c.example/feed' },
      ],
    };
    expect(opmlToXml(doc)).toBe(EXPECTED_XML_OUTPUT);
    expect(opmlToXml(doc).endsWith('</opml>\n')).toBe(true);
    expect(opmlToXml(doc)).not.toContain('\x01');
  });

  it('空清单输出合法 XML，标题可回退 fallbackTitle 或默认值', () => {
    expect(opmlToXml({ version: 1, title: '', feeds: [] })).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<opml version="2.0">\n' +
        '  <head>\n' +
        '    <title>订阅清单</title>\n' +
        '  </head>\n' +
        '  <body>\n' +
        '  </body>\n' +
        '</opml>\n',
    );
    expect(opmlToXml({ version: 1, title: '  ', feeds: [] }, { fallbackTitle: '备用' })).toContain(
      '<title>备用</title>',
    );
  });
});

describe('OPML 导出过滤与往返', () => {
  it('跳过缺标题或地址的 feed，保持分类首次出现顺序与组内顺序', () => {
    const xml = opmlToXml({
      version: 1,
      title: '顺序',
      feeds: [
        { title: 'a1', xmlUrl: 'https://a1.example/feed', category: 'A' },
        { title: '', xmlUrl: 'https://skip.example/feed' },
        { title: 'skip', xmlUrl: '' },
        { title: 'u1', xmlUrl: 'https://u1.example/feed' },
        { title: 'b1', xmlUrl: 'https://b1.example/feed', category: 'B' },
        { title: 'a2', xmlUrl: 'https://a2.example/feed', category: 'A' },
      ],
    });
    expect(xml).not.toContain('skip');
    expect(xml.indexOf('u1')).toBeLessThan(xml.indexOf('text="A"'));
    expect(xml.indexOf('a1')).toBeLessThan(xml.indexOf('a2'));
    expect(xml.indexOf('a2')).toBeLessThan(xml.indexOf('b1'));
    expect((xml.match(/text="A"/g) || []).length).toBe(1);
  });

  it('解析后的 XML 可再次导出，实体与控制字符保持转义', () => {
    const parsed = parseOpmlXml(VALID_XML);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const exported = opmlToXml(parsed.doc);
    expect(exported).toContain('<title>我的 &amp; 清单</title>');
    expect(exported).toContain('text="Nested"');
    expect(exported).toContain('text="科技 / 子分类"');
    expect(exported.endsWith('</opml>\n')).toBe(true);
  });
});

describe('OPML 空清单口径一致（导入归一为空内容，保存 200，导出合法 XML）', () => {
  const emptyXml = (title = '') => opmlXml('', title);

  it('空文件、空白、空 XML、空 feeds JSON 导入均归一为空内容', () => {
    for (const raw of [
      '',
      '   \n\t ',
      emptyXml(''),
      emptyXml('空清单标题'),
      '<?xml version="1.0"?><!-- comment only -->',
    ]) {
      const result = parseOpmlImport(raw);
      // 仅注释 XML 不是合法 opml 根，仍应失败；其余空清单归一为空内容。
      if (raw.startsWith('<?xml')) {
        expect(result.ok).toBe(false);
        continue;
      }
      expect(result.ok, raw).toBe(true);
      if (!result.ok) continue;
      expect(result.content).toBe('');
      expect(result.doc.feeds).toEqual([]);
    }
    const emptyJson = parseOpmlImport(JSON.stringify({ version: 1, title: '空', feeds: [] }));
    expect(emptyJson.ok).toBe(true);
    if (emptyJson.ok) {
      expect(emptyJson.content).toBe('');
      expect(emptyJson.doc.feeds).toEqual([]);
    }
  });

  it('编辑器写回空清单归一为空内容，非空保持规范 JSON', () => {
    expect(serializeOpmlEditor({ version: 1, title: '空', feeds: [] })).toBe('');
    const doc = {
      version: 1 as const,
      title: '有内容',
      feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed' }],
    };
    expect(serializeOpmlEditor(doc)).toBe(serializeOpml(doc));
  });

  it('空内容与空 feeds 文档导出合法 OPML XML', () => {
    const emptyDoc = { version: 1 as const, title: '', feeds: [] };
    const xml = opmlToXml(emptyDoc, { fallbackTitle: '订阅清单' });
    expect(xml).toContain('<title>订阅清单</title>');
    expect(xml).toContain('<body>');
    expect(xml.endsWith('</opml>\n')).toBe(true);
    const fromEmptyContent = parseOpmlImport('');
    expect(fromEmptyContent.ok).toBe(true);
    if (fromEmptyContent.ok) {
      expect(opmlToXml(fromEmptyContent.doc, { fallbackTitle: '回退' })).toContain(
        '<title>回退</title>',
      );
    }
  });
});

describe('OPML 解析上限：分类与数量边界', () => {
  it('分类标签/路径边界：50 字符可用，51 字符一次拒绝且不按 feed 重复报错', () => {
    const okLabel = 'c'.repeat(OPML_CATEGORY_MAX);
    const ok = parseOpmlXml(opmlXml(feedXml(1, { category: okLabel })));
    expect(ok.ok).toBe(true);
    const badLabel = 'c'.repeat(OPML_CATEGORY_MAX + 1);
    const bad = parseOpmlXml(opmlXml(feedXml(1, { category: badLabel })));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0]).toContain(String(OPML_CATEGORY_MAX));

    const nestedOver = `<outline text="${'a'.repeat(30)}"><outline text="${'b'.repeat(30)}">${feedXml(1)}</outline></outline>`;
    const path = parseOpmlXml(opmlXml(nestedOver));
    expect(path.ok).toBe(false);
    if (!path.ok) {
      expect(path.errors).toHaveLength(1);
      expect(path.errors[0]).toContain(String(OPML_CATEGORY_MAX));
    }
    const nestedOk = `<outline text="${'a'.repeat(20)}"><outline text="${'b'.repeat(20)}">${feedXml(1)}</outline></outline>`;
    const goodPath = parseOpmlXml(opmlXml(nestedOk));
    expect(goodPath.ok).toBe(true);
    if (goodPath.ok)
      expect(goodPath.doc.feeds[0].category).toBe(`${'a'.repeat(20)} / ${'b'.repeat(20)}`);
  });

  it('feeds 500 条可用、501 条拒绝；分类最多 500 个', () => {
    const makeFeeds = (count: number) =>
      Array.from({ length: count }, (_, index) => feedXml(index)).join('');
    expect(parseOpmlXml(opmlXml(makeFeeds(OPML_MAX_FEEDS))).ok).toBe(true);
    const tooMany = parseOpmlXml(opmlXml(makeFeeds(OPML_MAX_FEEDS + 1)));
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.errors).toEqual([`Feed 最多 ${OPML_MAX_FEEDS} 条`]);
    }
    const categoryBlocks = Array.from(
      { length: OPML_MAX_CATEGORIES + 1 },
      (_, index) => `<outline text="g${index}">${feedXml(index)}</outline>`,
    ).join('');
    const tooManyCategories = parseOpmlXml(opmlXml(categoryBlocks));
    expect(tooManyCategories.ok).toBe(false);
    if (!tooManyCategories.ok) {
      expect(tooManyCategories.errors).toEqual([`分组最多 ${OPML_MAX_CATEGORIES} 个`]);
    }
  });
});

describe('OPML 解析上限：内存与字段防护', () => {
  it('超长分类标签 × 500 feeds 不放大内存、不重复 500 条错误', () => {
    const hugeCategory = 'C'.repeat(300 * 1024);
    const feeds = Array.from(
      { length: OPML_MAX_FEEDS },
      (_, index) => `<outline text="f${index}" xmlUrl="https://f${index}.example/feed"/>`,
    ).join('');
    const xml = `<opml version="2.0"><head><title>t</title></head><body><outline text="${hugeCategory}"><outline text="${hugeCategory}">${feeds}</outline></outline></body></opml>`;
    expect(xml.length).toBeLessThan(4 * 1024 * 1024);
    const baseline = process.memoryUsage().heapUsed;
    const started = Date.now();
    const result = parseOpmlXml(xml);
    const elapsed = Date.now() - started;
    const heapDelta = Math.max(0, process.memoryUsage().heapUsed - baseline);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain(String(OPML_CATEGORY_MAX));
    // 旧实现会为每条 feed join 600KB 分类并保留 500 份（约 +288MB）；修复后仅解析 DOM 与单条错误。
    expect(heapDelta).toBeLessThan(120 * 1024 * 1024);
    expect(elapsed).toBeLessThan(2000);
  });

  it('超长 feed 标题/URL 与大量兄弟节点在遍历期逐项拒绝，不构造巨大中间数组', () => {
    const hugeTitle = 'T'.repeat(300 * 1024);
    const titleXml = opmlXml(
      `<outline text="f" xmlUrl="https://a.example/feed" title="${hugeTitle}"/>`,
    );
    const titleResult = parseOpmlXml(titleXml);
    expect(titleResult.ok).toBe(false);
    if (!titleResult.ok) {
      expect(titleResult.errors).toHaveLength(1);
      expect(titleResult.errors[0]).toContain('标题不能超过 100 个字符');
    }
    const hugeUrl = `https://a.example/${'u'.repeat(300 * 1024)}`;
    const urlXml = opmlXml(`<outline text="f" xmlUrl="${hugeUrl}"/>`);
    const urlResult = parseOpmlXml(urlXml);
    expect(urlResult.ok).toBe(false);
    if (!urlResult.ok) {
      expect(urlResult.errors).toHaveLength(1);
      expect(urlResult.errors[0]).toContain('地址不能超过 1000 个字符');
    }
    const manyLeaves = `<outline text="leaf"/>`.repeat(6000);
    const leafResult = parseOpmlXml(opmlXml(manyLeaves));
    expect(leafResult.ok).toBe(false);
    if (!leafResult.ok) {
      expect(leafResult.errors).toContain('OPML 节点数不能超过 5000 个');
    }
  });
});
