import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tvbox-test-'));
process.env.DATA_DIR = dataDir;

const {
  collectTvboxWarnings,
  decodeTvboxPayload,
  normalizeTvboxSpec,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
  buildTvboxConfig,
  fetchRemoteText,
} = await import('../src/tvbox.js');
const { createToolIo } = await import('../src/modules/ai-tools/io.js');
const { normalizeResourceInput, renderPublicContent } = await import('../src/resources.js');
const { db } = await import('../src/db.js');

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

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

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

test('normalizeTvboxSpec 归一化源、去重并设置默认值', () => {
  const result = normalizeTvboxSpec({
    sources: [
      { name: '主源', url: ' https://example.com/tvbox.json#x ', enabled: true },
      { name: '重复', url: 'https://example.com/tvbox.json', enabled: true },
      { name: '停用', url: 'ftp://example.com/a.json', enabled: false },
    ],
    customResourceIds: ['3', 3, 0, 'x'],
    options: { cacheTtl: 99999, dedupe: 'bad' },
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.value.sources.length, 1);
  assert.equal(result.value.sources[0].url, 'https://example.com/tvbox.json');
  assert.deepEqual(result.value.customResourceIds, [3]);
  assert.equal(result.value.options.cacheTtl, 300);
  assert.equal(result.value.options.dedupe, 'smart');
  assert.match(result.warnings.join('\n'), /URL 重复/);
  assert.match(result.warnings.join('\n'), /只支持 http\/https/);
  assert.match(result.warnings.join('\n'), /cacheTtl/);
  assert.match(result.warnings.join('\n'), /dedupe/);
});

test('normalizeTvboxSpec 拒绝没有可用来源的空聚合', () => {
  const result = normalizeTvboxSpec({ sources: [], customResourceIds: [] });
  assert.match(result.errors.join('\n'), /至少勾选一个/);
});

test('远程源未填写名称时使用主机名', () => {
  const result = normalizeTvboxSpec({
    sources: [{ url: 'https://tv.example.com/config.json' }],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.sources[0].name, 'tv.example.com');
});

test('2423 AES 加密源可以解码并跳过整行注释', () => {
  const plain = `// generated\n## json\n{"sites":[{"key":"k","name":"线路","api":"http://example.com/api"}]}`;
  const payload = encrypt2423(plain, 'testkey', 'abcdefghijklm');
  const decoded = decodeTvboxPayload(payload);
  assert.equal(decoded.kind, '2423');
  const parsed = parseTvboxJson(decoded.text);
  assert.equal(parsed.sites[0].key, 'k');
});

test('TVBox JSON 字符串内的原始控制字符会被转义后解析', () => {
  const source =
    '{"sites":[{"key":"k","name":"线路","api":"http://example.com/api","ext":{"简介":"喜欢热闹还是喜欢安静\r\n       ","备注":"a\tb"}}]}';
  const parsed = parseTvboxJson(source);
  assert.equal(parsed.sites[0].ext['简介'], '喜欢热闹还是喜欢安静\r\n       ');
  assert.equal(parsed.sites[0].ext['备注'], 'a\tb');
  assert.throws(() => parseTvboxJson('{"sites":['), /不是合法 JSON/);
});

test('远程源的相对 jar 路径会按源 URL 解析为绝对地址', async () => {
  globalThis.fetch = async () =>
    jsonResponse({
      spider: './jar/spider.jar;md5;abc',
      sites: [
        { key: 'type3', name: '类型3', type: 3, api: 'csp_demo' },
        { key: 'relative', name: '相对 jar', type: 0, api: 'http://a.example/api', jar: './site.jar' },
        { key: 'absolute', name: '绝对 jar', type: 0, api: 'http://b.example/api', jar: 'https://cdn.example/b.jar' },
      ],
    });

  const result = await buildTvboxConfig({
    sources: [{ name: 'rel', url: 'https://1.1.1.1/dir/config.json' }],
  });
  const byKey = Object.fromEntries(result.config.sites.map((site) => [site.key, site]));

  assert.equal(result.config.spider, 'https://1.1.1.1/dir/jar/spider.jar;md5;abc');
  assert.equal(byKey.type3.jar, 'https://1.1.1.1/dir/jar/spider.jar;md5;abc');
  assert.equal(byKey.relative.jar, 'https://1.1.1.1/dir/site.jar');
  assert.equal(byKey.absolute.jar, 'https://cdn.example/b.jar');
});

test('跨源重定向会丢弃自定义请求头', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: { ...(init.headers || {}) } });
    if (String(url).includes('/start.json')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://8.8.8.8/final.json' },
      });
    }
    return jsonResponse({
      sites: [{ key: 'redirected', name: '重定向', type: 0, api: 'http://example.com/api' }],
    });
  };

  const result = await buildTvboxConfig({
    sources: [
      {
        name: 'redirect',
        url: 'https://1.1.1.1/start.json',
        headers: { Authorization: 'Bearer top-secret', 'X-Source': 'demo' },
      },
    ],
  });

  assert.equal(result.stats.sites, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer top-secret');
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers['X-Source'], undefined);
  assert.equal(calls[1].headers.accept, 'application/json,text/plain,*/*');
});

