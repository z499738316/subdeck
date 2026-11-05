import assert from 'node:assert/strict';
import test from 'node:test';

const { runStatusPillHtml } = await import('../public/js/health.js');

test('全部体检轮询的六种状态 pill 都保留图标和文字', () => {
  const cases = [
    ['pending', 'status-pill pending', '排队中', false],
    ['running', 'status-pill pending', '体检中', true],
    ['ok', 'status-pill on', '正常', false],
    ['failed', 'status-pill bad', '失败', false],
    ['incomplete', 'status-pill pending', '未完成', false],
    ['skipped', 'status-pill', '已跳过', false],
  ];
  for (const [status, cls, text, spin] of cases) {
    const html = runStatusPillHtml(status);
    assert.ok(html.includes(`<span class="${cls}">`), `${status} 的 pill class 不正确：${html}`);
    assert.match(html, /<svg class="icon /, `${status} 缺少 SVG 图标`);
    assert.ok(html.includes(text), `${status} 缺少文字「${text}」`);
    assert.equal(
      html.includes('sub-spin'),
      spin,
      `${status} 的旋转图标标记不正确：${html}`
    );
  }
});

test('未知运行状态退化为带图标的「未知」，不拼接外部输入', () => {
  const html = runStatusPillHtml('<img src=x onerror=alert(1)>');
  assert.ok(html.includes('<span class="status-pill">'));
  assert.match(html, /<svg class="icon /);
  assert.ok(html.includes('未知'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('onerror'));
});
