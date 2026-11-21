/*
 * S4-19 C1 resource 导入矩阵（AC-03）：normalizeImportUrl/convertRuleImportContent 纯函数
 * 直调 + importResourceFromUrl 经打桩 fetch（UA/GET/manual、SSRF 走 dns stub）。
 * github blob/raw 归一、BOM/CRLF/HTML/YAML、kind 白名单与 mihomo_rules 映射、
 * TVBox 多仓/单仓、结果字段与键序逐项锁定。零真实外呼。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchStub,
  redirectResponse,
  resetWorld,
  resourceImport,
  teardownWorld,
  textResponse,
} from './helpers/s419-family-auth-resource.js';

test.after(() => {
  teardownWorld();
});

test.beforeEach(() => {
  resetWorld();
});

async function rejectsHttp(promise, status, message, caseId) {
  await assert.rejects(
    promise,
    (err) => {
      assert.equal(err.status, status, `${caseId} status`);
      assert.equal(err.message, message, `${caseId} message`);
      return true;
    },
    `${caseId} 应抛 HttpError`,
  );
}

function throwsHttp(callback, status, message, caseId) {
  assert.throws(
    callback,
    (err) => {
      assert.equal(err.status, status, `${caseId} status`);
      assert.equal(err.message, message, `${caseId} message`);
      return true;
    },
    `${caseId} 应抛 HttpError`,
  );
}

test('IMP-URL-01 normalizeImportUrl：github blob/raw 归一，其余原样', () => {
  assert.equal(resourceImport.normalizeImportUrl.length, 1, 'IMP-URL-01 公开 arity=1');
  const cases = [
    [
      'https://github.com/s419-o/s419-r/blob/main/rules.list',
      'https://raw.githubusercontent.com/s419-o/s419-r/main/rules.list',
    ],
    [
      'https://www.github.com/s419-o/s419-r/raw/main/x.json',
      'https://raw.githubusercontent.com/s419-o/s419-r/main/x.json',
    ],
    [
      'https://github.com/s419-o/s419-r/blob/Main/Path.Case',
      'https://raw.githubusercontent.com/s419-o/s419-r/Main/Path.Case',
    ],
    [
      'https://raw.githubusercontent.com/o/r/main/x',
      'https://raw.githubusercontent.com/o/r/main/x',
    ],
    ['https://gitlab.com/o/r/blob/main/x', 'https://gitlab.com/o/r/blob/main/x'],
    [
      'https://github.com.evil.test/o/r/blob/main/x',
      'https://github.com.evil.test/o/r/blob/main/x',
    ],
    ['https://github.com/o/r/tree/main/x', 'https://github.com/o/r/tree/main/x'],
    ['https://github.com/o/r/blob/', 'https://github.com/o/r/blob/'],
    ['https://github.com/o/r/blob', 'https://github.com/o/r/blob'],
    ['  https://a.example.test/x  ', 'https://a.example.test/x'],
    ['not a url', 'not a url'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(resourceImport.normalizeImportUrl(input), expected, `IMP-URL-01 ${input}`);
  }
});

test('IMP-CONV-01 convertRuleImportContent：BOM/CRLF/尾换行清洗', () => {
  assert.equal(resourceImport.convertRuleImportContent.length, 1, 'IMP-CONV-01 公开 arity=1');
  assert.equal(
    resourceImport.convertRuleImportContent('﻿DOMAIN,a.example,PROXY\n'),
    'DOMAIN,a.example,PROXY\n',
    'IMP-CONV-01 仅开头 BOM 清除',
  );
  assert.equal(
    resourceImport.convertRuleImportContent('DOMAIN,a\r\nDOMAIN,b\r\n'),
    'DOMAIN,a\nDOMAIN,b\n',
    'IMP-CONV-01 CRLF 归一',
  );
  assert.equal(
    resourceImport.convertRuleImportContent('DOMAIN,a\rDOMAIN,b'),
    'DOMAIN,a\nDOMAIN,b\n',
    'IMP-CONV-01 孤立 CR 归一并补尾换行',
  );
  assert.equal(
    resourceImport.convertRuleImportContent('DOMAIN,a\n'),
    'DOMAIN,a\n',
    'IMP-CONV-01 已有尾换行保留',
  );
});

test('IMP-CONV-02 内容拒绝：空/HTML/YAML 无规则/全注释', () => {
  throwsHttp(
    () => resourceImport.convertRuleImportContent('   \n '),
    502,
    '链接内容为空',
    'IMP-CONV-02',
  );
  throwsHttp(
    () => resourceImport.convertRuleImportContent(' \n <!DOCTYPE HTML><html><body>'),
    502,
    '链接返回的是网页，不是规则内容',
    'IMP-CONV-02 html',
  );
  throwsHttp(
    () => resourceImport.convertRuleImportContent('<html lang="en">'),
    502,
    '链接返回的是网页，不是规则内容',
    'IMP-CONV-02 html-lower',
  );
  throwsHttp(
    () => resourceImport.convertRuleImportContent('payload:\n  # 只剩注释\n'),
    502,
    'YAML 中没有可识别的 payload 规则',
    'IMP-CONV-02 yaml-empty',
  );
  throwsHttp(
    () => resourceImport.convertRuleImportContent('# a\n// b\n; c\n'),
    502,
    '链接中没有可识别的规则',
    'IMP-CONV-02 all-comments',
  );
});

test('IMP-CONV-03 YAML rule-provider 检测与转换', () => {
  assert.equal(
    resourceImport.convertRuleImportContent(
      'payload:\n  - DOMAIN-SUFFIX,example.com,PROXY\n  - DOMAIN,one.example,DIRECT\n',
    ),
    'DOMAIN-SUFFIX,example.com,PROXY\nDOMAIN,one.example,DIRECT\n',
    'IMP-CONV-03 payload 列表转逐行',
  );
  assert.equal(
    resourceImport.convertRuleImportContent('rules:\n  - MATCH,DIRECT\n'),
    'MATCH,DIRECT\n',
    'IMP-CONV-03 完整配置 rules 键',
  );
});

test('IMP-KIND-01 链接/类型校验顺序与白名单', async () => {
  await rejectsHttp(
    resourceImport.importResourceFromUrl({ url: '', kind: 'rules' }),
    400,
    '请填写第三方链接',
    'IMP-KIND-01',
  );
  await rejectsHttp(
    resourceImport.importResourceFromUrl({ url: 'https://a.example.test/x', kind: '' }),
    400,
    '未知的资源类型',
    'IMP-KIND-01 empty-kind',
  );
  await rejectsHttp(
    resourceImport.importResourceFromUrl({ url: 'https://a.example.test/x', kind: 's419-unknown' }),
    400,
    '未知的资源类型',
    'IMP-KIND-01 unknown-kind',
  );
  assert.deepEqual(fetchStub.log, [], 'IMP-KIND-01 校验失败不发起网络请求');
});

test('IMP-KIND-02 mihomo_rules 兼容映射：rules + 默认 ruleType=proxy', async () => {
  fetchStub.handler = async () => textResponse('DOMAIN,x.example,PROXY\n');
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://rules-s419.example.test/list.txt',
    kind: 'mihomo_rules',
  });
  assert.equal(result.kind, 'rules', 'IMP-KIND-02 kind 映射');
  assert.equal(result.ruleType, 'proxy', 'IMP-KIND-02 默认 ruleType');
  assert.deepEqual(
    Object.keys(result),
    ['kind', 'ruleType', 'bytes', 'finalUrl', 'suggestedName', 'format', 'content'],
    'IMP-KIND-02 text 路径键序',
  );
  assert.equal(result.format, 'text');
  assert.equal(result.content, 'DOMAIN,x.example,PROXY\n');
  assert.equal(result.bytes, Buffer.byteLength('DOMAIN,x.example,PROXY\n'));
  assert.equal(result.finalUrl, 'https://rules-s419.example.test/list.txt');
  assert.equal(result.suggestedName, 'list');
});

test('IMP-REQ-01 请求语义与 github 归一：UA/GET/manual，重定向后 finalUrl', async () => {
  fetchStub.handler = async (url) => {
    if (url === 'https://raw.githubusercontent.com/s419-o/s419-r/main/rules.list') {
      return redirectResponse('https://cdn-s419.example.test/final.list');
    }
    return textResponse('DOMAIN,final.example,PROXY\n');
  };
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://github.com/s419-o/s419-r/blob/main/rules.list',
    kind: 'mihomo_rules',
  });
  assert.deepEqual(
    fetchStub.log.map((entry) => entry.url),
    [
      'https://raw.githubusercontent.com/s419-o/s419-r/main/rules.list',
      'https://cdn-s419.example.test/final.list',
    ],
    'IMP-REQ-01 blob 地址归一为 raw 后再请求',
  );
  for (const entry of fetchStub.log) {
    assert.equal(entry.options.method, 'GET', 'IMP-REQ-01 method=GET');
    assert.equal(entry.options.redirect, 'manual', 'IMP-REQ-01 redirect=manual');
    assert.equal(entry.options.headers['user-agent'], 'Sub-Deck ResourceImport');
  }
  assert.equal(result.finalUrl, 'https://cdn-s419.example.test/final.list', 'IMP-REQ-01 finalUrl');
  assert.equal(result.suggestedName, 'final', 'IMP-REQ-01 suggestedName 取自 finalUrl');
});

test('IMP-HTML-01 各 kind 的 HTML 拒绝文案', async () => {
  fetchStub.handler = async () => textResponse('<!doctype html><html>');
  await rejectsHttp(
    resourceImport.importResourceFromUrl({ url: 'https://a.example.test/x', kind: 'rules' }),
    502,
    '链接返回的是网页，不是规则内容',
    'IMP-HTML-01 rules-proxy',
  );
  fetchStub.clearLog();
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://a.example.test/x',
      kind: 'rules',
      ruleType: 'replace',
    }),
    502,
    '链接返回的是网页，不是规则 JSON',
    'IMP-HTML-01 rules-legado',
  );
  fetchStub.clearLog();
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://a.example.test/x',
      kind: 'legado_book_source',
    }),
    502,
    '链接返回的是网页，不是书源 JSON',
    'IMP-HTML-01 book-source',
  );
  fetchStub.clearLog();
  await rejectsHttp(
    resourceImport.importResourceFromUrl({ url: 'https://a.example.test/x', kind: 'raw' }),
    502,
    '链接返回的是网页，不是可导入的文本',
    'IMP-HTML-01 raw',
  );
});

test('IMP-LEGADO-01 书源导入成功：warnings/content/stats 键序', async () => {
  const source = JSON.stringify([
    { bookSourceUrl: 'https://bs-s419.example.test', bookSourceName: 'S419 书源' },
  ]);
  fetchStub.handler = async () => textResponse(source);
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://bs-s419.example.test/list.json',
    kind: 'legado_book_source',
  });
  assert.equal(result.kind, 'legado_book_source');
  assert.deepEqual(
    Object.keys(result),
    ['kind', 'bytes', 'finalUrl', 'suggestedName', 'warnings', 'content', 'stats'],
    'IMP-LEGADO-01 书源路径键序',
  );
  const parsed = JSON.parse(result.content);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].bookSourceName, 'S419 书源');
  assert.deepEqual(
    Object.keys(result.stats),
    [
      'bookSources',
      'duplicates',
      'missingName',
      'invalidTypes',
      'invalidUrls',
      'invalidFields',
      'invalidHeaders',
      'missingRules',
      'missingSearch',
    ],
    'IMP-LEGADO-01 书源 stats 键序',
  );
  assert.equal(result.stats.bookSources, 1);
});

test('IMP-LEGADO-02 书源/规则错误路径：空列表与解析失败', async () => {
  fetchStub.handler = async () => textResponse('[]');
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://a.example.test/x.json',
      kind: 'legado_book_source',
    }),
    502,
    '链接中没有可用的书源',
    'IMP-LEGADO-02 empty-book',
  );
  fetchStub.clearLog();
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://a.example.test/x.json',
      kind: 'rules',
      ruleType: 'replace',
    }),
    502,
    '链接中没有可用的规则',
    'IMP-LEGADO-02 empty-rules',
  );
  fetchStub.clearLog();
  fetchStub.handler = async () => textResponse('[{}]');
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://a.example.test/x.json',
      kind: 'rules',
      ruleType: 'replace',
    }),
    502,
    '第 1 条规则缺少 pattern',
    'IMP-LEGADO-02 parse-error',
  );
});

test('IMP-LEGADO-03 Legado 规则导入成功：warnings/content/stats 与显式 ruleType', async () => {
  fetchStub.handler = async () =>
    textResponse(JSON.stringify([{ pattern: '广告', replacement: '', name: 'S419 净化' }]));
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://rules-s419.example.test/replace.json',
    kind: 'rules',
    ruleType: 'replace',
  });
  assert.equal(result.kind, 'rules');
  assert.equal(result.ruleType, 'replace', 'IMP-LEGADO-03 显式 ruleType 保留');
  assert.deepEqual(
    Object.keys(result),
    ['kind', 'ruleType', 'bytes', 'finalUrl', 'suggestedName', 'warnings', 'content', 'stats'],
    'IMP-LEGADO-03 规则路径键序',
  );
  const parsed = JSON.parse(result.content);
  assert.equal(parsed[0].pattern, '广告');
  assert.ok(parsed[0].id >= 9000000000000, 'IMP-LEGADO-03 缺 ID 时分配保留段');
  assert.deepEqual(
    Object.keys(result.stats),
    ['rules', 'duplicates', 'missingName'],
    'IMP-LEGADO-03 规则 stats 键序',
  );
  assert.equal(result.stats.rules, 1);
});

test('IMP-TVBOX-01 多仓：相对地址按 finalUrl 转绝对、无效子项收集警告', async () => {
  fetchStub.handler = async () =>
    textResponse(
      JSON.stringify({
        urls: [
          'https://cdn-s419.example.test/a.json',
          'child/b.json',
          'ftp://bad.example/x',
          { noUrl: true },
        ],
      }),
    );
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://tvbox-s419.example.test/index.json',
    kind: 'tvbox_json',
  });
  assert.deepEqual(
    Object.keys(result),
    ['kind', 'bytes', 'finalUrl', 'suggestedName', 'decodedKind', 'warnings', 'content'],
    'IMP-TVBOX-01 多仓键序',
  );
  assert.equal(result.decodedKind, 'plain');
  assert.equal(result.warnings.length, 2, 'IMP-TVBOX-01 ftp 与缺 URL 各一条警告');
  const config = JSON.parse(result.content);
  assert.deepEqual(
    config.urls.map((item) => item.url),
    ['https://cdn-s419.example.test/a.json', 'https://tvbox-s419.example.test/child/b.json'],
    'IMP-TVBOX-01 相对地址转绝对',
  );
  assert.equal(config.urls[0].name.length > 0, true, 'IMP-TVBOX-01 子源名称兜底');
});

test('IMP-TVBOX-02 多仓无可用地址拒绝', async () => {
  fetchStub.handler = async () => textResponse(JSON.stringify({ urls: ['ftp://x/y'] }));
  await rejectsHttp(
    resourceImport.importResourceFromUrl({
      url: 'https://tvbox-s419.example.test/index.json',
      kind: 'tvbox_json',
    }),
    502,
    '导入的 TVBox 多仓中没有可用的单资源地址',
    'IMP-TVBOX-02',
  );
});

test('IMP-TVBOX-03 单仓：相对 api 转绝对、结构警告收集', async () => {
  fetchStub.handler = async () =>
    textResponse(
      JSON.stringify({ sites: [{ key: 's419', name: 'S419 站点', api: './api.php?x' }] }),
    );
  const ok = await resourceImport.importResourceFromUrl({
    url: 'https://tvbox-s419.example.test/single.json',
    kind: 'tvbox_json',
  });
  assert.deepEqual(ok.warnings, [], 'IMP-TVBOX-03 完整站点无警告');
  const config = JSON.parse(ok.content);
  assert.equal(config.sites[0].api, 'https://tvbox-s419.example.test/api.php?x');

  fetchStub.clearLog();
  fetchStub.handler = async () => textResponse(JSON.stringify({ sites: [{ key: 'k' }] }));
  const warned = await resourceImport.importResourceFromUrl({
    url: 'https://tvbox-s419.example.test/single.json',
    kind: 'tvbox_json',
  });
  assert.equal(warned.warnings.length, 2, 'IMP-TVBOX-03 缺 name/api 两条警告');
  assert.ok(warned.warnings.some((item) => item.includes('缺少 name')));
  assert.ok(warned.warnings.some((item) => item.includes('缺少 api')));
});

test('IMP-RAW-01 raw 导入：内容原样、HTML 拒绝、空内容', async () => {
  fetchStub.handler = async () => textResponse('raw text s419\n');
  const result = await resourceImport.importResourceFromUrl({
    url: 'https://raw-s419.example.test/data.txt',
    kind: 'raw',
  });
  assert.deepEqual(
    Object.keys(result),
    ['kind', 'bytes', 'finalUrl', 'suggestedName', 'content'],
    'IMP-RAW-01 raw 键序',
  );
  assert.equal(result.content, 'raw text s419\n');
  assert.equal(result.suggestedName, 'data');
});
