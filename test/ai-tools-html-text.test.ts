import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  extractHtmlNodes,
  LegadoUnsupportedRule,
  legadoRuleUnsupported,
  nodeText,
  parseHtmlAttributes,
  resolveLegadoVars,
  runLegadoRule,
} from '../src/modules/ai-tools/tools/html.js';
import {
  decodeHtmlEntities,
  detectCms,
  extractTitle,
  htmlToText,
} from '../src/modules/ai-tools/tools/text.js';
import { toolFetchUrl } from '../src/modules/ai-tools/tools/fetch.js';
import {
  toolInspectPageStructure,
  toolInspectSite,
} from '../src/modules/ai-tools/tools/content.js';

function readSource(rel: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf8');
}

test('parseHtmlAttributes：引号/无引号/布尔/重复/大小写/实体/畸形与危险键', () => {
  assert.deepEqual(parseHtmlAttributes(` class="a" id='b' data-x=c hidden`), {
    class: 'a',
    id: 'b',
    'data-x': 'c',
    hidden: '',
  });
  assert.deepEqual(parseHtmlAttributes(`TITLE="&amp;x" DATA-A=&#65;`), {
    title: '&amp;x',
    'data-a': '&#65;',
  });
  assert.deepEqual(parseHtmlAttributes(`a="1" a='2' b="two words"`), {
    a: '2',
    b: 'two words',
  });
  assert.deepEqual(parseHtmlAttributes(`a="unterminated`), {});
  assert.deepEqual(parseHtmlAttributes(``), {});
  const dangerous = parseHtmlAttributes(`__proto__=polluted constructor=x prototype=y ok=1`);
  assert.deepEqual(dangerous, { ok: '1' });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('extractHtmlNodes：基础选择器、后代链、引号属性与通配符', () => {
  const html =
    '<div id="main" class="box main"><h1 class="title">Title</h1>' +
    '<ul><li data-k="a b">One</li><li data-k=\'2\'>Two</li></ul></div>';
  assert.deepEqual(extractHtmlNodes(html, 'h1').map(nodeText), ['Title']);
  assert.equal(extractHtmlNodes(html, '.title').length, 1);
  assert.equal(extractHtmlNodes(html, '#main').length, 1);
  assert.equal(extractHtmlNodes(html, 'div.box li').length, 2);
  assert.equal(extractHtmlNodes(html, 'ul li').length, 2);
  assert.equal(extractHtmlNodes(html, 'li[data-k]').length, 2);
  assert.equal(extractHtmlNodes(html, '[data-k="a b"]')[0].inner, 'One');
  assert.equal(extractHtmlNodes(html, "[data-k='2']")[0].inner, 'Two');
  assert.equal(extractHtmlNodes(html, '[data-k=2]')[0].inner, 'Two');
  assert.ok(extractHtmlNodes(html, '*').length >= 5);
});

test('extractHtmlNodes：raw/inner 原文切片、嵌套同标签与大小写', () => {
  const html =
    '<div id="o" class="box main"><h1>Hello</h1><p class="x">A<br>B</p>' +
    '<img src="x.png"><span class="x">tail</span></div>';
  assert.deepEqual(extractHtmlNodes(html, 'h1')[0], {
    tag: 'h1',
    attrs: {},
    inner: 'Hello',
    raw: '<h1>Hello</h1>',
  });
  const p = extractHtmlNodes(html, 'p.x')[0];
  assert.equal(p.inner, 'A<br>B');
  assert.equal(p.raw, '<p class="x">A<br>B</p>');
  assert.deepEqual(extractHtmlNodes(html, 'img')[0], {
    tag: 'img',
    attrs: { src: 'x.png' },
    inner: '',
    raw: '<img src="x.png">',
  });
  const nested = extractHtmlNodes('<div id=o><div id=i>x</div></div>', 'div');
  assert.deepEqual(
    nested.map((node) => [node.attrs.id, node.inner, node.raw]),
    [
      ['o', '<div id=i>x</div>', '<div id=o><div id=i>x</div></div>'],
      ['i', 'x', '<div id=i>x</div>'],
    ],
  );
  const upper = extractHtmlNodes('<DIV CLASS="A">Hi</DIV>', 'div[class="A"]')[0];
  assert.equal(upper.tag, 'div');
  assert.equal(upper.attrs.class, 'A');
  assert.equal(upper.raw, '<DIV CLASS="A">Hi</DIV>');
  assert.equal(upper.inner, 'Hi');
});

test('extractHtmlNodes：畸形/未闭合/自动闭合与自闭合边界', () => {
  const unclosed = extractHtmlNodes('<div class=a><span>unclosed', 'span')[0];
  assert.equal(unclosed.raw, '<span>unclosed');
  assert.equal(unclosed.inner, 'unclosed');
  const mismatched = extractHtmlNodes('<div><span></div>', 'div,span');
  assert.deepEqual(
    mismatched.map((node) => [node.tag, node.raw, node.inner]),
    [
      ['div', '<div><span></div>', '<span>'],
      ['span', '<span>', ''],
    ],
  );
  const paragraphs = extractHtmlNodes('<p>one<p>two', 'p');
  assert.deepEqual(
    paragraphs.map((node) => [node.raw, node.inner]),
    [
      ['<p>one', 'one'],
      ['<p>two', 'two'],
    ],
  );
  const selfClosed = extractHtmlNodes('<span class="x"/>after', '.x')[0];
  assert.deepEqual([selfClosed.raw, selfClosed.inner], ['<span class="x"/>', '']);
  const br = extractHtmlNodes('<div>a<br>b</div>', 'br')[0];
  assert.deepEqual([br.raw, br.inner], ['<br>', '']);
});

test('extractHtmlNodes：逗号并列顺序与去重、空/无效选择器', () => {
  const html = '<h1>a</h1><p class="x">one</p><span class="x">two</span>';
  assert.deepEqual(
    extractHtmlNodes(html, 'p,h1').map((node) => node.tag),
    ['p', 'h1'],
  );
  assert.deepEqual(
    extractHtmlNodes(html, '.x, p').map((node) => node.tag),
    ['p', 'span'],
  );
  assert.deepEqual(extractHtmlNodes('', 'div'), []);
  assert.deepEqual(extractHtmlNodes('<div>x</div>', ''), []);
  assert.deepEqual(extractHtmlNodes('<div>x</div>', ' , '), []);
});

test('extractHtmlNodes：拒绝 CSS 超集选择器（伪类/属性操作符/组合符）', () => {
  const html = '<div class="x"><p>a</p></div>';
  const unsupported = [
    'div:has(p)',
    'div:contains(a)',
    '.x:hover',
    'div::before',
    '[class*="x"]',
    '[class^=x]',
    '[class$=x]',
    '[class~=x]',
    '[class|=x]',
    'div > p',
    'div + p',
    'div ~ p',
  ];
  for (const selector of unsupported) {
    assert.deepEqual(extractHtmlNodes(html, selector), [], selector);
  }
});

test('extractHtmlNodes：节点 5000 / 深度 20 预算与深嵌套性能', () => {
  const many = Array.from({ length: 6000 }, (_, index) => `<i>${index}</i>`).join('');
  const manyNodes = extractHtmlNodes(many, 'i');
  assert.equal(manyNodes.length, 5000);
  assert.equal(nodeText(manyNodes[4999]), '4999');
  const deep = Array.from({ length: 30 }, (_, index) => `<div class="d${index}">`).join('');
  const deepNodes = extractHtmlNodes(`${deep}x${'</div>'.repeat(30)}`, 'div');
  assert.equal(deepNodes.length, 21);
  assert.equal(deepNodes[20].attrs.class, 'd20');
  const started = Date.now();
  const pathological = extractHtmlNodes('<div>'.repeat(20000), 'div');
  assert.equal(pathological.length, 21);
  assert.ok(Date.now() - started < 3000, '深嵌套畸形 HTML 必须在线性时间内完成');
});

test('htmlToText：br/块级闭合/其他标签/空白归一', () => {
  assert.equal(htmlToText('<p>a<br>b</p>'), 'a\nb');
  assert.equal(htmlToText('<div>a</div><div>b</div>'), 'a\nb');
  assert.equal(htmlToText('<div>  a   b\t\tc\f\v&nbsp;d  </div>'), 'a b c d');
  assert.equal(htmlToText('<p>a</p><p></p><p></p><p>b</p>'), 'a\n\nb');
  assert.equal(
    htmlToText(
      '<ul><li>a</li><li>b</li></ul><section>c</section><article>d</article>' +
        '<table><tr><td>e</td></tr></table>',
    ),
    'a\nb\n\nc\nd\ne',
  );
  assert.equal(htmlToText('<h1>a</h1><h2>b</h2><h6>c</h6><ol><li>d</li></ol>'), 'a\nb\nc\nd');
  assert.equal(htmlToText('<div>line1\n\n\n\nline2</div>'), 'line1\n\nline2');
  assert.equal(htmlToText('<div>a<span>b</span>c</div>'), 'a b c');
  assert.equal(htmlToText(''), '');
});

test('htmlToText：剥离 script/style/noscript/template/svg 与注释（含畸形/未闭合）', () => {
  const mixed =
    '<div>a<script>alert(1)</script>b<style>.x{}</style>c<noscript>n</noscript>' +
    'd<template>t</template>e<svg><text>s</text></svg>f<!--c-->g</div>';
  assert.equal(htmlToText(mixed), 'a b c d e f g');
  assert.equal(htmlToText('<p>ok</p><script>bad'), 'ok');
  assert.equal(htmlToText('<script><div>fake</div></script>ok'), 'ok');
  assert.equal(htmlToText('<svg><script>x</svg>after'), 'after');
  assert.equal(htmlToText('<noscript><p>hidden'), '');
  assert.equal(htmlToText('a<!-- unclosed'), 'a');
  assert.equal(htmlToText('<div>a<script>bad'), 'a');
  assert.equal(htmlToText('<!-- c --><p>x</p>'), 'x');
  assert.equal(htmlToText('<style>x</style><svg><style>y</style></svg>z'), 'z');
});

test('decodeHtmlEntities/htmlToText：HTML5 实体、非法码点与 NBSP', () => {
  assert.equal(decodeHtmlEntities('&copy;'), '©');
  assert.equal(decodeHtmlEntities('&nbsp;'), ' ');
  assert.equal(decodeHtmlEntities('&copy; &nbsp; &#x110000; &#0; &amp;lt;'), '©   � � &lt;');
  assert.doesNotThrow(() => decodeHtmlEntities('&#x110000; &#999999999; &#xD800;'));
  assert.equal(
    htmlToText('<p>&copy; &nbsp; &#x110000; &#0; &amp;lt; &#x26;lt; &lt;script&gt;</p>'),
    '© � � &lt; &lt; <script>',
  );
  assert.equal(htmlToText('<p>&nbsp;</p>'), '');
});

test('htmlToText：深层/超大/未闭合输入流式处理不爆栈', () => {
  const deep = `${'<div>'.repeat(20000)}hi${'</div>'.repeat(20000)}`;
  const started = Date.now();
  assert.equal(htmlToText(deep), 'hi');
  assert.ok(Date.now() - started < 3000, '深嵌套 HTML 正文提取不应爆栈或超时');
  assert.equal(htmlToText(`${'<div>'.repeat(20000)}x`), 'x');
  assert.equal(htmlToText(`<p>ok</p><script>${'a'.repeat(200000)}`), 'ok');
});

test('extractTitle：title 解码/折叠/截断/二次解码与嵌套标签', () => {
  assert.equal(
    extractTitle('<html><head><title>  Hello &amp; World  </title></head></html>'),
    'Hello & World',
  );
  assert.equal(extractTitle('<title>  A\n\t B  </title>'), 'A B');
  assert.equal(extractTitle('<title><b>Hi</b></title>'), 'Hi');
  assert.equal(extractTitle('<title> A &amp;lt; B </title>'), 'A < B');
  assert.equal(extractTitle(`<title>${'a'.repeat(250)}</title>`).length, 200);
  assert.equal(extractTitle('<title>&copy; &#x110000;</title>'), '© �');
  assert.equal(
    extractTitle('<title></title><meta property="og:site_name" content="Fallback">'),
    'Fallback',
  );
});

test('extractTitle：og:site_name 回退（属性顺序/引号/大小写/截断/缺失）', () => {
  assert.equal(extractTitle('<meta property="og:site_name" content="Site &amp; Co">'), 'Site & Co');
  assert.equal(extractTitle("<meta content='Site &amp; Co' property='og:site_name'>"), 'Site & Co');
  assert.equal(extractTitle('<meta content="First" property="og:site_name">'), 'First');
  assert.equal(extractTitle('<meta property="OG:SITE_NAME" content="Upper">'), 'Upper');
  assert.equal(
    extractTitle(`<meta property="og:site_name" content="${'B'.repeat(250)}">`).length,
    200,
  );
  assert.equal(extractTitle('<html><body>no title</body></html>'), '');
  assert.equal(extractTitle(''), '');
});

test('detectCms 保持内容特征识别', () => {
  assert.deepEqual(detectCms('<div>plain</div>'), []);
  assert.ok(detectCms('<script src="/wp-content/x.js"></script>').includes('WordPress'));
  assert.ok(detectCms('<a href="/api.php/provide/vod/">x</a>').includes('苹果CMS V10 采集接口'));
  assert.ok(detectCms('maccms 苹果CMS').includes('苹果CMS / maccms'));
  assert.ok(detectCms('DedeCMS dede/').includes('DedeCMS'));
  assert.ok(detectCms('discuz').includes('Discuz'));
  assert.ok(detectCms('seacms 海洋CMS').includes('海洋CMS / seacms'));
});

const LEGADO_PAGE = [
  '<div class="list main">',
  '<a href="/1" title="T1" class="item">One</a>',
  '<a href="/2" class="item">Two</a>',
  '<span class="item" id="last">Three</span>',
  '</div>',
].join('');

test('Legado：@css/@mode/[index]/后代/逗号/属性与文本输出', () => {
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, '@css:.list a@href'), {
    values: ['/1', '/2'],
    matched: '@css:.list a@href',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, '.list a@text'), {
    values: ['One', 'Two'],
    matched: '.list a@text',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, 'a.item@title'), {
    values: ['T1'],
    matched: 'a.item@title',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, '.list a[1]@text'), {
    values: ['Two'],
    matched: '.list a[1]@text',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, '.list .item@text'), {
    values: ['One', 'Two', 'Three'],
    matched: '.list .item@text',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, 'a@html'), {
    values: ['One', 'Two'],
    matched: 'a@html',
  });
  assert.deepEqual(runLegadoRule(LEGADO_PAGE, '.item@id'), {
    values: ['last'],
    matched: '.item@id',
  });
});

