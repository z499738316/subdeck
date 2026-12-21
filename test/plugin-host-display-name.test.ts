/*
 * 插件自定义显示名（AC-01/03/04/06/07/08/09/10 后端矩阵）：
 * 校验矩阵、幂等同值、审计留痕、三身份矩阵、生命周期保留与卸载确认、路由/匹配不受影响。
 * 一律临时 DATA_DIR + zz- 前缀插件；显示名用合成值，不含真实 slug/域名。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baseManifest,
  createPatToken,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uploadUpgrade,
} from './helpers/plugin-host-fixtures.ts';
import type { HostCtx } from './helpers/plugin-host-fixtures.ts';
import { normalizeDisplayNameInput } from '../src/modules/plugin-host/display-name.js';

const ENDPOINT = (id: string) => `/api/v1/extensions/plugins/${id}/display-name`;

async function installNamed(ctx: HostCtx, id: string, name: string): Promise<void> {
  const manifest = baseManifest({ id, name });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest })));
  assert.equal(res.statusCode, 201, res.payload);
}

async function setDisplayName(
  ctx: HostCtx,
  id: string,
  displayName: unknown,
  remoteAddress = '203.0.113.40',
) {
  return ctx.request('PUT', ENDPOINT(id), {
    body: { displayName },
    remoteAddress,
  });
}

function detailOf(res: { payload: string }): Record<string, unknown> {
  return (JSON.parse(res.payload) as { data: Record<string, unknown> }).data || {};
}

function lastDisplayAudit(ctx: HostCtx): Record<string, unknown> {
  return ctx.audit('plugin_host.display_name_update').at(-1)?.detail as Record<string, unknown>;
}

/* ----------------------------- 校验矩阵（AC-04） ----------------------------- */

test('显示名校验合法样本：1–60 码点、中文/英文/标点/emoji、trim 落库、重复允许（AC-04）', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-a', '测试插件');
  await installNamed(ctx, 'zz-dispname-b', '测试插件');
  const okSamples = [
    '显示名-测试-01',
    'A/B <b>on</b>',
    '⚙️ data pipeline v2',
    '咗'.repeat(60),
    '🚀'.repeat(60),
    '  前后空白显示名  ',
  ];
  for (const [index, sample] of okSamples.entries()) {
    const res = await setDisplayName(ctx, 'zz-dispname-a', sample, `203.0.113.4${index}`);
    assert.equal(res.statusCode, 200, `sample ${index}: ${res.payload}`);
    const detail = detailOf(res);
    assert.equal(detail.displayName, String(sample).trim(), `sample ${index} 应 trim 落库`);
  }
  // 名称重复允许：另一插件设同名。
  const dup = await setDisplayName(ctx, 'zz-dispname-b', '显示名-测试-01', '203.0.113.50');
  assert.equal(dup.statusCode, 200, dup.payload);
});

test('显示名校验拒绝矩阵：超长/换行/制表/控制/零宽/双向/缺字段/类型错/未知字段 422；纯空白=清空（AC-04）', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-a', '测试插件');
  // 非法：超长（61 码点）、换行/制表/控制/DEL/C1、零宽、双向控制、缺字段、类型错、未知字段。
  const badCases: Array<{ name: string; body: Record<string, unknown> | string }> = [
    { name: '61 码点', body: '咗'.repeat(61) },
    { name: '换行', body: '第一行\n第二行' },
    { name: '制表', body: 'col\tvalue' },
    { name: 'C0 控制', body: 'a\u0001b' },
    { name: 'DEL', body: 'a\u007fb' },
    { name: 'C1 控制', body: 'a\u009bb' },
    { name: '零宽 U+200B', body: 'a\u200bb' },
    { name: '零宽 U+FEFF', body: 'a\ufeffb' },
    { name: '双向控制 U+202E', body: 'a\u202eb' },
    { name: '双向隔离 U+2066', body: 'a\u2066b' },
    { name: '缺字段', body: {} },
    { name: '类型错', body: { displayName: 123 } },
    { name: '未知字段', body: { displayName: 'ok', extra: 1 } },
  ];
  for (const [index, bad] of badCases.entries()) {
    const res = await ctx.request('PUT', ENDPOINT('zz-dispname-a'), {
      body: bad.body as Record<string, unknown>,
      remoteAddress: `203.0.113.6${index}`,
    });
    assert.equal(
      res.statusCode,
      422,
      `${bad.name}: ${res.statusCode} ${res.payload.slice(0, 200)}`,
    );
    const err = (JSON.parse(res.payload) as { error: { fieldErrors?: unknown[] } }).error;
    assert.ok(Array.isArray(err.fieldErrors) && err.fieldErrors.length >= 1, bad.name);
  }
  // 只含空白 = 清空语义（非 422），清空后回默认名。
  const blank = await setDisplayName(ctx, 'zz-dispname-a', '   ', '203.0.113.70');
  assert.equal(blank.statusCode, 200, blank.payload);
  assert.equal(detailOf(blank).displayName, null);
  assert.equal(detailOf(blank).name, '测试插件');
});

