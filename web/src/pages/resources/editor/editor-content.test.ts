import { describe, expect, it } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import {
  computeContentStats,
  countLines,
  formatJsonContent,
  validateContent,
} from './editor-stats';
import {
  OPML_MAX_FEEDS,
  addOpmlFeed,
  dedupeOpmlFeeds,
  emptyOpml,
  moveOpmlFeed,
  opmlToXml,
  parseOpmlContent,
  parseOpmlImport,
  parseOpmlXml,
  removeOpmlFeed,
  serializeOpml,
  updateOpmlFeed,
  validateOpmlDoc,
} from './opml-content';

function detail(partial: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 1,
    slug: 'demo',
    name: 'demo',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    content: '',
    ...partial,
  };
}

describe('内容统计', () => {
  it('countLines 处理空串、LF 与 CRLF', () => {
    expect(countLines('')).toBe(0);
    expect(countLines('a')).toBe(1);
    expect(countLines('a\nb')).toBe(2);
    expect(countLines('a\r\nb\r\n')).toBe(3);
  });

  it('OPML 统计 feed 数，TVBox 统计 sites+lives', () => {
    const opml = JSON.stringify({
      version: 1,
      title: 't',
      feeds: [{ title: 'a', xmlUrl: 'https://a.example.com' }],
    });
    expect(computeContentStats(opml, 'opml').entries).toBe(1);
    const tvbox = JSON.stringify({ sites: [1, 2], lives: [1] });
    expect(computeContentStats(tvbox, 'tvbox_json').entries).toBe(3);
    expect(computeContentStats('a\n\n b\n', 'raw')).toMatchObject({ lines: 4, entries: 2 });
  });

  it('byteLength 按 UTF-8 字节计算', () => {
    expect(computeContentStats('中文', 'raw').bytes).toBe(6);
  });
});

describe('内容校验与格式化', () => {
  it('JSON 合法性与格式化', () => {
    expect(formatJsonContent('{"b":1,"a":[2]}')).toEqual({
      ok: true,
      value: '{\n  "b": 1,\n  "a": [\n    2\n  ]\n}\n',
    });
    expect(formatJsonContent('{').ok).toBe(false);
  });

  it('按资源类型选择校验', () => {
    expect(validateContent(detail({ kind: 'opml' }), 'not json').ok).toBe(false);
    expect(validateContent(detail({ kind: 'rules', format: 'yaml' }), '   ').ok).toBe(false);
    expect(validateContent(detail({ kind: 'rules', format: 'yaml' }), 'a: 1').ok).toBe(true);
    expect(validateContent(detail({ kind: 'tvbox_json' }), '{').ok).toBe(false);
    expect(validateContent(detail({ kind: 'raw', slug: 'a.xml' }), '<a>').ok).toBe(false);
    expect(validateContent(detail({ kind: 'raw', slug: 'a.xml' }), '<a/>').ok).toBe(true);
  });

  it('raw XML 校验拒绝 DTD/ENTITY、超限与过深节点且不回显解析原文', () => {
    const raw = (content: string) =>
      validateContent(detail({ kind: 'raw', slug: 'a.xml' }), content);
    const dtd = raw('<a><!DOCTYPE x [<!ENTITY y "z">]></a>');
    expect(dtd.ok).toBe(false);
    expect(dtd.message).toContain('DTD');
    const bad = raw('<a><b></a>');
    expect(bad.ok).toBe(false);
    expect(bad.message).toBe('XML 解析失败');
    expect(raw(`<a>${'<b>'.repeat(65)}${'</b>'.repeat(65)}</a>`).ok).toBe(false);
    expect(raw(`<a>${'x'.repeat(4 * 1024 * 1024)}</a>`).ok).toBe(false);
  });
});

