import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S3-4b 语义冻结（BOM 正则改 \uFEFF 转义、no-control-regex 加行尾 disable、删死分支后行为不变）：
 * - BOM 剥离 5 处：legado parseBookSourceDocument、legado-rules parseLegadoRuleDocument、
 *   proxy-rules normalizeRuleProviderYaml / analyzeProxyRules、resource-import convertRuleImportContent；
 *   每处覆盖「开头 BOM 被剥 / 只剥开头一个 / 无 BOM 不变」；
 * - 拒绝型：legado bookSourceUrl、public-url CONTROL_RE（经 normalizePrefix / normalizePublicBaseUrl），遍历 BMP；
 * - 剥离型：rule-formats normalizeStrategy（遍历 BMP）、logs 访问日志路径（等价样例）；
 * - substore normalizeCollectionInput：create 时未传 subscriptions 仍报 400；
 * - 只走已导出入口，字符放在字符串中间（多处先 trim）；仅使用临时 DATA_DIR。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-control-bom-'));
process.env.DATA_DIR = dataDir;

const { db } = await import('../src/db.js');
const { parseBookSourceDocument } = await import('../src/legado.js');
const { parseLegadoRuleDocument } = await import('../src/legado-rules.js');
const { normalizeRuleProviderYaml, analyzeProxyRules } =
  await import('../src/modules/proxy/service.js');
const { convertRuleImportContent } = await import('../src/resource-import.js');
const { normalizePrefix, normalizePublicBaseUrl } = await import('../src/infra/public-url.js');
const { normalizeStrategy } = await import('../src/modules/rule-formats/service.js');
const { flushAccessLogs, listAccessLogs, setAccessContext, trackAccess } =
  await import('../src/logs.js');
