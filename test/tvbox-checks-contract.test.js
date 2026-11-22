/* S4-22 C1（AC-01）：公共导出面、__test、标签与关键返回键序冻结。 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  addTvbox,
  checks,
  jsonResponse,
  resetWorld,
  restoreWorld,
  target,
  textResponse,
  waitRun,
  world,
} from './helpers/s422-tvbox-world.js';

const require = createRequire(import.meta.url);
const fixture = require('./fixtures/s422-tvbox-contract.json');

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="c1" group-title="央视",CCTV1',
  'http://11.11.12.90/1.m3u8',
  '#EXTINF:-1 tvg-id="c2" group-title="央视",CCTV2',
  'http://11.11.12.90/2.m3u8',
  'oops-not-a-url',
].join('\n');

test.after(restoreWorld);
test.beforeEach(resetWorld);

test('AC01 公共导出顺序、36 项 typeof/arity/常量值不可漂移', () => {
  assert.deepEqual(Object.keys(checks), fixture.exportOrder);
  assert.equal(Object.keys(checks).length, fixture.exportOrder.length);
  const signatures = Object.fromEntries(
    Object.entries(checks).map(([name, value]) => [
      name,
      {
        typeof: typeof value,
        ...(typeof value === 'function' ? { length: value.length } : {}),
        ...(typeof value !== 'function' && typeof value !== 'object' ? { value } : {}),
        ...(name === 'TVBOX_CHECK_STATUSES' ? { value } : {}),
      },
    ]),
  );
  assert.deepEqual(signatures, fixture.signatures);
});

test('AC01 __test 10 键序与 typeof/arity 不可漂移', () => {
  assert.deepEqual(Object.keys(checks.__test), fixture.testKeys);
  const signatures = Object.fromEntries(
    Object.entries(checks.__test).map(([name, value]) => [
      name,
      { typeof: typeof value, length: value.length },
    ]),
  );
  assert.deepEqual(signatures, fixture.testSignatures);
});

test('AC01 TVBOX_REASON_META 24 键内容与键序、limits 默认值冻结', () => {
  assert.deepEqual(Object.keys(checks.TVBOX_REASON_META), fixture.reasonMetaKeys);
  assert.deepEqual(checks.TVBOX_REASON_META, fixture.reasonMeta);
  const summary = checks.getTvboxCheckSummary();
  assert.deepEqual(Object.keys(summary), fixture.keys.summary);
  assert.deepEqual(summary.limits, fixture.limits);
  assert.deepEqual(Object.keys(summary.limits), Object.keys(fixture.limits));
});

test('AC01 标签函数与地址分析、解析、提取键序冻结', () => {
  assert.equal(checks.tvboxStatusLabel('s422-weird'), fixture.labels.statusUnknown);
  assert.equal(checks.tvboxStatusLabel('pass'), fixture.labels.statusPass);
  assert.equal(checks.tvboxTargetTypeLabel('site'), fixture.labels.targetTypeSite);
  assert.equal(checks.tvboxTargetTypeLabel('live'), fixture.labels.targetTypeLive);
  assert.equal(checks.tvboxTargetTypeLabel('multirepo'), fixture.labels.targetTypeMultirepo);
  assert.equal(checks.tvboxTargetTypeLabel('s422-weird-type'), fixture.labels.targetTypeFallback);
  assert.equal(checks.tvboxReasonLabel('s422-unknown-code'), fixture.labels.reasonUnknown);
  assert.equal(checks.tvboxReasonLabel('http_404'), fixture.labels.reasonHttp404);

  const ok = checks.analyzeTvboxTargetUrl('HTTP://Pub.S422.Example.Test/a.json');
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok), fixture.keys.analyzeOk);
  const reject = checks.analyzeTvboxTargetUrl('');
  assert.deepEqual(Object.keys(reject), fixture.keys.analyzeReject);
  assert.deepEqual(reject, { ok: false, reasonCode: 'invalid_url', url: '', host: '' });

  const extracted = checks.extractTvboxTargets({
    name: 'S422 合成',
    content: JSON.stringify({ sites: [{ name: '站点 A', api: 'http://11.11.12.11/a.json' }] }),
    sourceUrl: '',
  });
  assert.deepEqual(Object.keys(extracted), fixture.keys.extract);
  assert.equal(extracted.parseError, '');
  assert.equal(extracted.targets.length, 1);
  assert.deepEqual(Object.keys(extracted.targets[0]), fixture.keys.extractTarget);

  const parsed = checks.parseTvboxLiveList(M3U);
  assert.deepEqual(Object.keys(parsed), fixture.keys.parseM3u);
  assert.deepEqual(Object.keys(parsed.channels[0]), fixture.keys.channel);
});

test('AC01 probe 失败/成功/live 展开键序冻结', async () => {
  const failure = await checks.probeTvboxTarget(target('http://127.0.0.1/s422'));
  assert.equal(failure.status, 'unknown');
  assert.equal(failure.reasonCode, 'blocked_private');
  assert.deepEqual(Object.keys(failure), fixture.keys.probeFailure);

  world.probeHandler = async (url) => {
    if (url.endsWith('/site.json')) return jsonResponse({ sites: [{ key: 'a' }] });
    if (url.endsWith('/live.m3u'))
      return textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
    return textResponse('ok');
  };
  const pass = await checks.probeTvboxTarget(target('http://11.11.12.11/site.json'));
  assert.equal(pass.status, 'pass');
  assert.deepEqual(Object.keys(pass), fixture.keys.probePass);
  const live = await checks.probeTvboxTarget(target('http://11.11.12.13/live.m3u', 'live'));
  assert.equal(live.status, 'pass');
  assert.deepEqual(Object.keys(live), fixture.keys.probeLive);
});

test('AC01 start/publicRun/detail/check/频道行键序与通知、取消、清理键序冻结', async () => {
  addTvbox({
    sites: [{ name: '站点 A', api: 'http://11.11.12.11/site.json' }],
    lives: [{ name: '直播 M3U', url: 'http://11.11.12.13/live.m3u' }],
  });
  world.probeHandler = async (url) => {
    if (url.endsWith('/site.json')) return jsonResponse({ sites: [{ key: 'a' }] });
    if (url.endsWith('/live.m3u'))
      return textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
    return textResponse('ok');
  };
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  assert.deepEqual(Object.keys(started), fixture.keys.start);
  const run = await waitRun(started.runId);
  assert.deepEqual(Object.keys(run), fixture.keys.publicRun);
  assert.equal(run.total, 2);
  assert.equal(run.checked, 2);

  const detail = checks.getTvboxCheckDetail(started.runId);
  assert.deepEqual(Object.keys(detail), fixture.keys.detail);
  assert.deepEqual(Object.keys(detail.checks[0]), fixture.keys.check);
  assert.equal(detail.liveLists.length, 1);
  assert.deepEqual(Object.keys(detail.liveLists[0].channels[0]), fixture.keys.checkChannel);

  addTvbox('{ not valid json', { name: 'S422 坏 JSON' });
  const universe = checks.buildTvboxUniverse({ scope: {} });
  assert.deepEqual(Object.keys(universe), fixture.keys.universe);
  assert.deepEqual(Object.keys(universe.scope), fixture.keys.scope);
  assert.equal(universe.parseErrors.length, 1);
  assert.deepEqual(Object.keys(universe.parseErrors[0]), fixture.keys.parseError);
  assert.deepEqual(universe.parseErrors[0], {
    id: universe.parseErrors[0].id,
    name: 'S422 坏 JSON',
    reason: 'resource_parse_error',
  });

  assert.deepEqual(
    Object.keys(
      checks.buildTvboxNotification({
        checked: 9,
        passed: 6,
        suspect: 3,
        resourceNames: ['资源 A'],
      }),
    ),
    fixture.keys.notification,
  );
  assert.deepEqual(Object.keys(checks.purgeTvboxCheckData()), fixture.keys.purge);
});

test('AC01 预览返回 / 频道行 / 警告键序冻结', async () => {
  const resource = addTvbox({ lives: [{ name: '直播 M3U', url: 'http://11.11.12.13/live.m3u' }] });
  const broken = addTvbox({
    lives: [{ name: '直播缺失', url: 'http://11.11.12.14/missing.m3u' }],
    sites: [{ name: '站点 B', api: 'http://11.11.12.12/site.json' }],
  });
  world.probeHandler = async (url) => {
    if (url.endsWith('/live.m3u'))
      return textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
    return textResponse('missing', { status: 404 });
  };
  const preview = await checks.previewTvboxTemplates(resource, {
    epgTemplate: 'http://epg.s422.example.test/{id}.xml',
  });
  assert.deepEqual(Object.keys(preview), fixture.keys.preview);
  assert.equal(preview.source, 'fetched');
  assert.equal(preview.channelCount, 2);
  assert.deepEqual(Object.keys(preview.channels[0]), fixture.keys.previewChannelRow);
  const failed = await checks.previewTvboxTemplates(broken, {});
  assert.deepEqual(Object.keys(failed), fixture.keys.preview);
  assert.equal(failed.source, 'none');
  assert.equal(failed.warnings.length, 1);
  assert.deepEqual(Object.keys(failed.warnings[0]), fixture.keys.previewWarning);
});