describe('OPML 解析与序列化', () => {
  it('空内容解析为空文档，非法 JSON 给出错误', () => {
    expect(parseOpmlContent('')).toEqual({ ok: true, doc: emptyOpml() });
    expect(parseOpmlContent('not json').ok).toBe(false);
    expect(parseOpmlContent('[]').ok).toBe(false);
    expect(parseOpmlContent('{"feeds":[null]}').ok).toBe(false);
  });

  it('解析时裁剪超长字段并保留可选字段', () => {
    const parsed = parseOpmlContent(
      JSON.stringify({
        title: 't'.repeat(150),
        feeds: [
          {
            title: 'f'.repeat(150),
            xmlUrl: ' https://a.example.com/feed ',
            htmlUrl: 'https://a.example.com',
            category: 'c'.repeat(80),
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.title.length).toBe(100);
    expect(parsed.doc.feeds[0]?.title.length).toBe(100);
    expect(parsed.doc.feeds[0]?.xmlUrl).toBe('https://a.example.com/feed');
    expect(parsed.doc.feeds[0]?.category?.length).toBe(50);
  });

  it('序列化会 trim 并去掉空的可选字段', () => {
    const text = serializeOpml({
      version: 1,
      title: ' 标题 ',
      feeds: [
        { title: ' 源 ', xmlUrl: ' https://a.example.com ', htmlUrl: '   ', category: ' 分组 ' },
      ],
    });
    expect(JSON.parse(text)).toEqual({
      version: 1,
      title: ' 标题 ',
      feeds: [{ title: '源', xmlUrl: 'https://a.example.com', category: '分组' }],
    });
  });
});

describe('OPML 校验与编辑操作', () => {
  it('校验标题、feed 地址、重复与凭据', () => {
    expect(validateOpmlDoc(emptyOpml())).toEqual([]);
    const issues = validateOpmlDoc({
      version: 1,
      title: 'ok',
      feeds: [
        { title: 'a', xmlUrl: 'https://u:p@example.com' },
        { title: 'b', xmlUrl: 'https://a.example.com' },
        { title: 'c', xmlUrl: 'https://a.example.com' },
      ],
    });
    expect(issues.join('；')).toContain('不能包含凭据');
    expect(issues.join('；')).toContain('地址重复');
  });
});

describe('OPML XML 导入兼容', () => {
  it('XML 解析实体与嵌套分类并归一为同一规范 JSON 形状', () => {
    const xml =
      '<opml version="2.0"><head><title>我的 &amp; 清单</title></head><body>' +
      '<outline text="科技"><outline text="B" xmlUrl="https://b.example/feed"/></outline>' +
      '<outline text="A" xmlUrl="https://a.example/feed?x=1&amp;y=2" htmlUrl="https://a.example"/>' +
      '</body></opml>';
    const parsed = parseOpmlXml(xml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.doc.title).toBe('我的 & 清单');
    expect(parsed.doc.feeds).toEqual([
      { title: 'B', xmlUrl: 'https://b.example/feed', category: '科技' },
      { title: 'A', xmlUrl: 'https://a.example/feed?x=1&y=2', htmlUrl: 'https://a.example' },
    ]);
    const imported = parseOpmlImport(xml);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.content).toBe(serializeOpml(parsed.doc));
    expect(imported.removed).toBe(0);
  });

  it('拒绝 DTD/ENTITY 与畸形 XML，content JSON 导入保持兼容', () => {
    expect(parseOpmlXml('<!DOCTYPE opml><opml><body/></opml>')).toEqual({
      ok: false,
      errors: ['文件包含 DTD 或 ENTITY，无法导入'],
    });
    expect(parseOpmlImport('<opml><body>').ok).toBe(false);
    const json = parseOpmlImport(
      JSON.stringify({
        version: 1,
        title: '清单',
        feeds: [{ title: 'A', xmlUrl: ' https://a.example/feed ', category: ' ' }],
      }),
    );
    expect(json.ok).toBe(true);
    if (!json.ok) return;
    expect(JSON.parse(json.content)).toEqual({
      version: 1,
      title: '清单',
      feeds: [{ title: 'A', xmlUrl: 'https://a.example/feed' }],
    });
  });
});

describe('OPML 编辑操作', () => {
  it('去重、增删改与移动', () => {
    const doc = {
      version: 1 as const,
      title: 't',
      feeds: [
        { title: 'a', xmlUrl: 'https://a.example.com' },
        { title: 'a2', xmlUrl: 'https://a.example.com' },
        { title: 'b', xmlUrl: 'https://b.example.com' },
      ],
    };
    expect(dedupeOpmlFeeds(doc)).toEqual({
      doc: { version: 1, title: 't', feeds: [doc.feeds[0], doc.feeds[2]] },
      removed: 1,
    });
    const updated = updateOpmlFeed(doc, 2, { title: 'B' });
    expect(updated.feeds[2]?.title).toBe('B');
    expect(removeOpmlFeed(doc, 0).feeds).toHaveLength(2);
    expect(moveOpmlFeed(doc, 0, 1).feeds.map((feed) => feed.title)).toEqual(['a2', 'a', 'b']);
    expect(moveOpmlFeed(doc, 0, -1).feeds).toEqual(doc.feeds);
    expect(moveOpmlFeed(doc, 2, 1).feeds).toEqual(doc.feeds);
  });

  it('feed 数量达到上限后不再新增', () => {
    const doc = {
      version: 1 as const,
      title: 't',
      feeds: Array.from({ length: OPML_MAX_FEEDS }, () => ({
        title: 'x',
        xmlUrl: 'https://x.example.com',
      })),
    };
    expect(addOpmlFeed(doc)).toBe(doc);
  });

  it('导出 XML 时转义并包含 outline', () => {
    const xml = opmlToXml({
      version: 1,
      title: 'A & B',
      feeds: [{ title: 'Q"Q', xmlUrl: 'https://a.example.com/?x=1&y=2' }],
    });
    expect(xml).toContain('<title>A &amp; B</title>');
    expect(xml).toContain('text="Q&quot;Q"');
    expect(xml).toContain('xmlUrl="https://a.example.com/?x=1&amp;y=2"');
    expect(xml.endsWith('</opml>\n')).toBe(true);
  });
});