const { createCollection } = await import('../src/substore.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BOM = '\uFEFF';
const BMP = Array.from({ length: 0x10000 }, (_, code) => code);
const ch = (code) => String.fromCharCode(code);
const hex = (code) => `0x${code.toString(16).padStart(4, '0')}`;
const isC0OrDel = (code) => code < 0x20 || code === 0x7f;

function assertSameSet(actualCodes, expectedPredicate, label) {
  const expected = BMP.filter(expectedPredicate);
  assert.deepEqual(actualCodes.map(hex), expected.map(hex), label);
}

/* --------------------------------- BOM ---------------------------------- */

test('legado parseBookSourceDocument：开头 BOM 被剥、只剥开头一个、无 BOM 不变', () => {
  const doc = (name) =>
    JSON.stringify([{ bookSourceUrl: 'https://a.example', bookSourceName: name }]);
  const withBom = parseBookSourceDocument(`${BOM}${doc('ab')}`);
  const plain = parseBookSourceDocument(doc('ab'));
  assert.deepEqual(withBom, plain);
  assert.equal(plain.items[0].bookSourceName, 'ab');
  // 非开头的 BOM（字段值内）不被剥离。
  const inner = parseBookSourceDocument(`${BOM}${doc(`a${BOM}b`)}`);
  assert.equal(inner.items[0].bookSourceName, `a${BOM}b`);
  // 只有 BOM 时视为空文档。
  assert.throws(
    () => parseBookSourceDocument(BOM),
    (err) => err.status === 400 && /为空/.test(err.message),
  );
});

test('legado-rules parseLegadoRuleDocument：开头 BOM 被剥、只剥开头一个、无 BOM 不变', () => {
  const doc = (name) => JSON.stringify([{ name, pattern: 'x' }]);
  const withBom = parseLegadoRuleDocument(`${BOM}${doc('ab')}`, 'replace');
  const plain = parseLegadoRuleDocument(doc('ab'), 'replace');
  assert.deepEqual(withBom, plain);
  assert.equal(plain.items[0].name, 'ab');
  const inner = parseLegadoRuleDocument(`${BOM}${doc(`a${BOM}b`)}`, 'replace');
  assert.equal(inner.items[0].name, `a${BOM}b`);
  assert.throws(
    () => parseLegadoRuleDocument(BOM, 'replace'),
    (err) => err.status === 400 && /内容为空/.test(err.message),
  );
});

test('proxy-rules normalizeRuleProviderYaml：开头 BOM 被剥、只剥开头一个、无 BOM 不变', () => {
  const yaml = 'payload:\n  - DOMAIN,a.example\n';
  assert.deepEqual(normalizeRuleProviderYaml(`${BOM}${yaml}`), {
    detected: true,
    converted: true,
    rules: 1,
    content: 'DOMAIN,a.example\n',
  });
  // 两个 BOM 只剥第一个：第二个留在开头，payload 头不再匹配，按纯文本原样返回。
  assert.deepEqual(normalizeRuleProviderYaml(`${BOM}${BOM}DOMAIN,a.example\n`), {
    detected: false,
    converted: false,
    rules: 0,
    content: `${BOM}DOMAIN,a.example\n`,
  });
  assert.deepEqual(
    normalizeRuleProviderYaml(`${BOM}DOMAIN,a.example\r\n`).content,
    'DOMAIN,a.example\n',
  );
  assert.deepEqual(normalizeRuleProviderYaml('DOMAIN,a.example\n').content, 'DOMAIN,a.example\n');
  assert.deepEqual(normalizeRuleProviderYaml(yaml), normalizeRuleProviderYaml(`${BOM}${yaml}`));
});

test('proxy-rules analyzeProxyRules：开头 BOM 被剥、只剥开头一个、无 BOM 不变', () => {
  assert.equal(analyzeProxyRules(BOM).stats.lines, 0);
  assert.equal(analyzeProxyRules('').stats.lines, 0);
  const twice = analyzeProxyRules(`${BOM}${BOM}`).stats;
  assert.equal(twice.lines, 1);
  assert.equal(twice.blank, 1);
  const rule = 'DOMAIN,a.example,DIRECT';
  assert.deepEqual(analyzeProxyRules(`${BOM}${rule}`), analyzeProxyRules(rule));
  assert.equal(analyzeProxyRules(rule).stats.rules, 1);
  // 非开头 BOM 不剥：末尾单独一行 BOM 仍计入行数。
  assert.equal(analyzeProxyRules(`${rule}\n${BOM}`).stats.lines, 2);
});

test('resource-import convertRuleImportContent：开头 BOM 被剥、只剥开头一个、无 BOM 不变', () => {
  assert.equal(convertRuleImportContent(`${BOM}DOMAIN,a.example`), 'DOMAIN,a.example\n');
  assert.equal(
    convertRuleImportContent(`${BOM}${BOM}DOMAIN,a.example`),
    `${BOM}DOMAIN,a.example\n`,
  );
  assert.equal(convertRuleImportContent('DOMAIN,a.example'), 'DOMAIN,a.example\n');
  assert.equal(convertRuleImportContent(`DOMAIN,a${BOM}.example\n`), `DOMAIN,a${BOM}.example\n`);
  assert.equal(
    convertRuleImportContent(`${BOM}payload:\n  - DOMAIN,a.example\n`),
    'DOMAIN,a.example\n',
  );
  assert.throws(
    () => convertRuleImportContent(BOM),
    (err) => err.status === 502 && /为空/.test(err.message),
  );
});

/* ------------------------------ 拒绝型 ---------------------------------- */

const LEGADO_URL_MESSAGE = (n) => `第 ${n} 个书源的 bookSourceUrl 包含控制字符`;

test('legado bookSourceUrl 控制字符：边界码点与 BMP 拒绝集合等于 C0+DEL', () => {
  for (const code of [0x00, 0x1f, 0x7f]) {
    const result = parseBookSourceDocument(
      JSON.stringify([{ bookSourceUrl: `https://a.example/a${ch(code)}b`, bookSourceName: 'x' }]),
    );
    assert.deepEqual(result.errors, [LEGADO_URL_MESSAGE(1)], hex(code));
    assert.equal(result.items.length, 0, hex(code));
  }
  for (const code of [0x20, 0x7e, 0x80]) {
    const result = parseBookSourceDocument(
      JSON.stringify([{ bookSourceUrl: `https://a.example/a${ch(code)}b`, bookSourceName: 'x' }]),
    );
    assert.deepEqual(result.errors, [], hex(code));
    assert.equal(result.items.length, 1, hex(code));
  }

  const rejected = [];
  const CHUNK = 4096;
  for (let start = 0; start < BMP.length; start += CHUNK) {
    const codes = BMP.slice(start, start + CHUNK);
    const list = codes.map((code) => ({
      bookSourceUrl: `https://a.example/${code}/a${ch(code)}b`,
      bookSourceName: 'x',
    }));
    const { errors } = parseBookSourceDocument(JSON.stringify(list));
    for (const message of errors) {
      const match = message.match(/^第 (\d+) 个书源的 bookSourceUrl 包含控制字符$/);
      assert.ok(match, `意外错误：${message}`);
      rejected.push(codes[Number(match[1]) - 1]);
    }
  }
  assertSameSet(rejected, isC0OrDel, 'legado bookSourceUrl 拒绝集合');
});

test('public-url CONTROL_RE：normalizePrefix 边界码点与 BMP 拒绝集合', () => {
  for (const code of [0x00, 0x1f, 0x7f])
    assert.equal(normalizePrefix(`/a${ch(code)}b`), '', hex(code));
  for (const code of [0x20, 0x7e, 0x80]) {
    assert.equal(normalizePrefix(`/a${ch(code)}b`), `/a${ch(code)}b`, hex(code));
  }
  const rejected = BMP.filter((code) => normalizePrefix(`/a${ch(code)}b`) === '');
  // normalizePrefix 另有 ?、#、\ 拒绝；其余拒绝只能来自 CONTROL_RE。
  const extra = new Set(['?', '#', '\\'].map((c) => c.charCodeAt(0)));
  assertSameSet(rejected, (code) => isC0OrDel(code) || extra.has(code), 'normalizePrefix 拒绝集合');
});

test('public-url CONTROL_RE：normalizePublicBaseUrl 拒绝 C0+DEL（路径中间）', () => {
  assert.equal(normalizePublicBaseUrl('https://a.example/ab'), 'https://a.example/ab');
  const rejected = [];
  for (let code = 0; code <= 0xff; code += 1) {
    if (normalizePublicBaseUrl(`https://a.example/a${ch(code)}b`) === null) rejected.push(code);
  }
  for (const code of [0x00, 0x1f, 0x7f]) assert.ok(rejected.includes(code), hex(code));
  for (const code of [0x20, 0x7e, 0x80]) assert.ok(!rejected.includes(code), hex(code));
  // 拒绝集合（0x00–0xFF）冻结：C0+DEL、\、?、#（search/hash 被拒）。
  assert.deepEqual(
    rejected.map(hex),
    Array.from({ length: 0x100 }, (_, c) => c)
      .filter((c) => isC0OrDel(c) || c === 0x5c || c === 0x3f || c === 0x23)
      .map(hex),
  );
});

/* ------------------------------ 剥离型 ---------------------------------- */

test('rule-formats normalizeStrategy：只剥 C0+DEL，BMP 遍历其余原样', () => {
  assert.equal(normalizeStrategy('a\u0000b\u001fc\u007fd'), 'abcd');
  assert.equal(normalizeStrategy('a\u0080~ b'), 'a\u0080~ b');
  assert.equal(normalizeStrategy('\u0001 x\u0002y \u007f'), 'xy');
  const stripped = BMP.filter((code) => normalizeStrategy(`a${ch(code)}b`) === 'ab');
  assertSameSet(stripped, isC0OrDel, 'normalizeStrategy 剥离集合');
  for (const code of BMP) {
    if (isC0OrDel(code)) continue;
    assert.equal(normalizeStrategy(`a${ch(code)}b`), `a${ch(code)}b`, hex(code));
  }
});

test('logs 访问日志路径：剥离 C0+DEL 的等价样例', () => {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs;');
  const cases = [
    ['/sub/a%00b', '/sub/ab'],
    ['/sub/a%1Fb', '/sub/ab'],
    ['/sub/a%7Fb', '/sub/ab'],
    ['/sub/a%0D%0Ab', '/sub/ab'],
    ['/sub/a\u0009b', '/sub/ab'],
    ['/sub/a%20b', '/sub/a b'],
    ['/sub/a~b', '/sub/a~b'],
    ['/sub/a%C2%80b', '/sub/a\u0080b'],
    ['/sub/x%01y%7F%1Fz/', '/sub/xyz'],
    ['/sub/tail/%00', '/sub/tail/'],
    ['/sub/plain?token=secret', '/sub/plain'],
  ];
  for (const [url] of cases) {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.writableFinished = true;
    res.socket = { bytesWritten: 0 };
    trackAccess({ method: 'GET', url, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res);
    setAccessContext(res, { kind: 'subscription', targetType: 'aggregate', slug: 'demo' });
    res.emit('finish');
  }
  const logged = listAccessLogs({ now: Date.now(), pageSize: 100 });
  assert.equal(logged.total, cases.length);
  assert.deepEqual(
    logged.items.map((item) => item.path).sort(),
    cases.map(([, expected]) => expected).sort(),
  );
});

/* ------------------------------ substore -------------------------------- */

test('substore createCollection：create 时未传 subscriptions 报 400（死分支删除不改行为）', async () => {
  await assert.rejects(
    createCollection({ name: 'cc-s34b' }),
    (err) => err.status === 400 && err.message === '订阅列表必须是数组',
  );
  await assert.rejects(
    createCollection({ name: 'cc-s34b', subscriptions: 'a' }),
    (err) => err.status === 400,
  );
});