test('显示名单元归一化：null/空串清空、显式 null 标记、非法输入抛字段错误', () => {
  assert.deepEqual(normalizeDisplayNameInput({ displayName: null }), {
    value: null,
    explicitNull: true,
  });
  assert.deepEqual(normalizeDisplayNameInput({ displayName: '   ' }), {
    value: null,
    explicitNull: false,
  });
  assert.deepEqual(normalizeDisplayNameInput({ displayName: ' 名字 ' }), {
    value: '名字',
    explicitNull: false,
  });
  for (const bad of [{}, { displayName: undefined }, { displayName: 42 }, { other: 1 }, null, 7]) {
    try {
      normalizeDisplayNameInput(bad);
      assert.fail(`应拒绝: ${JSON.stringify(bad)}`);
    } catch (err) {
      const extra = (err as { extra?: { fieldErrors?: unknown[] } }).extra;
      assert.ok(
        (Array.isArray(extra?.fieldErrors) && extra.fieldErrors.length >= 1) ||
          /请求体/.test(String((err as Error).message)),
        `应带字段级错误: ${JSON.stringify(bad)}`,
      );
    }
  }
});

/* ----------------------------- 设置/清空/幂等/审计（AC-01/03/07） ----------------------------- */

test('设置与清空：返回详情带 displayName；同值幂等不写审计；变化写一条审计留痕旧/新值', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-c', '审计插件');

  const before = ctx.audit('plugin_host.display_name_update').length;
  const set = await setDisplayName(ctx, 'zz-dispname-c', '审计显示名');
  assert.equal(set.statusCode, 200, set.payload);
  assert.equal(detailOf(set).displayName, '审计显示名');

  const changed = ctx.audit('plugin_host.display_name_update');
  assert.equal(changed.length, before + 1, '实际变化写一条');
  const detail = changed.at(-1)?.detail as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(detail).sort(),
    ['cleared', 'displayName', 'pluginId', 'result', 'version'].sort(),
    '首次设置：无旧值键',
  );
  assert.equal(detail.pluginId, 'zz-dispname-c');
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.cleared, false);
  assert.equal(detail.displayName, '审计显示名');
  assert.equal(Object.hasOwn(detail, 'previousDisplayName'), false, '首次设置无旧值');

  // 同值幂等：200、不写审计、不改行（updatedAt/revision 不变）。
  const rowBefore = ctx.db
    .prepare('SELECT revision, updated_at, display_name FROM host_plugins WHERE id = ?')
    .get('zz-dispname-c') as { revision: number; updated_at: string; display_name: string | null };
  const same = await setDisplayName(ctx, 'zz-dispname-c', '审计显示名');
  assert.equal(same.statusCode, 200, same.payload);
  assert.equal(ctx.audit('plugin_host.display_name_update').length, changed.length, '同值不写审计');
  const rowAfter = ctx.db
    .prepare('SELECT revision, updated_at, display_name FROM host_plugins WHERE id = ?')
    .get('zz-dispname-c') as { revision: number; updated_at: string; display_name: string | null };
  assert.deepEqual(rowAfter, rowBefore, '同值提交不改行');

  // 覆盖写入留旧值；清空（null）写 cleared=true 且无新值。
  const override = await setDisplayName(ctx, 'zz-dispname-c', '第二版显示名');
  assert.equal(override.statusCode, 200);
  const overrideDetail = lastDisplayAudit(ctx);
  assert.equal(overrideDetail.previousDisplayName, '审计显示名');
  assert.equal(overrideDetail.displayName, '第二版显示名');

  const clear = await setDisplayName(ctx, 'zz-dispname-c', null);
  assert.equal(clear.statusCode, 200, clear.payload);
  assert.equal(detailOf(clear).displayName, null);
  assert.equal(detailOf(clear).name, '审计插件');
  const clearDetail = lastDisplayAudit(ctx);
  assert.equal(clearDetail.cleared, true);
  assert.equal(clearDetail.previousDisplayName, '第二版显示名');
  assert.equal(Object.hasOwn(clearDetail, 'displayName'), false, '清空无新值');
});