test('Legado：##正则##替换 链与无效正则忽略', () => {
  const html = '<div><a href="/1">One</a><a href="/2">Two</a></div>';
  assert.deepEqual(runLegadoRule(html, 'a@text##One##Uno'), {
    values: ['Uno', 'Two'],
    matched: 'a@text',
  });
  assert.deepEqual(runLegadoRule(html, 'a@text##(O|T)##X'), {
    values: ['Xne', 'Xwo'],
    matched: 'a@text',
  });
  assert.deepEqual(runLegadoRule(html, 'a@text##(One)##$1!'), {
    values: ['One!', 'Two'],
    matched: 'a@text',
  });
  assert.deepEqual(runLegadoRule(html, 'a@text##[##bad'), {
    values: ['One', 'Two'],
    matched: 'a@text',
  });
  assert.deepEqual(runLegadoRule(html, 'a@text##One##Uno##Two##Dos'), {
    values: ['Uno', 'Dos'],
    matched: 'a@text',
  });
});

test('Legado：@json 路径/通配/数组索引与对象字段', () => {
  const scope = JSON.stringify({
    title: 'Doc',
    data: {
      items: [
        { name: 'A', tags: ['x', 'y'] },
        { name: 'B', tags: ['z'] },
      ],
    },
  });
  assert.deepEqual(runLegadoRule(scope, '@json:title'), {
    values: ['Doc'],
    matched: '@json:title',
  });
  assert.deepEqual(runLegadoRule(scope, '@json:data.items[*].name'), {
    values: ['A', 'B'],
    matched: '@json:data.items[*].name',
  });
  assert.deepEqual(runLegadoRule(scope, '@json:data.items[1].name'), {
    values: ['B'],
    matched: '@json:data.items[1].name',
  });
  assert.deepEqual(runLegadoRule(scope, '@json:data.items[0].tags[*]'), {
    values: ['x', 'y'],
    matched: '@json:data.items[0].tags[*]',
  });
  assert.deepEqual(runLegadoRule({ name: 'Obj', author: 'Me' }, 'name'), {
    values: ['Obj'],
    matched: 'name',
  });
  assert.deepEqual(runLegadoRule({ name: 'Obj' }, '@name'), {
    values: ['Obj'],
    matched: '@name',
  });
  assert.deepEqual(runLegadoRule('not json', '@json:a'), { values: [], matched: '@json:a' });
  assert.deepEqual(runLegadoRule(scope, '@json:$.title'), {
    values: ['Doc'],
    matched: '@json:$.title',
  });
});

