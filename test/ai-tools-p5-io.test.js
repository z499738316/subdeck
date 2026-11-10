import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

/*
 * P5 · AI 工具 IO 注入端口测试（01 §4/§8，test-plan T15/T16）。
 *
 * 生产默认仍然使用 tvbox.js 的 assertSafeUrl + 全局 fetch；本文件只验证
 * createAiToolContext({ io }) 注入的精确 origin 校验器与 fetch 实现会贯穿
 * fetchRemoteText / fetchStageText，因此测试可以在 127.0.0.1 stub 上跑真实
 * HTTP 链路，而不依赖 NODE_ENV 分支或放宽私网限制。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-tools-p5-io-'));
process.env.DATA_DIR = dataDir;

const { createAiToolContext, executeAiTool } = await import('../src/modules/ai-tools/service.js');
const { db } = await import('../src/db.js');

const realFetch = globalThis.fetch;
const originalFetch = globalThis.fetch;
let server = null;

function stubHandler(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>P5 stub</title></head><body>P5 stub page</body></html>');
    return;
  }
  if (url.pathname === '/play.m3u8') {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
    res.end('#EXTM3U\n');
    return;
  }
  if (url.searchParams.get('ac') === 'detail') {
    sendJson(res, 200, {
      list: [
        {
          vod_id: '1',
          vod_name: 'P5 测试影片',
          vod_play_url: `正片$http://${req.headers.host}/play.m3u8`,
        },
      ],
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8' });
  res.end('<rss><list><video><id>1</id><name>P5 测试影片</name></video></list></rss>');
}

test.before(async () => {
  server = await startFakeServer(stubHandler);
});

test.after(async () => {
  if (server) await server.close();
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function injectedIo(origin, seen) {
  return {
    assertSafeUrl: async (raw) => {
      const parsed = new URL(raw);
      if (parsed.origin !== origin) throw new Error('origin_not_allowed');
      return parsed;
    },
    fetch: (url, options) => {
      seen.push(String(url));
      return realFetch(String(url), options);
    },
  };
}

test('默认工具 IO 沿用生产 assertSafeUrl：127.0.0.1 stub 被阻止', async () => {
  const ctx = createAiToolContext();
  const blocked = await executeAiTool('fetch_url', { url: `${server.url}/page` }, ctx);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /内网|本地/);
  assert.equal(server.requests.length, 0);
});

test('注入精确 origin 校验器与 fetch 后，抓取/探测/实测链路命中 127.0.0.1 stub', async () => {
  const origin = server.url;
  const seen = [];
  const ctx = createAiToolContext({ io: injectedIo(origin, seen) });
  const blockedFetch = () => {
    throw new Error('不应调用全局 fetch');
  };
  globalThis.fetch = blockedFetch;
  try {
    const fetched = await executeAiTool('fetch_url', { url: `${origin}/page` }, ctx);
    assert.equal(fetched.ok, true);
    assert.match(fetched.text, /P5 stub page/);
    assert.equal(fetched.finalUrl, `${origin}/page`);

    const probed = await executeAiTool(
      'probe_tvbox_api',
      { url: `${origin}/api.php/provide/vod/` },
      ctx,
    );
    assert.equal(probed.ok, true);
    assert.equal(probed.isCms, true);

    const tested = await executeAiTool(
      'test_tvbox_site',
      { url: `${origin}/api.php/provide/vod/`, type: 0, keyword: '测试' },
      ctx,
    );
    assert.equal(tested.ok, true);
    assert.equal(tested.verdict, 'pass');
    assert.deepEqual(
      tested.stages.map((stage) => stage.stage),
      ['search', 'detail', 'play'],
    );
    assert.ok(tested.stages.every((stage) => stage.ok));
    assert.equal(globalThis.fetch, blockedFetch);
    assert.ok(seen.length >= 4);
    assert.ok(seen.every((url) => new URL(url).origin === origin));

    const foreign = await executeAiTool('fetch_url', { url: 'http://127.0.0.1:1/' }, ctx);
    assert.equal(foreign.ok, false);
    assert.match(foreign.error, /origin_not_allowed/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