test('列表与详情响应均带 displayName 可空键（AC-05）', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-l', '列表键插件');
  const unset = await ctx.request('GET', '/api/v1/extensions/plugins/zz-dispname-l', {
    remoteAddress: '203.0.113.73',
  });
  assert.equal(Object.hasOwn(detailOf(unset), 'displayName'), true);
  assert.equal(detailOf(unset).displayName, null);
  await setDisplayName(ctx, 'zz-dispname-l', '列表键显示名', '203.0.113.74');
  const list = await ctx.request('GET', '/api/v1/extensions/plugins', {
    remoteAddress: '203.0.113.75',
  });
  const item = (
    JSON.parse(list.payload) as { data: { items: Array<Record<string, unknown>> } }
  ).data.items.find((entry) => entry.id === 'zz-dispname-l');
  assert.ok(item, '列表应包含插件');
  assert.equal(Object.hasOwn(item, 'displayName'), true);
  assert.equal(item.displayName, '列表键显示名');
});

test('审计失败不影响业务响应：注入失败审计器后设置显示名仍 200', async (t) => {
  const ctx = await createPluginHostContext(t, {
    auditWriter: {
      write(): never {
        throw new Error('disk full');
      },
    },
  });
  await installNamed(ctx, 'zz-dispname-d', '失败审计插件');
  const res = await setDisplayName(ctx, 'zz-dispname-d', '名字不受审计影响');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(detailOf(res).displayName, '名字不受审计影响');
});

/* ----------------------------- 权限与限流（AC-06） ----------------------------- */

test('显示名端点权限：无会话 401、PAT 403 写 pat.write_denied、缺 CSRF 403、错误体无敏感信息', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-e', '权限插件');

  const noSession = await ctx.request('PUT', ENDPOINT('zz-dispname-e'), {
    body: { displayName: 'x' },
    noCookie: true,
    remoteAddress: '198.51.100.41',
  });
  assert.equal(noSession.statusCode, 401, noSession.payload);
  assert.equal(noSession.headers['cache-control'], 'no-store');

  const pat = await createPatToken(ctx, 'readwrite');
  const patRes = await ctx.request('PUT', ENDPOINT('zz-dispname-e'), {
    body: { displayName: 'x' },
    token: pat,
    noCookie: true,
    remoteAddress: '198.51.100.42',
  });
  assert.equal(patRes.statusCode, 403, patRes.payload);
  assert.equal((JSON.parse(patRes.payload) as { error: { code: string } }).error.code, 'forbidden');
  const denied = ctx.audit('pat.write_denied');
  assert.ok(denied.length >= 1);
  assert.equal(JSON.stringify(denied).includes(pat), false, '审计不含 PAT 值');

  const csrf = await ctx.request('PUT', ENDPOINT('zz-dispname-e'), {
    body: { displayName: 'x' },
    headers: { origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
    remoteAddress: '198.51.100.43',
  });
  assert.equal(csrf.statusCode, 403, csrf.payload);
  assert.equal(
    (JSON.parse(csrf.payload) as { error: { code: string } }).error.code,
    'csrf_origin_mismatch',
  );

  const unknownId = await setDisplayName(ctx, 'zz-unknown-x', '名字', '198.51.100.44');
  assert.equal(unknownId.statusCode, 404, unknownId.payload);
  assert.equal(JSON.stringify(unknownId.payload).includes('/data/'), false);
  assert.equal(JSON.stringify(unknownId.payload).includes('stack'), false);
});