test('Legado：{{vars}}/{{page}}/{{baseUrl}} 替换与未知变量拒绝', () => {
  assert.equal(
    resolveLegadoVars('{{baseUrl}}/{{page}}/{{key}}', {
      key: 'k',
      page: 2,
      baseUrl: 'https://a.example.test',
    }),
    'https://a.example.test/2/k',
  );
  assert.equal(resolveLegadoVars('{{toString}}', {}), '{{toString}}');
  assert.equal(resolveLegadoVars('{{page}}', {}), '{{page}}');
  assert.deepEqual(runLegadoRule('<a class="item">One</a>', 'a.{{cls}}@text', { cls: 'item' }), {
    values: ['One'],
    matched: 'a.item@text',
  });
  assert.deepEqual(runLegadoRule('<div data-page="1">Page</div>', '[data-page="{{page}}"]@text'), {
    values: ['Page'],
    matched: '[data-page="1"]@text',
  });
  assert.deepEqual(
    runLegadoRule(
      '<div data-url="https://a.example.test">Url</div>',
      '[data-url="{{baseUrl}}"]@text',
      {
        baseUrl: 'https://a.example.test',
      },
    ),
    { values: ['Url'], matched: '[data-url="https://a.example.test"]@text' },
  );
  assert.throws(
    () => runLegadoRule('<a>1</a>', 'a@text {{missing}}'),
    (err) => err instanceof LegadoUnsupportedRule,
  );
});