// SEC P2-7：fetchRemoteText 与 MCP 上游共用跨源剥离纯函数（口径对齐）。
function redirectChainFetch(chain, calls) {
  return async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: { ...(init.headers || {}) } });
    const next = chain[calls.length - 1];
    if (next) return new Response(null, { status: 302, headers: { location: next } });
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

const FAKE_SOURCE_HEADERS = { Authorization: 'Bearer fake-tvbox', 'X-Source': 'fake', Accept: 'fake/custom' };

for (const [label, start, next, cross] of [
  ['host 不同', 'https://1.1.1.1/a.json', 'https://8.8.8.8/b.json', true],
  ['port 不同', 'https://1.1.1.1/a.json', 'https://1.1.1.1:8443/b.json', true],
  ['scheme 不同', 'https://1.1.1.1/a.json', 'http://1.1.1.1/b.json', true],
  ['同源', 'https://1.1.1.1/a.json', 'https://1.1.1.1:443/b.json', false],
]) {
  test(`fetchRemoteText 重定向（${label}）：${cross ? '丢弃' : '保留'}自定义头`, async () => {
    const calls = [];
    globalThis.fetch = redirectChainFetch([next], calls);
    const result = await fetchRemoteText(start, { headers: FAKE_SOURCE_HEADERS });
    assert.equal(result.text, 'ok');
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.method === 'GET'));
    const second = calls[1].headers;
    if (cross) {
      assert.deepEqual(Object.keys(second).sort(), ['accept', 'user-agent']);
      assert.equal(second.accept, 'application/json,text/plain,*/*');
      assert.equal(second['user-agent'], 'Sub-Deck TVBoxAggregate');
    } else {
      assert.equal(second.Authorization, 'Bearer fake-tvbox');
      assert.equal(second['X-Source'], 'fake');
    }
  });
}

test('fetchRemoteText A→B→A：回到 A 不恢复自定义头', async () => {
  const calls = [];
  globalThis.fetch = redirectChainFetch(['https://8.8.8.8/b.json', 'https://1.1.1.1/c.json'], calls);
  await fetchRemoteText('https://1.1.1.1/a.json', { headers: FAKE_SOURCE_HEADERS });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].headers.Authorization, 'Bearer fake-tvbox');
  for (const call of calls.slice(1)) {
    assert.deepEqual(Object.keys(call.headers).sort(), ['accept', 'user-agent']);
  }
});

test('AI 工具 io 注入的 fetchRemoteText 跨源同样丢弃自定义头', async () => {
  const calls = [];
  const io = createToolIo({ fetch: redirectChainFetch(['https://8.8.8.8/b.json'], calls) });
  const result = await io.fetchRemoteText('https://1.1.1.1/a.json', { headers: FAKE_SOURCE_HEADERS });
  assert.equal(result.text, 'ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer fake-tvbox');
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers['X-Source'], undefined);
  assert.equal(calls[1].headers.Accept, undefined);
});

test('相对 jar 路径按重定向后的最终地址解析', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).includes('/start.json')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://8.8.8.8/cdn/config.json' },
      });
    }
    return jsonResponse({
      spider: './jar/spider.jar',
      sites: [{ key: 'rel', name: '相对 jar', type: 3, api: 'csp_demo' }],
    });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: 'redirect', url: 'https://1.1.1.1/start.json' }],
  });

  assert.equal(result.config.spider, 'https://8.8.8.8/cdn/jar/spider.jar');
  assert.equal(result.config.sites[0].jar, 'https://8.8.8.8/cdn/jar/spider.jar');
});

