/*
 * S4-19 C1 family 归一化矩阵（AC-02）：normalizeFamilyServiceInput 纯函数直调，
 * 锁名称/分组/URL/间隔的校验文案、errorDetails、返回键序与继承语义。
 * 只经 base 公共入口 src/family.js；临时 DATA_DIR、合成数据，无 IO、无外呼。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fam, teardownWorld } from './helpers/s419-family-auth-resource.js';

test.after(() => {
  teardownWorld();
});

function normalize(input, existing = null) {
  return fam.normalizeFamilyServiceInput(input, existing);
}

test('FAM-NORM-01 合法输入：默认值、host 计算与返回键序', () => {
  const result = normalize({
    name: 'S419 名称',
    group: 'S419 分组',
    url: 'https://s419-norm.example.test:8443/path',
  });
  assert.deepEqual(result.errors, [], 'FAM-NORM-01 无错误');
  assert.deepEqual(result.errorDetails, [], 'FAM-NORM-01 无错误详情');
  assert.deepEqual(Object.keys(result), ['errors', 'errorDetails', 'value']);
  assert.deepEqual(Object.keys(result.value), [
    'name',
    'group',
    'url',
    'intervalSeconds',
    'enabled',
    'allowPrivate',
    'host',
  ]);
  assert.equal(result.value.name, 'S419 名称');
  assert.equal(result.value.group, 'S419 分组');
  assert.equal(result.value.url, 'https://s419-norm.example.test:8443/path');
  assert.equal(result.value.intervalSeconds, 300, 'FAM-NORM-01 缺省间隔 300');
  assert.equal(result.value.enabled, true, 'FAM-NORM-01 新建默认启用');
  assert.equal(result.value.allowPrivate, false, 'FAM-NORM-01 新建默认不允许私网');
  assert.equal(result.value.host, 's419-norm.example.test:8443');
});

test('FAM-NORM-02 名称：空与 60/61 边界', () => {
  assert.deepEqual(normalize({ url: 'https://a.example.test/x' }).errors, ['名称不能为空']);
  assert.deepEqual(normalize({ name: 'a'.repeat(61), url: 'https://a.example.test/x' }).errors, [
    '名称不能超过 60 个字符',
  ]);
  assert.deepEqual(
    normalize({ name: 'a'.repeat(60), url: 'https://a.example.test/x' }).errors,
    [],
    'FAM-NORM-02 恰好 60 字符合法',
  );
});

test('FAM-NORM-03 分组：41 字符报错、40 合法、空分组允许', () => {
  assert.deepEqual(
    normalize({ name: 'n', group: 'g'.repeat(41), url: 'https://a.example.test/x' }).errors,
    ['分组不能超过 40 个字符'],
  );
  assert.deepEqual(
    normalize({ name: 'n', group: 'g'.repeat(40), url: 'https://a.example.test/x' }).errors,
    [],
    'FAM-NORM-03 恰好 40 字符合法',
  );
  assert.deepEqual(
    normalize({ name: 'n', group: '', url: 'https://a.example.test/x' }).errors,
    [],
    'FAM-NORM-03 空分组允许',
  );
});

test('FAM-NORM-04 URL：新建为空、超长、协议、userinfo、元数据、非法', () => {
  assert.deepEqual(normalize({ name: 'n' }).errors, ['服务 URL 不能为空']);
  assert.deepEqual(
    normalize({ name: 'n', url: `https://a.example.test/${'p'.repeat(1000)}` }).errors,
    ['服务 URL 不能超过 1000 个字符'],
  );
  assert.deepEqual(normalize({ name: 'n', url: 'ftp://a.example.test/x' }).errors, [
    '服务 URL 只支持 http/https 地址',
  ]);
  assert.deepEqual(normalize({ name: 'n', url: 'https://user:pass@a.example.test/x' }).errors, [
    '服务 URL 不能包含账号密码',
  ]);
  assert.deepEqual(normalize({ name: 'n', url: 'http://169.254.169.254/latest' }).errors, [
    '云元数据地址不允许探测',
  ]);
  assert.deepEqual(normalize({ name: 'n', url: 'not a url' }).errors, ['服务 URL 不合法']);

  // errorDetails 与 errors 逐条对应，首条 field 用于 handler 400 响应。
  const details = normalize({ name: 'n', url: 'ftp://a.example.test/x' }).errorDetails;
  assert.deepEqual(details, [{ field: 'url', message: '只支持 http/https 地址' }]);
});

test('FAM-NORM-05 更新：url 未提供继承 existing，非字符串归空串', () => {
  const existing = {
    name: '旧名称',
    group: '旧分组',
    url: 'https://old.example.test/x',
    intervalSeconds: 120,
    enabled: false,
    allowPrivate: true,
    host: 'old.example.test',
  };
  const inherit = normalize({ name: '新名称' }, existing);
  assert.deepEqual(inherit.errors, []);
  assert.equal(inherit.value.url, 'https://old.example.test/x', 'FAM-NORM-05 url 继承');
  assert.equal(inherit.value.intervalSeconds, 120, 'FAM-NORM-05 间隔继承');
  assert.equal(inherit.value.enabled, false, 'FAM-NORM-05 enabled 继承');
  assert.equal(inherit.value.allowPrivate, true, 'FAM-NORM-05 allowPrivate 继承');

  const cleared = normalize({ name: '新名称', url: 123 }, existing);
  assert.deepEqual(cleared.errors, [], 'FAM-NORM-05 更新时非字符串 url 归空串不报错');
  assert.equal(cleared.value.url, '');
  assert.equal(cleared.value.host, 'old.example.test', 'FAM-NORM-05 host 回退 existing');
});

test('FAM-NORM-06 间隔：59/60/3600/3601 边界、非整数、字符串数字、非法回退默认', () => {
  const url = 'https://a.example.test/x';
  assert.deepEqual(normalize({ name: 'n', url, intervalSeconds: 59 }).errors, [
    '检查间隔需在 60–3600 秒之间',
  ]);
  assert.deepEqual(normalize({ name: 'n', url, intervalSeconds: 60 }).errors, []);
  assert.deepEqual(normalize({ name: 'n', url, intervalSeconds: 3600 }).errors, []);
  assert.deepEqual(normalize({ name: 'n', url, intervalSeconds: 3601 }).errors, [
    '检查间隔需在 60–3600 秒之间',
  ]);
  assert.deepEqual(normalize({ name: 'n', url, intervalSeconds: 60.5 }).errors, [
    '检查间隔需在 60–3600 秒之间',
  ]);
  const numeric = normalize({ name: 'n', url, intervalSeconds: '120' });
  assert.deepEqual(numeric.errors, [], 'FAM-NORM-06 字符串数字被接受');
  assert.equal(numeric.value.intervalSeconds, 120);
  const invalid = normalize({ name: 'n', url, intervalSeconds: 'abc' });
  assert.equal(
    invalid.value.intervalSeconds,
    300,
    'FAM-NORM-06 非法间隔回退默认 300（与错误一并返回）',
  );
  assert.deepEqual(invalid.errorDetails, [
    { field: 'intervalSeconds', message: '检查间隔需在 60–3600 秒之间' },
  ]);
});

test('FAM-NORM-07 enabled/allowPrivate 显式覆盖与错误累积顺序', () => {
  const result = normalize({
    group: 'g'.repeat(41),
    url: 'ftp://a.example.test/x',
    intervalSeconds: 1,
    enabled: false,
    allowPrivate: true,
  });
  // 错误累积顺序固定：name → group → url → interval。
  assert.deepEqual(result.errors, [
    '名称不能为空',
    '分组不能超过 40 个字符',
    '服务 URL 只支持 http/https 地址',
    '检查间隔需在 60–3600 秒之间',
  ]);
  assert.deepEqual(
    result.errorDetails.map((item) => item.field),
    ['name', 'group', 'url', 'intervalSeconds'],
  );
  assert.equal(result.value.enabled, false, 'FAM-NORM-07 显式 enabled 覆盖默认');
  assert.equal(result.value.allowPrivate, true, 'FAM-NORM-07 显式 allowPrivate 覆盖默认');
});

test('FAM-NORM-08 第二参缺省与显式 null 等价（冻结签名 (input, existing = null)）', () => {
  // 冻结公开签名 normalizeFamilyServiceInput(input, existing = null)：
  // existing 缺省按 null 处理；包装不得改为 rest 参数或追加公开参数。
  const withDefault = fam.normalizeFamilyServiceInput({ name: 'n' });
  const withNull = fam.normalizeFamilyServiceInput({ name: 'n' }, null);
  assert.deepEqual(withDefault.errors, withNull.errors);
  assert.equal(withDefault.value.url, '');
  assert.equal(withDefault.value.intervalSeconds, 300);
});