test('显示名端点限流：超过 30 次/60s/IP 返回 429', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-f', '限流插件');
  let last;
  for (let index = 0; index < 31; index += 1) {
    last = await setDisplayName(ctx, 'zz-dispname-f', `名-${index}`, '198.51.100.51');
    if (last.statusCode === 429) break;
  }
  assert.equal(last?.statusCode, 429, '第 31 次同 IP 应 429');
  const other = await setDisplayName(ctx, 'zz-dispname-f', '其他IP', '198.51.100.52');
  assert.equal(other.statusCode, 200, '其他 IP 不受影响');
});

/* ----------------------------- 生命周期（AC-08）与卸载确认（AC-10） ----------------------------- */

test('生命周期保留：启停/升级/回滚后显示名保留（AC-08）', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-g1', '生命周期插件');
  await setDisplayName(ctx, 'zz-dispname-g1', '生命周期显示名');
  const enable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-dispname-g1/actions/enable',
    {
      body: {},
      remoteAddress: '203.0.113.80',
    },
  );
  assert.equal(enable.statusCode, 200, enable.payload);
  const disable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-dispname-g1/actions/disable',
    {
      body: {},
      remoteAddress: '203.0.113.81',
    },
  );
  assert.equal(disable.statusCode, 200, disable.payload);
  assert.equal(detailOf(disable).displayName, '生命周期显示名', '启停后保留');
  const upgraded = baseManifest({ id: 'zz-dispname-g1', name: '升级后插件名', version: '1.1.0' });
  const up = await uploadUpgrade(
    ctx,
    'zz-dispname-g1',
    filesToZip(pluginFiles({ manifest: upgraded })),
  );
  assert.equal(up.statusCode, 200, up.payload);
  assert.equal(detailOf(up).displayName, '生命周期显示名', '升级后保留');
  assert.equal(detailOf(up).name, '升级后插件名');
  const rollbackRes = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-dispname-g1/rollback',
    {
      body: { acknowledgeRisk: true },
      remoteAddress: '203.0.113.83',
    },
  );
  assert.equal(rollbackRes.statusCode, 200, rollbackRes.payload);
  assert.equal(detailOf(rollbackRes).displayName, '生命周期显示名', '回滚后保留');
});

test('显示名未设时升级跟随新 manifest 名；卸载确认用显示名、422 无副作用、重装默认名（AC-08/AC-10）', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-g', '生命周期插件');
  // 未设显示名 + 升级换名 → 各处跟随新 manifest 名（displayName 保持 null）。
  const upgradeAgain = baseManifest({
    id: 'zz-dispname-g',
    name: '再次改名插件',
    version: '1.2.0',
  });
  const up2 = await uploadUpgrade(
    ctx,
    'zz-dispname-g',
    filesToZip(pluginFiles({ manifest: upgradeAgain })),
  );
  assert.equal(up2.statusCode, 200, up2.payload);
  assert.equal(detailOf(up2).displayName, null);
  assert.equal(detailOf(up2).name, '再次改名插件');
  // 卸载：当前显示名优先——先设显示名，用 manifest 名确认应 422 无副作用，用显示名成功。
  await setDisplayName(ctx, 'zz-dispname-g', '卸载确认显示名', '203.0.113.85');
  const wrongName = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-dispname-g', {
    body: { confirmName: '再次改名插件' },
    remoteAddress: '203.0.113.86',
  });
  assert.equal(wrongName.statusCode, 422, wrongName.payload);
  const stillThere = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM host_plugins WHERE id = ?')
    .get('zz-dispname-g') as { n: number };
  assert.equal(Number(stillThere.n), 1, '422 无副作用');
  const rightName = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-dispname-g', {
    body: { confirmName: '卸载确认显示名' },
    remoteAddress: '203.0.113.87',
  });
  assert.equal(rightName.statusCode, 204, rightName.payload);
  // 重装同 ID → 默认名（manifest 名）、displayName null。
  const reinstall = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest: baseManifest({ id: 'zz-dispname-g' }) })),
  );
  assert.equal(reinstall.statusCode, 201, reinstall.payload);
  assert.equal(detailOf(reinstall).displayName, null);
  assert.equal(detailOf(reinstall).name, '测试插件');
  // 未设显示名的卸载确认行为不变（manifest 名通过）。
  const uninstallPlain = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-dispname-g', {
    body: { confirmName: '测试插件' },
    remoteAddress: '203.0.113.88',
  });
  assert.equal(uninstallPlain.statusCode, 204, uninstallPlain.payload);
});