test('相对 api、ext、logo 等资源路径会按来源地址解析', () => {
  const config = {
    logo: './logo.gif',
    wallpaper: './wallpaper.jpg',
    spider: './svip.jar',
    sites: [
      {
        key: 'plugin',
        name: '插件线路',
        api: './py/plugin.py',
        ext: './XBPQ/plugin.json',
        jar: './jar/plugin.jar',
      },
      {
        key: 'class',
        name: '内置线路',
        api: 'csp_Demo',
        ext: 'ext-common',
      },
      {
        key: 'drpy',
        name: 'drpy 线路',
        api: './drpy_libs/drpy2.min.js',
        ext: { json: './json/drpy.json', regex: ['/tos-cn'] },
      },
    ],
    lives: [{ name: '直播', url: './live/list.txt', logo: './live.png' }],
    parses: [{ name: '解析', url: './parse' }],
  };

  const resolvedCount = resolveRelativeTvboxUrls(
    config,
    'https://origin.example/dir/config.json'
  );

  assert.equal(config.logo, 'https://origin.example/dir/logo.gif');
  assert.equal(config.wallpaper, 'https://origin.example/dir/wallpaper.jpg');
  assert.equal(config.spider, 'https://origin.example/dir/svip.jar');
  assert.equal(config.sites[0].api, 'https://origin.example/dir/py/plugin.py');
  assert.equal(config.sites[0].ext, 'https://origin.example/dir/XBPQ/plugin.json');
  assert.equal(config.sites[0].jar, 'https://origin.example/dir/jar/plugin.jar');
  assert.equal(config.sites[1].api, 'csp_Demo');
  assert.equal(config.sites[1].ext, 'ext-common');
  assert.equal(
    config.sites[2].ext.json,
    'https://origin.example/dir/json/drpy.json'
  );
  assert.deepEqual(config.sites[2].ext.regex, ['/tos-cn']);
  assert.equal(config.lives[0].url, 'https://origin.example/dir/live/list.txt');
  assert.equal(config.lives[0].logo, 'https://origin.example/dir/live.png');
  assert.equal(config.parses[0].url, 'https://origin.example/dir/parse');
  assert.ok(resolvedCount >= 10);
});

async function buildMultiSourceMergeConfig() {
  const sourceA = {
    spider: 'https://example.com/a.jar',
    sites: [
      { key: 'common', name: '共同线路', type: 3, api: 'csp_common', ext: 'ext-common' },
      { key: 'sharedKey', name: 'A 线路', type: 0, api: 'http://a.example/api' },
      { key: 'onlyA', name: '仅 A', type: 0, api: 'http://a.example/only' },
    ],
    lives: [{ name: 'A 直播', url: 'http://a.example/live' }],
    parses: [{ name: 'A 解析', url: 'http://a.example/parse' }],
    rules: [{ name: 'rule-a', hosts: ['a.example'] }],
  };
  const sourceB = {
    spider: 'https://example.com/b.jar',
    sites: [
      {
        key: 'common',
        name: '共同线路',
        type: 3,
        api: 'csp_common',
        ext: 'ext-common',
        jar: 'https://example.com/b-site.jar',
      },
      { key: 'sharedKey', name: 'B 线路', type: 0, api: 'http://b.example/api' },
      { key: 'onlyB', name: '仅 B', type: 0, api: 'http://b.example/only' },
    ],
    lives: [{ name: 'B 直播', url: 'http://b.example/live' }],
    parses: [{ name: 'B 解析', url: 'http://b.example/parse' }],
    rules: [{ name: 'rule-b', hosts: ['b.example'] }],
  };

  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.includes('a.json')) return jsonResponse(sourceA);
    if (value.includes('b.json')) return jsonResponse(sourceB);
    return new Response('not found', { status: 404 });
  };

  const spec = {
    sources: [
      { name: 'a', url: 'https://1.1.1.1/a.json' },
      { name: 'b', url: 'https://8.8.8.8/b.json' },
    ],
  };
  const result = await buildTvboxConfig(spec);
  return result;
}

