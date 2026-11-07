import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const {
  errorBannerHtml,
  errorMessageFor,
  filenameFromDisposition,
} = await import('../public/js/error-state.js');

const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
const statsJs = fs.readFileSync(new URL('../public/js/stats.js', import.meta.url), 'utf8');
const apiJs = fs.readFileSync(new URL('../public/js/api.js', import.meta.url), 'utf8');

test('错误文案只映射状态/异常类别，不拼接服务端原文或敏感内容', () => {
  assert.equal(errorMessageFor({ status: 401 }), '登录已失效');
  assert.equal(errorMessageFor({ status: 429 }), '请求过于频繁（429）');
  assert.equal(errorMessageFor({ status: 0 }), '加载失败，请稍后重试');
  assert.equal(errorMessageFor({ name: 'AbortError', status: 0 }), '请求超时');
  assert.equal(errorMessageFor(new TypeError('fetch failed')), '网络连接失败，请检查网络');
  const leaked = errorMessageFor({
    status: 502,
    message: 'https://user:pass@example.com/hook?token=secret',
  });
  assert.equal(leaked.includes('secret'), false);
  assert.equal(leaked.includes('http'), false);
});

test('错误条 HTML 转义、带测试 id 与局部重试标记', () => {
  const html = errorBannerHtml({
    part: 'resources',
    title: '<img src=x onerror=alert(1)>',
    message: '加载失败\n"quoted"',
    detail: '<script>secret</script>',
    testId: 'list-error-resources',
  });
  assert.match(html, /class="grid-note error list-error"/);
  assert.match(html, /role="alert"/);
  assert.match(html, /data-testid="list-error-resources"/);
  assert.match(html, /data-retry-part="resources"/);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;img'), true);
  assert.equal(html.includes('&lt;script&gt;secret&lt;/script&gt;'), true);
});

test('下载文件名支持 RFC 5987 且去掉路径穿越与控制字符', () => {
  assert.equal(
    filenameFromDisposition("attachment; filename*=UTF-8''%E4%B9%A6%E6%BA%90.csv"),
    '书源.csv'
  );
  assert.equal(
    filenameFromDisposition('attachment; filename="book-source-checks-run-1.csv"'),
    'book-source-checks-run-1.csv'
  );
  const unsafe = filenameFromDisposition('attachment; filename="../../etc/passwd"');
  assert.equal(unsafe.includes('/'), false);
  assert.equal(unsafe.includes('\\'), false);
  assert.equal(filenameFromDisposition('', 'fallback.csv'), 'fallback.csv');
});

test('L1：资源/设置/聚合独立加载，错误条可局部重试且不清空已加载数据', () => {
  assert.match(appJs, /async function loadGlobalPart\(part\)/);
  assert.match(appJs, /state\.loadErrors/);
  assert.match(appJs, /state\.loaded/);
  assert.match(appJs, /list-error-stack/);
  assert.match(appJs, /data-retry-part/);
  assert.match(appJs, /testId: `list-error-\$\{part\}`/);
  for (const part of ['resources', 'settings', 'aggregates']) {
    assert.ok(appJs.includes(`${part}:`), `缺少分区 ${part} 的错误标题/加载逻辑`);
  }
  assert.match(appJs, /settings-load-error/);
  assert.match(appJs, /aggregates-load-error/);
  assert.match(appJs, /当前显示上次成功加载的数据/);
  // 401 必须交给统一登录失效处理，不能当成普通加载失败。
  assert.match(appJs, /err\.status === 401[\s\S]{0,80}handleSessionExpired/);
  assert.match(css, /\.list-error-stack/);
  assert.match(css, /\.list-error-stack:empty/);
});

test('H/L1/L2 前端入口保留：年份表、远程状态、统计行与 901–1100 覆盖', () => {
  for (const id of [
    'holiday-remote-status',
    'holiday-last-refresh',
    'holiday-next-refresh',
    'holiday-remote-years',
    'holiday-remote-enabled',
    'holiday-refresh-hours',
    'holiday-refresh',
    'holiday-clear-cache',
    'holiday-year-body',
  ]) {
    assert.ok(appJs.includes(id), `缺少节假日管理端节点 ${id}`);
  }
  assert.match(appJs, /runHolidayRefresh/);
  assert.match(appJs, /saveHolidaySource/);
  assert.match(appJs, /refreshAiHolidays/);
  assert.match(apiJs, /refreshAiHolidays/);
  assert.match(apiJs, /saveAiHolidaySource/);
  assert.match(apiJs, /clearAiHolidayCache/);
  assert.match(statsJs, /stats-holiday-data/);
  assert.match(css, /@media \(min-width: 901px\) and \(max-width: 1100px\)/);
});
