/*
 * S4-19 C1 family 状态页套件（AC-02）：token 首次/轮换只返回一次、掩码展示、
 * clearFamilyStatusPageToken 原子清除（含损坏密文）、slug+token 校验与公开入口、
 * 渲染 noindex + 零秘密 + 空态 + XSS 转义、familyStatusPageData 键序与 overall 优先级。
 * 只经 base 公共入口 src/family.js；临时 DATA_DIR、合成数据；token 不进断言失败消息。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoSecrets,
  createFamilySvc,
  fam,
  registerSecret,
  resetWorld,
  setSetting,
  teardownWorld,
} from './helpers/s419-family-auth-resource.js';

test.after(() => {
  teardownWorld();
});

test.beforeEach(() => {
  resetWorld();
});

const SLUG = 's419-status';

function enablePage(input = {}) {
  return fam.updateFamilyStatusPage({ enabled: true, slug: SLUG, ...input });
}

test('FAM-TOKEN-01 首次启用生成 token 只返回一次；掩码不含明文', () => {
  const first = enablePage();
  assert.deepEqual(Object.keys(first), ['config', 'token'], 'FAM-TOKEN-01 返回键序');
  assert.equal(typeof first.token, 'string');
  assert.ok(first.token.length >= 24, 'FAM-TOKEN-01 randomToken(24) 非空');
  registerSecret(first.token);

  assert.deepEqual(
    Object.keys(first.config),
    ['enabled', 'slug', 'hasToken', 'maskedToken', 'publicPath'],
    'FAM-TOKEN-01 config 键序',
  );
  assert.equal(first.config.enabled, true);
  assert.equal(first.config.slug, SLUG);
  assert.equal(first.config.hasToken, true);
  assert.ok(first.config.maskedToken.length > 0, 'FAM-TOKEN-01 掩码非空');
  assert.equal(first.config.maskedToken.includes(first.token), false, 'FAM-TOKEN-01 掩码不含明文');
  assert.equal(first.config.publicPath, `/status/${SLUG}`);

  // 再更新（不轮换）：不再返回 token，掩码仍在。
  const again = fam.updateFamilyStatusPage({ enabled: true });
  assert.equal(again.token, '', 'FAM-TOKEN-01 token 只返回一次');
  assert.equal(again.config.hasToken, true);
  assert.ok(again.config.maskedToken.length > 0);
  assertNoSecrets(JSON.stringify(again), 'FAM-TOKEN-01');
});

test('FAM-TOKEN-02 validate：正确通过、slug/token 错误与空值一律 false', () => {
  const { token } = enablePage();
  registerSecret(token);
  assert.equal(fam.validateFamilyStatusPageToken(SLUG, token), true, 'FAM-TOKEN-02 正确');
  assert.equal(fam.validateFamilyStatusPageToken(SLUG, 's419-wrong-token'), false);
  assert.equal(fam.validateFamilyStatusPageToken('s419-other', token), false);
  assert.equal(fam.validateFamilyStatusPageToken('', token), false);
  assert.equal(fam.validateFamilyStatusPageToken(SLUG, ''), false);
  assert.equal(fam.validateFamilyStatusPageToken(SLUG, null), false);
});

test('FAM-TOKEN-03 轮换：新 token 只返回一次，旧 token 立即失效', () => {
  const first = enablePage();
  registerSecret(first.token);
  const rotated = enablePage({ rotateToken: true });
  assert.ok(rotated.token.length >= 24, 'FAM-TOKEN-03 轮换返回新 token');
  assert.equal(rotated.token === first.token, false, 'FAM-TOKEN-03 新旧 token 不同');
  registerSecret(rotated.token);

  assert.equal(
    fam.validateFamilyStatusPageToken(SLUG, first.token),
    false,
    'FAM-TOKEN-03 旧 token 失效',
  );
  assert.equal(
    fam.validateFamilyStatusPageToken(SLUG, rotated.token),
    true,
    'FAM-TOKEN-03 新 token 有效',
  );
});

test('FAM-TOKEN-04 clear：原子清除、slug 保留、旧 token 失效、幂等', () => {
  const { token } = enablePage();
  registerSecret(token);
  const cleared = fam.clearFamilyStatusPageToken();
  assert.deepEqual(
    Object.keys(cleared),
    ['cleared', 'previousEnabled', 'previousSlug', 'config'],
    'FAM-TOKEN-04 返回键序（不含明文/密文/掩码）',
  );
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.previousEnabled, true);
  assert.equal(cleared.previousSlug, SLUG);
  assert.equal(cleared.config.enabled, false);
  assert.equal(cleared.config.hasToken, false);
  assert.equal(cleared.config.maskedToken, '');
  assert.equal(cleared.config.slug, SLUG, 'FAM-TOKEN-04 slug 保留');
  assert.equal(cleared.config.publicPath, `/status/${SLUG}`);

  assert.equal(
    fam.validateFamilyStatusPageToken(SLUG, token),
    false,
    'FAM-TOKEN-04 旧 token 立即失效',
  );
  assert.equal(fam.getPublicFamilyStatusPage(SLUG, token), null, 'FAM-TOKEN-04 公开入口一律 null');

  const again = fam.clearFamilyStatusPageToken();
  assert.equal(again.cleared, false, 'FAM-TOKEN-04 幂等二次 cleared=false');
  assert.equal(again.config.enabled, false);
  assertNoSecrets(JSON.stringify(again), 'FAM-TOKEN-04');
});

test('FAM-TOKEN-05 损坏密文：validate false、link 400、clear 仍清除设置行', () => {
  const { token } = enablePage();
  registerSecret(token);
  setSetting('family_status_page_token_cipher', 'v1.s419-corrupted-cipher');

  assert.equal(
    fam.validateFamilyStatusPageToken(SLUG, token),
    false,
    'FAM-TOKEN-05 损坏密文校验失败',
  );
  const config = fam.getFamilyStatusPageConfig();
  assert.equal(config.hasToken, true, 'FAM-TOKEN-05 行存在即 hasToken');
  assert.equal(config.maskedToken, '', 'FAM-TOKEN-05 解密失败掩码为空');

  assert.throws(
    () => fam.getFamilyStatusPageLink(),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '公开状态页缺少访问密钥，请先轮换 token');
      return true;
    },
  );

  const cleared = fam.clearFamilyStatusPageToken();
  assert.equal(cleared.cleared, true, 'FAM-TOKEN-05 损坏密文仍按行存在性清除');
  assert.equal(cleared.config.hasToken, false);
  assert.equal(cleared.config.slug, SLUG, 'FAM-TOKEN-05 slug 保留');
});

test('FAM-TOKEN-06 未启用时 link 报错；重新启用会自动生成新 token', () => {
  assert.throws(
    () => fam.getFamilyStatusPageLink(),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '公开状态页未启用');
      return true;
    },
  );
  // 清除后重新启用：enabled && 无密文 → 自动生成新 token，link 可用。
  const { token } = enablePage();
  registerSecret(token);
  fam.clearFamilyStatusPageToken();
  const reEnabled = fam.updateFamilyStatusPage({ enabled: true, slug: SLUG });
  assert.ok(reEnabled.token.length >= 24, 'FAM-TOKEN-06 重新启用生成新 token');
  registerSecret(reEnabled.token);
  const link = fam.getFamilyStatusPageLink();
  assert.equal(link.path, `/status/${SLUG}`, 'FAM-TOKEN-06 新 token 下 link 可用');
});

test('FAM-LINK-01 link 返回 path/queryPath 键序，token 仅出现在 queryPath', () => {
  const { token } = enablePage();
  registerSecret(token);
  const link = fam.getFamilyStatusPageLink();
  assert.deepEqual(Object.keys(link), ['path', 'queryPath'], 'FAM-LINK-01 键序');
  assert.equal(link.path, `/status/${SLUG}`);
  assert.equal(
    link.queryPath.startsWith(`/status/${SLUG}?token=`),
    true,
    'FAM-LINK-01 queryPath 前缀',
  );
  const queryToken = decodeURIComponent(link.queryPath.split('?token=')[1]);
  assert.equal(queryToken === token, true, 'FAM-LINK-01 queryPath 携带当前 token');
});

test('FAM-RENDER-01 渲染：noindex、标题、页脚、XSS 转义、零 URL/密钥', async () => {
  await createFamilySvc({
    name: 'S419 <script>alert(1)</script>',
    group: 's419-alpha',
    url: 'https://render-s419.example.test/x',
  });
  const offline = await createFamilySvc({
    name: 'S419 离线服务',
    group: 's419-beta',
    url: 'https://offline-s419.example.test/y',
  });
  fam.recordFamilyCheck(offline.id, {
    status: 'offline',
    httpStatus: 0,
    elapsedMs: 12,
    errorCode: 'dns',
  });
  const { token } = enablePage();
  registerSecret(token);

  const html = fam.renderFamilyStatusPageHtml();
  assert.ok(
    html.includes('<meta name="robots" content="noindex, nofollow">'),
    'FAM-RENDER-01 noindex',
  );
  assert.ok(html.includes('<title>家庭服务状态</title>'), 'FAM-RENDER-01 标题');
  assert.ok(html.includes('只读状态页 · 不包含服务地址、密钥或错误详情'), 'FAM-RENDER-01 页脚');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'FAM-RENDER-01 名称转义');
  assert.equal(html.includes('<script>alert(1)</script>'), false, 'FAM-RENDER-01 无未转义脚本');
  assert.ok(html.includes('S419 离线服务'), 'FAM-RENDER-01 服务名');
  assert.ok(html.includes('s419-alpha'), 'FAM-RENDER-01 分组名');
  assert.ok(html.includes('整体：离线'), 'FAM-RENDER-01 overall 优先 offline');
  assert.ok(html.includes('离线'), 'FAM-RENDER-01 状态标签');
  assert.equal(html.includes('render-s419.example.test'), false, 'FAM-RENDER-01 不输出服务地址');
  assert.equal(html.includes('offline-s419.example.test'), false);
  assertNoSecrets(html, 'FAM-RENDER-01');

  const page = fam.getPublicFamilyStatusPage(SLUG, token);
  assert.equal(typeof page, 'string', 'FAM-RENDER-01 公开入口返回页面');
  assert.ok(page.includes('noindex, nofollow'));
  assertNoSecrets(page, 'FAM-RENDER-01 公开页');
});

test('FAM-RENDER-02 停用服务不渲染；空态文案', async () => {
  await createFamilySvc({ name: 'S419 停用服务', enabled: false });
  const html = fam.renderFamilyStatusPageHtml();
  assert.equal(html.includes('S419 停用服务'), false, 'FAM-RENDER-02 停用服务不出现');
  assert.ok(html.includes('暂无已启用的家庭服务'), 'FAM-RENDER-02 空态文案');
  assert.ok(html.includes('整体：未检查'), 'FAM-RENDER-02 空态 overall');
});

test('FAM-DATA-01 familyStatusPageData 键序、分组顺序与 updatedAt', async () => {
  const beta = await createFamilySvc({ name: 'S419 B 服务', group: 's419-beta' });
  await createFamilySvc({ name: 'S419 A 服务', group: 's419-alpha' });
  const none = await createFamilySvc({ name: 'S419 无分组服务', group: '' });
  const checkedAt = fam.recordFamilyCheck(beta.id, {
    status: 'online',
    httpStatus: 200,
    elapsedMs: 30,
    errorCode: '',
  });

  const data = fam.familyStatusPageData();
  assert.deepEqual(
    Object.keys(data),
    ['services', 'groups', 'overall', 'updatedAt'],
    'FAM-DATA-01 键序',
  );
  assert.equal(data.services.length, 3);
  assert.deepEqual(
    data.groups.map((group) => group.name),
    ['未分组', 's419-alpha', 's419-beta'],
    'FAM-DATA-01 SQL 按 group_name 排序（空串最前），空分组兜底显示为未分组',
  );
  assert.equal(
    data.overall,
    'unknown',
    'FAM-DATA-01 未检查服务 lastStatus=unknown，unknown 优先级高于 online',
  );
  assert.equal(data.updatedAt, checkedAt, 'FAM-DATA-01 updatedAt 取最新检查时间');
  assert.deepEqual(
    data.services.map((service) => service.name),
    ['S419 无分组服务', 'S419 A 服务', 'S419 B 服务'],
    'FAM-DATA-01 服务顺序同列表（group_name → name → id）',
  );
  assert.equal(none.enabled, true);
});

test('FAM-DATA-02 overall 优先级：offline > error > unknown > auth > online', async () => {
  const first = await createFamilySvc({ name: 'S419 优先级 1', group: 's419-prio' });
  const second = await createFamilySvc({ name: 'S419 优先级 2', group: 's419-prio' });
  const record = (service, status) =>
    fam.recordFamilyCheck(service.id, { status, httpStatus: 200, elapsedMs: 1, errorCode: '' });

  record(first, 'online');
  record(second, 'auth');
  assert.equal(fam.familyStatusPageData().overall, 'auth', 'FAM-DATA-02 auth 高于 online');

  record(second, 'unknown');
  assert.equal(fam.familyStatusPageData().overall, 'unknown', 'FAM-DATA-02 unknown 高于 auth');

  record(first, 'error');
  assert.equal(fam.familyStatusPageData().overall, 'error', 'FAM-DATA-02 error 高于 unknown');

  record(second, 'offline');
  assert.equal(fam.familyStatusPageData().overall, 'offline', 'FAM-DATA-02 offline 最高');
});