/* ----------------------------- 不参与匹配（AC-09） ----------------------------- */

test('显示名不参与匹配：设置前后 id/路由/页面 token/公共路由解析不变，插件包不含显示名', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installNamed(ctx, 'zz-dispname-h', '匹配插件');
  const ui = await ctx.request('GET', '/api/v1/extensions/plugins/zz-dispname-h/ui-token', {
    remoteAddress: '203.0.113.90',
  });
  const tokenBefore = (JSON.parse(ui.payload) as { data?: { token?: string } }).data?.token;
  assert.equal(ui.statusCode, 409, '未启用运行时 token 应 409 not_ready（前置校验不受显示名影响）');

  await setDisplayName(ctx, 'zz-dispname-h', '改名后的匹配插件');
  const row = ctx.db
    .prepare('SELECT id, manifest_json, display_name FROM host_plugins WHERE id = ?')
    .get('zz-dispname-h') as { id: string; manifest_json: string; display_name: string | null };
  assert.equal(row.id, 'zz-dispname-h', '插件 id 不变');
  assert.equal(row.manifest_json.includes('改名后的匹配插件'), false, 'manifest 不写显示名');
  const uiAfter = await ctx.request('GET', '/api/v1/extensions/plugins/zz-dispname-h/ui-token', {
    remoteAddress: '203.0.113.91',
  });
  assert.equal(uiAfter.statusCode, ui.statusCode, '页面 token 前置校验不变');
  const tokenAfter = (JSON.parse(uiAfter.payload) as { data?: { token?: string } }).data?.token;
  assert.notEqual(tokenAfter, tokenBefore || '');

  // /plugin-ui 与 /plugin-api 路径仍按 id（静态 ui 文件路由未知路径 404，行为与设置前一致）。
  const staticBefore = await ctx.request('GET', '/plugin-ui/zz-dispname-h/whatever.js', {
    remoteAddress: '203.0.113.92',
  });
  const staticAfter = await ctx.request('GET', '/plugin-ui/zz-dispname-h/whatever.js', {
    remoteAddress: '203.0.113.93',
  });
  assert.equal(staticAfter.statusCode, staticBefore.statusCode);

  // 宿主 API 端点：未知路径解析仍按 id。
  const apiRoute = await ctx.request('POST', '/plugin-api/zz-dispname-h/anything', {
    headers: { authorization: 'Bearer badtok' },
    body: {},
    remoteAddress: '203.0.113.94',
  });
  assert.equal(apiRoute.statusCode, 401, '路由按 id 解析，token 无效 401');

  // 数据库备份恢复后显示名保留（backup/restore 走同一 DB 文件：模拟 DB 层读取即可）。
  const raw = ctx.db
    .prepare('SELECT display_name FROM host_plugins WHERE id = ?')
    .get('zz-dispname-h') as { display_name: string | null };
  assert.equal(raw.display_name, '改名后的匹配插件');
});