test('Legado：拒绝 @js/<js/javascript:/@xpath:////实体伪装/未知变量', () => {
  const html = '<a>1</a>';
  const rules = [
    '@js:foo',
    '<js>x</js>',
    'javascript:alert(1)',
    '@xpath://div',
    '//div',
    'javascript&colon;alert(1)',
    '&#64;js&#58;foo',
    '&lt;js&gt;x',
  ];
  for (const rule of rules) {
    assert.throws(
      () => runLegadoRule(html, rule),
      (err) => err instanceof LegadoUnsupportedRule,
      rule,
    );
    assert.equal(legadoRuleUnsupported(rule), true, rule);
  }
  assert.equal(legadoRuleUnsupported('div.item@text'), false);
});

test('Legado @json/对象规则：只读自有属性并拒绝危险键', () => {
  const jsonScope = JSON.parse(
    '{"title":"OK","__proto__":{"polluted":true},"constructor":"x","prototype":"y"}',
  );
  for (const rule of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
    assert.deepEqual(runLegadoRule(jsonScope, rule), { values: [], matched: rule });
  }
  for (const rule of ['@json:__proto__.polluted', '@json:constructor', '@json:toString']) {
    assert.deepEqual(runLegadoRule(jsonScope, rule), { values: [], matched: rule });
  }
  assert.deepEqual(runLegadoRule(jsonScope, 'title'), { values: ['OK'], matched: 'title' });
  assert.deepEqual(runLegadoRule(jsonScope, '@json:title'), {
    values: ['OK'],
    matched: '@json:title',
  });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  let accessed = false;
  const inherited = Object.create({
    get secret(): string {
      accessed = true;
      return 'leak';
    },
  });
  inherited.name = 'Own';
  assert.deepEqual(runLegadoRule(inherited, 'secret'), { values: [], matched: 'secret' });
  assert.deepEqual(runLegadoRule(inherited, '@json:secret'), {
    values: [],
    matched: '@json:secret',
  });
  assert.deepEqual(runLegadoRule(inherited, 'name'), { values: ['Own'], matched: 'name' });
  assert.equal(accessed, false);
});

