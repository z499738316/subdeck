/*
 * DEP-P1 WebDAV PROPFIND XML 解析替换（fast-xml-parser）测试：
 * 命名空间/大小写/属性/自闭合/CDATA/注释/嵌套文本语义、实体单次解码与非法码点、
 * DTD/ENTITY 大小写空白变体、畸形/截断/多根 fail-closed、1000/1001 上限、
 * 深嵌套 5000 与超限、传输层静态边界与畸形 XML 清理跳过删除。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { createWebdavClient } from '../src/modules/backup/webdav/client.js';
import { parsePropfindHrefs } from '../src/modules/backup/webdav/propfind.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DAV_DIR = 'https://dav.example.test/dav/backups/';

type StubResponse = Readable & { statusCode: number; headers: Record<string, string> };
type StubRequest = Writable & { setTimeout: (ms?: number, cb?: () => void) => void };
type StubOptions = { method?: string };

function stubTransport(body: string, methods: string[]) {
  return {
    request: (_url: URL, options: StubOptions, callback: (response: StubResponse) => void) => {
      const req = new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
      }) as StubRequest;
      req.setTimeout = () => {};
      req.on('finish', () => {
        const method = String(options.method ?? '');
        methods.push(method);
        const response = Readable.from([
          Buffer.from(method === 'PROPFIND' ? body : ''),
        ]) as StubResponse;
        response.statusCode = method === 'PROPFIND' ? 207 : 204;
        response.headers = {};
        callback(response);
      });
      return req;
    },
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    timeoutMs: 1000,
    totalTimeoutMs: 10_000,
    now: () => Date.now(),
  };
}

test('XML 提取语义：命名空间/大小写/属性/自闭合/CDATA/注释与嵌套标签', () => {
  const xml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:multistatus xmlns:d="DAV:" xmlns:x="urn:x">' +
    '<d:response><d:href attr="v" other=\'x\'>/dav/backups/a%20b.tar.gz</d:href></d:response>' +
    '<response><HREF>/case/upper.tar.gz</HREF></response>' +
    '<response xmlns="DAV:"><href>/default/ns.tar.gz</href></response>' +
    '<D:hReF>/mixed/case.tar.gz</D:hReF>' +
    '<x:href>/prefixed/one.tar.gz</x:href>' +
    '<href>/bare/two.tar.gz</href>' +
    '<d:href/><d:href>   </d:href><d:href><!--only--></d:href>' +
    '<d:href><![CDATA[/cdata/a&b<tag>]]></d:href>' +
    '<d:href>/a<!-- comment href /hidden -->/b</d:href>' +
    '<d:href>/a<b>inner</b>/c</d:href>' +
    '<d:href>  /trim/me.tar.gz  </d:href>' +
    '</d:multistatus>';
  assert.deepEqual(parsePropfindHrefs(xml), {
    hrefs: [
      '/dav/backups/a%20b.tar.gz',
      '/case/upper.tar.gz',
      '/default/ns.tar.gz',
      '/mixed/case.tar.gz',
      '/prefixed/one.tar.gz',
      '/bare/two.tar.gz',
      '/cdata/a&b<tag>',
      '/a/b',
      '/ainner/c',
      '/trim/me.tar.gz',
    ],
    truncated: false,
  });
});

test('实体单次解码与 XML 1.0 码点/非法码点保持原文', () => {
  const named = parsePropfindHrefs(
    '<d:href>/x&amp;&lt;&gt;&quot;&apos;&AMP;&Lt;&QUOT;&APOS;</d:href>',
  );
  assert.deepEqual(named.hrefs, ['/x&<>"\'&<"\'']);
  const numeric = parsePropfindHrefs('<d:href>/x&#x41;&#65;&#x42;&#0065;&#x1F600;</d:href>');
  assert.deepEqual(numeric.hrefs, ['/xAABA😀']);
  const allowedWhitespace = parsePropfindHrefs('<d:href>/a&#x9;b&#xD;c</d:href>');
  assert.deepEqual(allowedWhitespace.hrefs, ['/a\tb\rc']);
  const invalid = parsePropfindHrefs(
    '<d:href>/x&#xFFFFFFFF;&#999999999;&#0;&#xD800;&#x110000;&#x1;&#xB;&#xC;&#x1F;</d:href>',
  );
  assert.deepEqual(invalid.hrefs, [
    '/x&#xFFFFFFFF;&#999999999;&#0;&#xD800;&#x110000;&#x1;&#xB;&#xC;&#x1F;',
  ]);
  const huge = parsePropfindHrefs(`<d:href>/x&#${'9'.repeat(40)};</d:href>`);
  assert.deepEqual(huge.hrefs, [`/x&#${'9'.repeat(40)};`]);
  const noDouble = parsePropfindHrefs('<d:href>&amp;lt;&amp;#x41;&amp;amp;&amp;nbsp;</d:href>');
  assert.deepEqual(noDouble.hrefs, ['&lt;&#x41;&amp;&nbsp;']);
  const unknown = parsePropfindHrefs('<d:href>/x&nbsp;y</d:href>');
  assert.deepEqual(unknown.hrefs, ['/x&nbsp;y']);
});

test('DTD/ENTITY 声明预检 fail-closed：大小写/空白/变体与实体炸弹', () => {
  const bodies = [
    '<!DOCTYPE x [<!ENTITY a "boom">]><d:multistatus><d:href>/dav/x</d:href></d:multistatus>',
    '<!doctype x><d:multistatus><d:href>/dav/x</d:href></d:multistatus>',
    '<?xml version="1.0"?>\n<!  DoCtYpE x><d:multistatus><d:href>/dav/x</d:href></d:multistatus>',
    '<!ENTITY a "boom"><d:multistatus><d:href>/dav/x</d:href></d:multistatus>',
    '<!\tENTITY a "boom"><d:multistatus><d:href>/dav/x</d:href></d:multistatus>',
    '<d:multistatus><!-- <!ENTITY a "boom"> --><d:href>/dav/x</d:href></d:multistatus>',
    '<d:multistatus><d:href><![CDATA[<!DOCTYPE x>]]></d:href></d:multistatus>',
    '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>' +
      '<d:multistatus><d:href>/dav/&lol2;</d:href></d:multistatus>',
  ];
  const bomb = ['<!DOCTYPE bomb [<!ENTITY e0 "lol">'];
  for (let level = 1; level <= 8; level += 1) {
    bomb.push(`<!ENTITY e${level} "${`&e${level - 1};`.repeat(10)}">`);
  }
  bomb.push(']><d:multistatus><d:href>/dav/&e8;</d:href></d:multistatus>');
  bodies.push(bomb.join(''));
  for (const body of bodies) {
    assert.deepEqual(parsePropfindHrefs(body), { hrefs: [], truncated: true }, body.slice(0, 40));
  }
});

test('畸形/截断/多根/尾随文本 fail-closed 为 truncated', () => {
  const malformed = [
    '',
    '   ',
    'not xml',
    '<d:multistatus><d:href>/dav/a</d:href>',
    '<d:multistatus><d:href>/dav/b</d:href><d:href>/dav/c</d:hre',
    '<d:multistatus><d:href>/dav/a</d:wrong></d:multistatus>',
    '<d:multistatus><d:href>/dav/a</d:href></d:multistatus><x/>',
    '<a/><b/>',
    '<a/>tail',
    '<a/>tail<!--c-->',
    '<d:multistatus><d:href>/dav/a&b</d:href></d:multistatus>',
    '<d:multistatus><d:href attr=noquote>/dav/a</d:href></d:multistatus>',
    '<!ELEMENT x ANY><d:multistatus><d:href>/dav/a</d:href></d:multistatus>',
  ];
  for (const body of malformed) {
    assert.deepEqual(parsePropfindHrefs(body), { hrefs: [], truncated: true }, body.slice(0, 60));
  }
  assert.deepEqual(
    parsePropfindHrefs('<d:multistatus><d:href>/ok</d:href></d:multistatus><!-- trailing -->\n'),
    { hrefs: ['/ok'], truncated: false },
  );
});

test('href 上限：1000 条未截断、1001 条截断；自定义 limit 与空 href', () => {
  const xmlFor = (count: number): string =>
    `<d:multistatus>${Array.from(
      { length: count },
      (_, index) => `<d:href>/f${index}.tar.gz</d:href>`,
    ).join('')}</d:multistatus>`;
  const exact = parsePropfindHrefs(xmlFor(1000));
  assert.equal(exact.hrefs.length, 1000);
  assert.equal(exact.truncated, false);
  assert.equal(exact.hrefs[999], '/f999.tar.gz');
  const over = parsePropfindHrefs(xmlFor(1001));
  assert.equal(over.hrefs.length, 1000);
  assert.equal(over.truncated, true);
  assert.equal(over.hrefs[999], '/f999.tar.gz');
  assert.deepEqual(parsePropfindHrefs(xmlFor(5), 3), {
    hrefs: ['/f0.tar.gz', '/f1.tar.gz', '/f2.tar.gz'],
    truncated: true,
  });
  assert.deepEqual(parsePropfindHrefs(xmlFor(3), 3), {
    hrefs: ['/f0.tar.gz', '/f1.tar.gz', '/f2.tar.gz'],
    truncated: false,
  });
  const withEmpty = parsePropfindHrefs(
    '<d:multistatus><d:href></d:href><d:href> </d:href>' +
      '<d:href>/one</d:href><d:href/></d:multistatus>',
    1,
  );
  assert.deepEqual(withEmpty, { hrefs: ['/one'], truncated: false });
  const responses = Array.from(
    { length: 1001 },
    (_, index) => `<d:response><d:href>/r${index}.tar.gz</d:href></d:response>`,
  ).join('');
  const mixed = parsePropfindHrefs(`<d:multistatus xmlns:d="DAV:">${responses}</d:multistatus>`);
  assert.equal(mixed.hrefs.length, 1000);
  assert.equal(mixed.truncated, true);
  assert.equal(mixed.hrefs[999], '/r999.tar.gz');
});

test('重复/多值 href 按文档顺序保留', () => {
  const xml =
    '<d:multistatus>' +
    '<d:href>/dup.tar.gz</d:href>' +
    '<d:response><d:href>/dup.tar.gz</d:href></d:response>' +
    '<HREF>/case.tar.gz</HREF>' +
    '<x:href>/x.tar.gz</x:href>' +
    '<d:href>/n<![CDATA[1]]></d:href>' +
    '<d:href>/a<b>c</b>d</d:href>' +
    '<d:href><!--c-->/e<!--c-->/f</d:href>' +
    '</d:multistatus>';
  assert.deepEqual(parsePropfindHrefs(xml), {
    hrefs: ['/dup.tar.gz', '/dup.tar.gz', '/case.tar.gz', '/x.tar.gz', '/n1', '/acd', '/e/f'],
    truncated: false,
  });
});

test('深嵌套：5000 层可提取，超安全上限 fail-closed 不崩溃', () => {
  const deep = `${'<a>'.repeat(5000)}<d:href>/dav/deep.tar.gz</d:href>${'</a>'.repeat(5000)}`;
  assert.deepEqual(parsePropfindHrefs(deep), {
    hrefs: ['/dav/deep.tar.gz'],
    truncated: false,
  });
  const tooDeep = `${'<a>'.repeat(9000)}<d:href>/dav/too.tar.gz</d:href>${'</a>'.repeat(9000)}`;
  assert.deepEqual(parsePropfindHrefs(tooDeep), { hrefs: [], truncated: true });
});

test('传输层静态边界：https/固定地址/逐跳重定向，不引入 webdav 包或全局 fetch', () => {
  const dir = path.join(ROOT, 'src/modules/backup/webdav');
  const clientSource = fs.readFileSync(path.join(dir, 'client.ts'), 'utf8');
  const propfindSource = fs.readFileSync(path.join(dir, 'propfind.ts'), 'utf8');
  const transportSource = fs.readFileSync(path.join(dir, 'transport.ts'), 'utf8');
  const urlSource = fs.readFileSync(path.join(dir, 'url.ts'), 'utf8');
  assert.match(clientSource, /import https from 'node:https'/);
  assert.ok(clientSource.includes('https.request'));
  assert.ok(clientSource.includes('requestWithRedirects'));
  assert.ok(propfindSource.includes('XMLParser'));
  assert.ok(transportSource.includes('pinAddress'));
  assert.ok(transportSource.includes('requestWithRedirects'));
  assert.ok(transportSource.includes('maxRedirects = 3'));
  assert.ok(urlSource.includes('export async function pinAddress'));
  const combined = `${clientSource}\n${propfindSource}\n${transportSource}\n${urlSource}`;
  for (const forbidden of [
    "from 'webdav'",
    'from "webdav"',
    "require('webdav')",
    'globalThis.fetch',
    'node-fetch',
    'followRedirects',
    "redirect: 'follow'",
  ]) {
    assert.equal(combined.includes(forbidden), false, forbidden);
  }
  assert.equal(/\bfetch\s*\(/.test(combined), false);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(Object.hasOwn(pkg.dependencies ?? {}, 'webdav'), false);
  assert.equal(Object.hasOwn(pkg.devDependencies ?? {}, 'webdav'), false);
});

test('畸形 PROPFIND XML：list_failed 告警且跳过 DELETE', async () => {
  const methods: string[] = [];
  const malformed =
    '<d:multistatus><d:href>/dav/backups/subdeck-backup-20260101T000000Z-abcdef.tar.gz</d:href>';
  const client = createWebdavClient(stubTransport(malformed, methods));
  const result = await client.prune({
    dirUrl: new URL(DAV_DIR),
    retention: 0,
    currentName: 'subdeck-backup-20260102T000000Z-ffffff.tar.gz',
    username: 'dav-user-sentinel',
    password: 'dav-pass-sentinel',
  });
  assert.deepEqual(result, { deleted: [], warnings: [{ category: 'list_failed' }] });
  assert.deepEqual(methods, ['PROPFIND']);
});