function assertMultiSourceMergeResult(result) {
  assert.equal(result.stats.sitesInput, 6);
  assert.equal(result.stats.sites, 5);
  assert.equal(result.stats.duplicatesMerged, 1);
  assert.equal(result.stats.keyCollisionsRenamed, 1);
  assert.equal(result.stats.lives, 2);
  assert.equal(result.stats.parses, 2);
  assert.equal(result.stats.rules, 2);
  assert.equal(result.stats.sitesWithoutJar, 0);
  assert.equal(result.stats.jarInjected, 1);

  const keys = result.config.sites.map((site) => site.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes('sharedKey'));
  assert.ok(keys.includes('sharedKey__b'));
  const common = result.config.sites.find((site) => site.key === 'common');
  assert.equal(common.jar, 'https://example.com/b-site.jar');
  assert.deepEqual(
    result.stats.renamed,
    [{ from: 'sharedKey', to: 'sharedKey__b', source: 'b' }]
  );
}

test('多线路合并保留不同线路、合并真重复并给冲突 key 改名', async () => {
  const result = await buildMultiSourceMergeConfig();
  assertMultiSourceMergeResult(result);
});

test('多仓索引会展开 TVBox 单资源，并使用 urls 中的 name 作为名称', async () => {
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value === 'https://1.1.1.1/dc/') {
      return jsonResponse({
        urls: [
          { name: '单资源 A', url: './a.json' },
          { name: '单资源 B', url: 'https://8.8.8.8/b.json' },
        ],
      });
    }
    if (value === 'https://1.1.1.1/dc/a.json') {
      return jsonResponse({
        spider: './jar/spider.jar',
        sites: [{ key: 'a-site', name: 'A 线路', type: 3, api: 'csp_a' }],
      });
    }
    if (value === 'https://8.8.8.8/b.json') {
      return jsonResponse({
        sites: [{ key: 'b-site', name: 'B 线路', type: 0, api: 'http://b.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: '多仓入口', url: 'https://1.1.1.1/dc/' }],
  });

  assert.equal(result.stats.configuredSources, 1);
  assert.equal(result.stats.sources, 2);
  assert.equal(result.stats.remoteSources, 2);
  assert.equal(result.stats.multiRepoChildren, 2);
  assert.deepEqual(
    result.config.sites.map((site) => site.key).sort(),
    ['a-site', 'b-site']
  );
  const byKey = Object.fromEntries(result.config.sites.map((site) => [site.key, site]));
  assert.equal(byKey['a-site'].jar, 'https://1.1.1.1/dc/jar/spider.jar');
  assert.deepEqual(
    result.sources.map((source) => ({
      name: source.name,
      multiRepo: source.multiRepo,
      parentName: source.parentName,
    })),
    [
      { name: '单资源 A', multiRepo: true, parentName: '多仓入口' },
      { name: '单资源 B', multiRepo: true, parentName: '多仓入口' },
    ]
  );
});

test('多仓中的单资源部分失败时保留其他资源并记录错误', async () => {
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value === 'https://1.1.1.1/root.json') {
      return jsonResponse({
        urls: [
          { name: '可用单资源', url: 'https://1.1.1.1/good.json' },
          { name: '失效单资源', url: 'https://8.8.8.8/bad.json' },
        ],
      });
    }
    if (value === 'https://1.1.1.1/good.json') {
      return jsonResponse({
        sites: [{ key: 'good', name: '可用线路', type: 0, api: 'http://good.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: '多仓', url: 'https://1.1.1.1/root.json' }],
  });

  assert.equal(result.stats.sites, 1);
  assert.equal(result.stats.sourceErrors, 1);
  assert.equal(result.criticalErrors.length, 0);
  assert.equal(result.sourceErrors[0].name, '失效单资源');
  assert.match(result.sourceErrors[0].message, /HTTP 404/);
  assert.match(result.warnings.join('\n'), /失效单资源：源返回 HTTP 404/);
});

test('整个多仓没有任何可用子源时记为关键错误', async () => {
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value === 'https://1.1.1.1/root.json') {
      return jsonResponse({
        urls: [{ name: '失效单资源', url: 'https://1.1.1.1/missing.json' }],
      });
    }
    if (value === 'https://8.8.8.8/good.json') {
      return jsonResponse({
        sites: [{ key: 'good', name: '可用线路', type: 0, api: 'http://good.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [
      { name: '空多仓', url: 'https://1.1.1.1/root.json' },
      { name: '可用源', url: 'https://8.8.8.8/good.json' },
    ],
  });

  assert.equal(result.stats.sites, 1);
  assert.equal(result.stats.sourceErrors, 1);
  assert.equal(result.stats.criticalErrors, 1);
  assert.equal(result.criticalErrors[0].name, '失效单资源');
});

test('多仓 urls 中的 url 必须是 TVBox 单资源地址', async () => {
  let fetchCount = 0;
  globalThis.fetch = async (url) => {
    fetchCount += 1;
    const value = String(url);
    if (value === 'https://1.1.1.1/root.json') {
      return jsonResponse({
        urls: [
          { name: '嵌套多仓', url: 'https://1.1.1.1/loop.json' },
          { name: '正常单资源', url: 'https://1.1.1.1/leaf.json' },
        ],
      });
    }
    if (value === 'https://1.1.1.1/loop.json') {
      return jsonResponse({
        urls: [{ name: '回到入口', url: 'https://1.1.1.1/root.json' }],
      });
    }
    if (value === 'https://1.1.1.1/leaf.json') {
      return jsonResponse({
        sites: [{ key: 'leaf', name: '正常线路', type: 0, api: 'http://leaf.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: '多仓入口', url: 'https://1.1.1.1/root.json' }],
  });

  assert.equal(fetchCount, 3);
  assert.equal(result.stats.sites, 1);
  assert.equal(result.stats.sourceErrors, 1);
  assert.equal(result.sourceErrors[0].name, '嵌套多仓');
  assert.match(result.sourceErrors[0].message, /单资源地址/);
  assert.match(result.warnings.join('\n'), /单资源地址/);
});

test('重复的多仓单资源地址只抓取一次', async () => {
  let fetchCount = 0;
  globalThis.fetch = async (url) => {
    fetchCount += 1;
    const value = String(url);
    if (value === 'https://1.1.1.1/root.json') {
      return jsonResponse({
        urls: [
          { name: '单资源', url: 'https://1.1.1.1/leaf.json' },
          { name: '重复单资源', url: 'https://1.1.1.1/leaf.json' },
        ],
      });
    }
    if (value === 'https://1.1.1.1/leaf.json') {
      return jsonResponse({
        sites: [{ key: 'leaf', name: '正常线路', type: 0, api: 'http://leaf.example/api' }],
      });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: '多仓入口', url: 'https://1.1.1.1/root.json' }],
  });

  assert.equal(fetchCount, 2);
  assert.equal(result.stats.sites, 1);
  assert.equal(result.stats.sourceErrors, 0);
  assert.match(result.warnings.join('\n'), /地址重复/);
});

test('内联 custom 与远程源一起参与合并', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /remote\.json/);
    return jsonResponse({
      sites: [{ key: 'remote', name: '远程', type: 0, api: 'http://remote.example/api' }],
    });
  };

  const result = await buildTvboxConfig({
    sources: [{ name: 'remote', url: 'https://1.1.1.1/remote.json' }],
    custom: {
      sites: [{ key: 'inline', name: '内联', type: 0, api: 'http://inline.example/api' }],
    },
  });

  assert.equal(result.stats.sites, 2);
  assert.equal(result.stats.inlineCustom, 1);
  assert.deepEqual(
    result.config.sites.map((site) => site.key).sort(),
    ['inline', 'remote']
  );
});

test('更新资源时忽略传入的 kind，仍按已有类型校验', () => {
  const result = normalizeResourceInput(
    {
      name: '测试源',
      slug: 'test-source',
      kind: 'raw',
      content: '{"sites":[',
      enabled: true,
    },
    {
      name: '测试源',
      slug: 'test-source',
      kind: 'tvbox_json',
      content: '{"sites":[]}',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      description: '',
      accessToken: '',
      enabled: true,
    }
  );

  assert.equal(result.value.kind, 'tvbox_json');
  assert.match(result.errors.join('\n'), /JSON 解析失败/);
});

test('保存带原始控制字符的 TVBox 源时输出合法 JSON', () => {
  const result = normalizeResourceInput({
    name: '控制字符源',
    slug: 'control-char-source',
    kind: 'tvbox_json',
    content:
      '{"sites":[{"key":"k","name":"线路","api":"http://example.com/api","ext":{"简介":"第一行\r\n第二行"}}]}',
    enabled: true,
  });

  assert.deepEqual(result.errors, []);
  const parsed = JSON.parse(result.value.content);
  assert.equal(parsed.sites[0].ext['简介'], '第一行\r\n第二行');
});

test('保存带来源地址的 TVBox 源时把相对资源路径转为绝对地址', () => {
  const result = normalizeResourceInput({
    name: '相对路径源',
    slug: 'relative-path-source',
    kind: 'tvbox_json',
    sourceUrl: 'https://origin.example/dir/config.json',
    content: JSON.stringify({
      logo: './logo.gif',
      sites: [
        {
          key: 'plugin',
          name: '插件线路',
          api: './py/plugin.py',
          ext: './XBPQ/plugin.json',
        },
      ],
    }),
    enabled: true,
  });

  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /相对资源路径/);
  const parsed = JSON.parse(result.value.content);
  assert.equal(parsed.logo, 'https://origin.example/dir/logo.gif');
  assert.equal(parsed.sites[0].api, 'https://origin.example/dir/py/plugin.py');
  assert.equal(parsed.sites[0].ext, 'https://origin.example/dir/XBPQ/plugin.json');
});

test('公开输出会修正旧内容中的相对资源路径', () => {
  const { body } = renderPublicContent({
    kind: 'tvbox_json',
    sourceUrl: 'https://origin.example/dir/config.json',
    content: JSON.stringify({
      logo: './logo.gif',
      sites: [{ key: 'plugin', name: '插件线路', api: './py/plugin.py' }],
    }),
  });

  const parsed = JSON.parse(body);
  assert.equal(parsed.logo, 'https://origin.example/dir/logo.gif');
  assert.equal(parsed.sites[0].api, 'https://origin.example/dir/py/plugin.py');
});

test('多仓索引可以保存为 TVBox 源，并按来源地址解析相对子地址', () => {
  const result = normalizeResourceInput({
    name: '多仓索引',
    slug: 'multi-repo-resource',
    kind: 'tvbox_json',
    sourceUrl: 'https://example.com/dir/index.json',
    content: JSON.stringify({
      urls: [
        { name: '单资源 A', url: './a.json' },
        { name: '单资源 B', url: 'https://cdn.example.com/b.json' },
      ],
    }),
    enabled: true,
  });

  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /包含 2 个单资源/);
  assert.deepEqual(JSON.parse(result.value.content).urls, [
    { name: '单资源 A', url: 'https://example.com/dir/a.json' },
    { name: '单资源 B', url: 'https://cdn.example.com/b.json' },
  ]);
});

test('TVBox 多仓资源没有可用单资源地址时拒绝保存', () => {
  const result = normalizeResourceInput({
    name: '空多仓',
    slug: 'empty-multi-repo',
    kind: 'tvbox_json',
    content: JSON.stringify({
      urls: [{ name: '失效地址', url: 'ftp://example.com/tvbox.json' }],
    }),
    enabled: true,
  });

  assert.match(result.errors.join('\n'), /没有可用的单资源地址/);
});

test('TVBox 单仓会汇总站点、直播源和解析器的字段问题', () => {
  const warnings = collectTvboxWarnings(
    {
      sites: [
        { key: 'a', name: 'A', api: 'https://a.example/api' },
        { key: 'a', name: '', api: '' },
        { key: 'b', name: 'B', api: 'https://b.example/api', type: '3', ext: [] },
        { name: '无 key', api: 'https://c.example/api' },
        'not-an-object',
      ],
      lives: [
        { name: '', urls: [{ url: 123 }, 5] },
      ],
      parses: [{ name: '', type: {}, url: '' }],
    },
    '测试配置'
  );
  const text = warnings.join('\n');
  assert.match(text, /有 1 个站点不是对象/);
  assert.match(text, /缺少 key/);
  assert.match(text, /站点 key 重复/);
  assert.match(text, /缺少 name/);
  assert.match(text, /缺少 api/);
  assert.match(text, /站点字段类型不符合预期/);
  assert.match(text, /直播源字段类型不符合预期/);
  assert.match(text, /解析器缺少 name \/ url/);
  assert.match(text, /解析器字段类型不符合预期/);
});

test('TVBox 单仓保存时复用同一套结构警告', () => {
  const result = normalizeResourceInput({
    name: '警告源',
    slug: 'warning-source',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 'same', name: 'A', api: 'https://a.example/api' }],
      lives: [{ name: '直播', url: 'https://live.example/list.txt' }],
      duplicate: true,
    }),
    enabled: true,
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});
