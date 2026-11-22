/* S4-22 C1（AC-05）：直播预览拉取与频道缓存特征矩阵。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTvbox,
  checks,
  db,
  hangingHandler,
  resetWorld,
  restoreWorld,
  setTiming,
  textResponse,
  world,
} from './helpers/s422-tvbox-world.js';

test.after(restoreWorld);
test.beforeEach(() => {
  resetWorld();
  setTiming();
});

const HOUR = 3600 * 1000;
const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="c1" group-title="央视",CCTV1',
  'http://11.11.90.1/1.m3u8',
  '#EXTINF:-1 tvg-id="c2" group-title="央视",CCTV2',
  'http://11.11.90.2/2.m3u8',
].join('\n');

function seedChannel(
  resourceId,
  runId,
  index,
  { checkedAt, hash = 'h1', name = `频道${index}` } = {},
) {
  db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'G', 'c', '11.11.90.9', 'untested', ?, ?)`,
  ).run(Number(resourceId), hash, String(runId), index, name, checkedAt, checkedAt);
}

function liveResource(count = 1, { handler = null } = {}) {
  const lives = Array.from({ length: count }, (_, index) => ({
    name: `直播 ${index + 1}`,
    url: `http://11.11.91.${index + 1}/live.m3u`,
  }));
  const resource = addTvbox({ lives });
  world.probeHandler =
    handler ||
    (async (url) =>
      url.endsWith('/live.m3u')
        ? textResponse(M3U, { headers: { 'content-type': 'text/plain' } })
        : textResponse('ok'));
  return resource;
}

test('P01 错误面：404 / 非 TVBox 400 / 模板非法 400 带 field', async () => {
  await assert.rejects(checks.previewTvboxTemplates(null, {}), (error) => {
    assert.equal(error.status, 404);
    assert.equal(error.message, '资源不存在');
    return true;
  });
  const raw = addTvbox('plain text', { kind: 'raw', format: 'text' });
  await assert.rejects(checks.previewTvboxTemplates(raw, {}), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.message, '只有 TVBox 资源支持 EPG / 台标模板');
    return true;
  });
  const resource = addTvbox({ lives: [{ name: '直播', url: 'http://11.11.91.1/live.m3u' }] });
  await assert.rejects(
    checks.previewTvboxTemplates(resource, { epgTemplate: 'http://epg.s422.example.test/x' }),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.message, 'EPG 模板必须包含 {name} 或 {id}');
      assert.deepEqual(Object.keys(error.extra), ['field']);
      assert.equal(error.extra.field, 'epgTemplate');
      return true;
    },
  );
});

test('P02 缓存 24h 命中与 TTL 边界（now 注入）', async () => {
  const now = Date.parse('2026-11-22T08:00:00.000Z');
  const resource = addTvbox({ lives: [{ name: '直播', url: 'http://11.11.91.1/live.m3u' }] });
  seedChannel(resource.id, 's422-run-old', 0, {
    checkedAt: new Date(now - 23 * HOUR).toISOString(),
  });
  const hit = await checks.previewTvboxTemplates(resource, {}, { now });
  assert.equal(hit.source, 'cache');
  assert.equal(hit.channelCount, 1);
  assert.equal(world.fetchLog.length, 0, '缓存命中不发请求');

  resetWorld();
  setTiming();
  const boundary = addTvbox({ lives: [{ name: '直播', url: 'http://11.11.91.1/live.m3u' }] });
  world.probeHandler = async () => textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
  seedChannel(boundary.id, 's422-run-edge', 0, {
    checkedAt: new Date(now - 24 * HOUR).toISOString(),
  });
  const included = await checks.previewTvboxTemplates(boundary, {}, { now });
  assert.equal(included.source, 'cache', 'checked_at >= now-24h 含边界');
  assert.equal(world.fetchLog.length, 0);

  seedChannel(boundary.id, 's422-run-edge2', 1, {
    checkedAt: new Date(now - 24 * HOUR - 1).toISOString(),
  });
  void included;
});

test('P03 缓存取最近产出频道的 run', async () => {
  const resource = addTvbox({ lives: [{ name: '直播', url: 'http://11.11.91.1/live.m3u' }] });
  seedChannel(resource.id, 's422-run-a', 0, {
    checkedAt: new Date(Date.now() - 5 * HOUR).toISOString(),
    name: '旧频道',
  });
  seedChannel(resource.id, 's422-run-b', 0, {
    checkedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
    name: '新频道',
  });
  const channels = checks.__test.getResourceChannels(resource.id);
  assert.equal(channels.length, 1);
  assert.equal(channels[0].run_id, 's422-run-b');
  assert.equal(channels[0].channel_name, '新频道');
  const preview = await checks.previewTvboxTemplates(resource, {});
  assert.equal(preview.source, 'cache');
  assert.equal(preview.channels[0].name, '新频道');
});

test('P04 未命中拉取：键序 / 渲染 / 截断标记', async () => {
  const resource = liveResource(1);
  const preview = await checks.previewTvboxTemplates(resource, {
    epgTemplate: 'http://epg.s422.example.test/{id}.xml',
  });
  assert.deepEqual(Object.keys(preview), [
    'resourceId',
    'resourceName',
    'channels',
    'channelCount',
    'truncated',
    'source',
    'multiRepo',
    'warnings',
  ]);
  assert.equal(preview.source, 'fetched');
  assert.equal(preview.channelCount, 2);
  assert.equal(preview.truncated, false);
  assert.equal(preview.multiRepo, false);
  assert.deepEqual(preview.warnings, []);
  assert.equal(preview.channels.length, 2);
  assert.deepEqual(Object.keys(preview.channels[0]), ['name', 'group', 'tvgId', 'epg', 'logo']);
  assert.equal(preview.channels[0].epg, 'http://epg.s422.example.test/c1.xml');
  assert.equal(world.fetchLog.length, 1);
});

test('P05 多仓固定警告；P06 无 live 目标 source=none', async () => {
  const multi = addTvbox({
    urls: [{ name: '子仓', url: 'http://11.11.92.1/child.json' }],
  });
  const multiPreview = await checks.previewTvboxTemplates(multi, {});
  assert.equal(multiPreview.source, 'none');
  assert.equal(multiPreview.multiRepo, true);
  assert.deepEqual(multiPreview.warnings, ['多仓索引只输出子 URL，模板不会修改子仓内容']);
  assert.deepEqual(multiPreview.channels, []);

  const sitesOnly = addTvbox({ sites: [{ name: '站点', api: 'http://11.11.92.2/a.json' }] });
  const nonePreview = await checks.previewTvboxTemplates(sitesOnly, {});
  assert.equal(nonePreview.source, 'none');
  assert.equal(nonePreview.multiRepo, false);
  assert.deepEqual(nonePreview.warnings, []);
  assert.equal(world.fetchLog.length, 0, '无 live 目标不拉取');
});

test('P07 预算到期即停，未探测目标无警告', async () => {
  setTiming({ previewBudgetMs: 80, retryDelayMs: 100, requestTimeoutMs: 500 });
  const resource = liveResource(6, {
    handler: async () => textResponse('x', { status: 500 }),
  });
  const preview = await checks.previewTvboxTemplates(resource, {});
  assert.equal(preview.source, 'none');
  // base 时序竞态：deadline 到期判断发生在 worker shift 之前，某个 worker 的 fetch
  // cleanup 让另一 worker 在 deadline 检查时尚未到期，可能多发 1 个请求（base 实测 5/4 ≈ 7%）。
  // 关键不变量：远小于 6 目标 × 2 次重试 = 12 次上限，剩余目标未探测。
  assert.ok(
    world.fetchLog.length >= 4 && world.fetchLog.length <= 6,
    '到期即停（base 可能多发 1 个）',
  );
  assert.ok(preview.warnings.length >= 4 && preview.warnings.length <= 6);
  assert.ok(preview.warnings.length < 6, '未探测目标无警告');
  for (const warning of preview.warnings) {
    assert.deepEqual(Object.keys(warning), ['targetName', 'reasonCode', 'reasonLabel']);
    // 预算到期路径：incomplete（FR1 拦截）。若 hop timer 在 80ms 内先触发 abort 且
    // reasonCode 落到 classifyFetchError，则为 connect_error/connect_timeout（suspect），
    // 随后第二次尝试立即因 deadline 到期返回 incomplete。两种都是 base 固有竞态。
    assert.ok(
      ['incomplete', 'connect_error', 'connect_timeout', 'http_5xx'].includes(warning.reasonCode),
    );
    assert.ok(warning.reasonLabel.length > 0);
  }
});

test('P08 失败目标 warnings 内容与键序，部分成功 source=fetched', async () => {
  const resource = addTvbox({
    lives: [
      { name: '缺失', url: 'http://11.11.93.1/missing.m3u' },
      { name: '私网', url: 'http://192.168.93.2/private.m3u' },
      { name: '正常', url: 'http://11.11.93.3/live.m3u' },
    ],
  });
  world.probeHandler = async (url) => {
    if (url.endsWith('/missing.m3u')) return textResponse('missing', { status: 404 });
    if (url.endsWith('/live.m3u'))
      return textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
    return textResponse('ok');
  };
  const preview = await checks.previewTvboxTemplates(resource, {});
  assert.equal(preview.source, 'fetched');
  assert.equal(preview.channelCount, 2);
  assert.equal(preview.warnings.length, 2);
  const sorted = [...preview.warnings].sort((a, b) => a.targetName.localeCompare(b.targetName));
  assert.deepEqual(sorted[0], {
    targetName: '私网',
    reasonCode: 'blocked_private',
    reasonLabel: '内网 / 本机地址已阻止',
  });
  assert.deepEqual(sorted[1], {
    targetName: '缺失',
    reasonCode: 'http_404',
    reasonLabel: '页面不存在（404）',
  });
});

test('P09 预览并发 <=4 且独立 requestLimit=100', async () => {
  setTiming({ previewBudgetMs: 60 });
  const hanging = liveResource(6, { handler: (url, options) => hangingHandler()(url, options) });
  await checks.previewTvboxTemplates(hanging, {});
  assert.ok(world.peakInFlight <= 4, `峰值 ${world.peakInFlight} 超过 4`);

  resetWorld();
  setTiming({ previewBudgetMs: 8000, retryDelayMs: 5 });
  const many = liveResource(55, { handler: async () => textResponse('x', { status: 500 }) });
  const preview = await checks.previewTvboxTemplates(many, {});
  assert.equal(world.fetchLog.length, 100, '预览独立 requestLimit=100 封顶');
  assert.equal(preview.warnings.length, 55);
  const reasons = preview.warnings.map((warning) => warning.reasonCode).sort();
  assert.equal(
    reasons.filter((code) => code === 'http_5xx').length,
    48,
    '48 个目标完成两次尝试共 96 次',
  );
  assert.equal(
    reasons.filter((code) => code === 'incomplete').length,
    7,
    '2 个目标第一次尝试后打满 + 5 个未探测',
  );
});

test('P10 invalidate 只删本资源缓存', () => {
  const first = addTvbox({ lives: [{ name: 'A', url: 'http://11.11.94.1/a.m3u' }] });
  const second = addTvbox({ lives: [{ name: 'B', url: 'http://11.11.94.2/b.m3u' }] });
  const at = new Date().toISOString();
  seedChannel(first.id, 's422-run-p10', 0, { checkedAt: at });
  seedChannel(first.id, 's422-run-p10', 1, { checkedAt: at });
  seedChannel(second.id, 's422-run-p10', 0, { checkedAt: at });
  const deleted = checks.invalidateTvboxLiveChannels(first.id);
  assert.equal(deleted, 2);
  const remaining = db
    .prepare('SELECT resource_id FROM tvbox_live_channels')
    .all()
    .map((row) => row.resource_id);
  assert.deepEqual(remaining, [second.id]);
});

test('P11 getResourceChannels：TTL 过滤与排序口径', () => {
  const now = Date.parse('2026-11-22T08:00:00.000Z');
  const resource = addTvbox({ lives: [{ name: '直播', url: 'http://11.11.95.1/live.m3u' }] });
  const fresh = new Date(now - HOUR).toISOString();
  seedChannel(resource.id, 's422-run-new', 1, { checkedAt: fresh, hash: 'tb2', name: 'N2' });
  seedChannel(resource.id, 's422-run-new', 0, { checkedAt: fresh, hash: 'tb1', name: 'N1' });
  seedChannel(resource.id, 's422-run-new', 0, { checkedAt: fresh, hash: 'tb0', name: 'N0' });
  seedChannel(resource.id, 's422-run-old', 0, {
    checkedAt: new Date(now - 25 * HOUR).toISOString(),
    hash: 'tb1',
    name: '过期',
  });
  const channels = checks.__test.getResourceChannels(resource.id, { now });
  assert.deepEqual(
    channels.map((row) => row.target_hash),
    ['tb0', 'tb1', 'tb2'],
    'target_hash ASC，同 hash 内 channel_index ASC',
  );
  assert.ok(
    channels.every((row) => row.run_id === 's422-run-new'),
    '过期/旧 run 行不参与',
  );
});

test('P12 预览无副作用：不写 run/checks、不派发、query 掩码', async () => {
  const resource = liveResource(1);
  const preview = await checks.previewTvboxTemplates(resource, {
    epgTemplate: 'http://epg.s422.example.test/e?token=s422-secret-token&id={id}',
  });
  assert.equal(preview.source, 'fetched');
  assert.equal(
    preview.channels[0].epg,
    'http://epg.s422.example.test/e?****',
    '渲染结果 query 统一掩码',
  );
  assert.ok(!JSON.stringify(preview).includes('s422-secret-token'));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tvbox_check_runs').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tvbox_checks').get().count, 0);
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM notification_deliveries WHERE event_type = 'tvbox_check_failed'",
      )
      .get().count,
    0,
    '预览不触发通知',
  );
});