test('HTML/Legado：XSS 与危险协议只作为文本/原始数据，不新增渲染上下文', () => {
  const html =
    '<div class="x"><img src=x onerror="alert(1)">' +
    '<script>alert(2)</script><a href="javascript:alert(3)">link</a></div>';
  assert.equal(htmlToText(html), 'link');
  const node = extractHtmlNodes(html, '.x')[0];
  assert.equal(node.inner.includes('<script>'), true);
  assert.deepEqual(runLegadoRule(html, '.x a@href'), {
    values: ['javascript:alert(3)'],
    matched: '.x a@href',
  });
  assert.deepEqual(runLegadoRule(html, '.x img@onerror'), {
    values: ['alert(1)'],
    matched: '.x img@onerror',
  });
  assert.equal(htmlToText('javascript&colon;alert(1)'), 'javascript:alert(1)');
  assert.equal(htmlToText('&lt;script&gt;alert(1)&lt;/script&gt;'), '<script>alert(1)</script>');
  assert.equal(decodeHtmlEntities('javascript&colon;alert(1)'), 'javascript:alert(1)');
  assert.throws(
    () => runLegadoRule(html, 'javascript:alert(1)'),
    (err) => err instanceof LegadoUnsupportedRule,
  );
});

test('静态边界：HTML/Legado 模块使用解析库且无动态执行/浏览器渲染上下文', () => {
  const htmlSource = readSource('src/modules/ai-tools/tools/html.ts');
  const textSource = readSource('src/modules/ai-tools/tools/text.ts');
  for (const source of [htmlSource, textSource]) {
    assert.doesNotMatch(
      source,
      /\beval\s*\(|new\s+Function\b|\bvm\b|dangerouslySetInnerHTML|\.innerHTML\b/,
    );
    assert.doesNotMatch(source, /\bconsole\.|process\.env|\bMath\.random\b/);
  }
  assert.match(htmlSource, /from 'htmlparser2'/);
  assert.match(htmlSource, /new Parser\(/);
  assert.match(textSource, /from 'htmlparser2'/);
  assert.match(textSource, /from 'he'/);
  assert.doesNotMatch(htmlSource, /<script\b/i);
});

test('B2 深嵌套 HTML（16 万层/800 KB）：三路径时间有界并剥离脚本', () => {
  const html = `${'<div>'.repeat(160000)}<title>T</title><script>alert(1)</script><p>ok</p>`;
  let started = performance.now();
  const nodes = extractHtmlNodes(html, 'div');
  const extractMs = performance.now() - started;
  assert.equal(nodes.length, 21);
  assert.ok(extractMs < 2000, `extractHtmlNodes ${extractMs}ms`);
  started = performance.now();
  const text = htmlToText(html);
  const textMs = performance.now() - started;
  assert.equal(text.includes('alert'), false);
  assert.ok(text.includes('T') && text.includes('ok'));
  assert.ok(textMs < 2000, `htmlToText ${textMs}ms`);
  started = performance.now();
  const title = extractTitle(html);
  const titleMs = performance.now() - started;
  assert.equal(title, 'T');
  assert.ok(titleMs < 2000, `extractTitle ${titleMs}ms`);
  const ogHtml = `${'<div>'.repeat(160000)}<title></title><meta property="og:site_name" content="Fallback">`;
  assert.equal(extractTitle(ogHtml), 'Fallback');
});

test('B2 2 MiB 闭合深嵌套：extract/htmlToText/extractTitle 时间有界', () => {
  const depth = Math.floor((2 * 1024 * 1024 - 10) / 11);
  const html = `${'<div>'.repeat(depth)}hi${'</div>'.repeat(depth)}`;
  assert.ok(Buffer.byteLength(html, 'utf8') > 2_000_000);
  let started = performance.now();
  assert.equal(extractHtmlNodes(html, 'div').length, 21);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(htmlToText(html), 'hi');
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(extractTitle(html), '');
  assert.ok(performance.now() - started < 2000);
});

test('B2 2 MiB 未闭合深嵌套：截断有界且不抛异常', () => {
  const depth = Math.floor((2 * 1024 * 1024 - 10) / 5);
  const html = `${'<div>'.repeat(depth)}x`;
  assert.ok(Buffer.byteLength(html, 'utf8') > 2_000_000);
  let started = performance.now();
  assert.equal(extractHtmlNodes(html, 'div').length, 21);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(htmlToText(html), 'x');
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(extractTitle(html), '');
  assert.ok(performance.now() - started < 2000);
  assert.equal(htmlToText(`${'<div>'.repeat(300)}<script>bad`), '');
});

test('B2 平坦 2 MiB HTML：正常路径不退化且预算保持', () => {
  const unit = '<div>hello</div>';
  const html = unit.repeat(Math.floor((2 * 1024 * 1024) / unit.length));
  assert.ok(html.length > 2_000_000);
  let started = performance.now();
  const text = htmlToText(html);
  assert.ok(text.length > 500_000);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(extractHtmlNodes(html, 'div').length, 5000);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  assert.equal(extractTitle(html), '');
  assert.ok(performance.now() - started < 2000);
});

test('B2 fetch_url / inspect 路径：深嵌套 HTML 不阻塞且结果安全', async () => {
  const html = `${'<div>'.repeat(160000)}<title>T</title><p>hello</p>`;
  const io = {
    fetchRemoteText: async () => ({
      text: html,
      bytes: Buffer.byteLength(html),
      finalUrl: 'https://example.test',
      contentType: 'text/html; charset=utf-8',
    }),
  };
  let started = performance.now();
  const fetched = (await toolFetchUrl({ url: 'https://example.test' }, { io })) as {
    ok?: boolean;
    title?: string;
    text?: string;
  };
  assert.equal(fetched.ok, true);
  assert.equal(fetched.title, 'T');
  assert.match(String(fetched.text), /T hello/);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  const site = (await toolInspectSite({ url: 'https://example.test' }, { io })) as {
    ok?: boolean;
    title?: string;
    textPreview?: string;
  };
  assert.equal(site.ok, true);
  assert.equal(site.title, 'T');
  assert.match(String(site.textPreview), /hello/);
  assert.ok(performance.now() - started < 2000);
  started = performance.now();
  const structure = (await toolInspectPageStructure({ html, mode: 'outline' }, {})) as {
    ok?: boolean;
    outline?: { title?: string; element_count?: number };
  };
  assert.equal(structure.ok, true);
  assert.equal(structure.outline?.title, 'T');
  assert.ok(Number(structure.outline?.element_count) > 1000);
  assert.ok(performance.now() - started < 2000);
});

test('B3 预算回退自闭合剥离：script/style/noscript/template 与标题回退一致', () => {
  const deep = '<div>'.repeat(257);
  for (const tag of ['script', 'style', 'noscript', 'template']) {
    const closed = `<${tag}/>SENTINEL</${tag}>VISIBLE`;
    assert.equal(htmlToText(deep + closed), htmlToText(closed), tag);
    assert.equal(htmlToText(deep + closed), 'VISIBLE', tag);
    const unclosed = `<${tag}/>SENTINEL`;
    assert.equal(htmlToText(deep + unclosed), htmlToText(unclosed), tag);
    assert.equal(htmlToText(deep + unclosed), '', tag);
    assert.equal(htmlToText(deep + unclosed).includes('SENTINEL'), false, tag);
    const titlePayload = `<title/><${tag}/>SENTINEL`;
    assert.equal(extractTitle(deep + titlePayload), extractTitle(titlePayload), tag);
    assert.equal(extractTitle(deep + titlePayload), '', tag);
    assert.equal(extractTitle(deep + titlePayload).includes('SENTINEL'), false, tag);
    assert.equal(extractTitle(deep + `<${tag}/>SENTINEL</${tag}><title>OK</title>`), 'OK', tag);
  }
});

test('B3 预算回退自闭合语义与主路径一致：void/foreign/普通/集成点与标签预算', () => {
  const deep = '<div>'.repeat(257);
  const mixed =
    '<p>a<br/>b</p><div/>c<svg/>d<svg><g/>e</svg>f' + '<script/>SENTINEL</script>g<img/>h<image/>i';
  assert.equal(htmlToText(deep + mixed), htmlToText(mixed));
  assert.equal(htmlToText(deep + mixed), 'a\nb\nc d f g h i');
  assert.equal(htmlToText(deep + '<svg/>VISIBLE'), 'VISIBLE');
  assert.equal(htmlToText(deep + '<img/>VISIBLE'), 'VISIBLE');
  assert.equal(htmlToText(deep + '<svg><g/>VISIBLE</svg>AFTER'), 'AFTER');
  assert.equal(htmlToText(deep + '<svg><foreignObject></foreignObject></svg>VISIBLE'), 'VISIBLE');
  assert.equal(htmlToText(deep + '<div><svg></div><script/>SENTINEL</script>AFTER'), 'AFTER');
  assert.equal(extractTitle(deep + '<title/>T</title>X'), 'T');
  assert.equal(extractTitle(deep + '<meta property="og:site_name" content="X" />'), 'X');
  assert.equal(extractTitle(deep + '<title/><script>bad</script>OK'), 'OK');
  const manyTags = `${'<i>'.repeat(400_005)}<script/>SENTINEL</script><p>OK</p>`;
  const started = performance.now();
  assert.equal(htmlToText(manyTags), 'OK');
  assert.ok(performance.now() - started < 2000);
});

test('B3 预算回退工具路径：fetch_url/inspect_site 不泄露脚本与样式内容', async () => {
  const sentinels = ['SCRIPT_SENTINEL', 'STYLE_SENTINEL', 'NOSCRIPT_SENTINEL', 'TEMPLATE_SENTINEL'];
  const html =
    `${'<div>'.repeat(257)}<title>TITLEOK</title>` +
    '<script/>SCRIPT_SENTINEL</script><style/>STYLE_SENTINEL</style>' +
    '<noscript/>NOSCRIPT_SENTINEL</noscript><template/>TEMPLATE_SENTINEL</template>' +
    '<p>visible body</p>';
  const io = {
    fetchRemoteText: async () => ({
      text: html,
      bytes: Buffer.byteLength(html),
      finalUrl: 'https://example.test',
      contentType: 'text/html; charset=utf-8',
    }),
  };
  const fetched = (await toolFetchUrl({ url: 'https://example.test' }, { io })) as {
    ok?: boolean;
    title?: string;
    text?: string;
  };
  assert.equal(fetched.ok, true);
  assert.equal(fetched.title, 'TITLEOK');
  assert.match(String(fetched.text), /visible body/);
  const site = (await toolInspectSite({ url: 'https://example.test' }, { io })) as {
    ok?: boolean;
    title?: string;
    textPreview?: string;
  };
  assert.equal(site.ok, true);
  assert.equal(site.title, 'TITLEOK');
  assert.match(String(site.textPreview), /visible body/);
  for (const sentinel of sentinels) {
    assert.equal(String(fetched.text).includes(sentinel), false, sentinel);
    assert.equal(String(site.textPreview).includes(sentinel), false, sentinel);
    assert.equal(String(fetched.title).includes(sentinel), false, sentinel);
    assert.equal(String(site.title).includes(sentinel), false, sentinel);
  }
});
