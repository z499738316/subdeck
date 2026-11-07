import assert from 'node:assert/strict';
import test from 'node:test';

const { aiPanel, tokenChartHtml, aiTokenHelpHtml } = await import('../public/js/stats.js');

function channelRow(overrides = {}) {
  return {
    channelKey: 'hist:t16-channel',
    channel: 't16-channel',
    model: 't16-a',
    requests: 1,
    billableRequests: 1,
    inputTokens: 100,
    billableInputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 200,
    cacheWriteTokens: 30,
    errors: 0,
    avgFirstByteMs: 100,
    streamRequests: 0,
    pricingConfigured: false,
    billingConfigured: false,
    billingMode: '',
    estimatedCost: null,
    costMessage: '',
    ...overrides,
  };
}

function aiFixture(overrides = {}) {
  return {
    requests: 3,
    billableRequests: 3,
    countRequests: 0,
    errors: 0,
    tokens: {
      input: 410,
      billableInput: 210,
      output: 95,
      cacheRead: 400,
      cacheWrite: 30,
      total: 735,
    },
    streamRequests: 0,
    streamRatio: 0,
    avgFirstByteMs: 100,
    models: [],
    channels: [
      channelRow(),
      channelRow({
        model: 't16-b',
        inputTokens: 300,
        billableInputTokens: 100,
        outputTokens: 40,
        cacheReadTokens: 200,
        cacheWriteTokens: 0,
      }),
      channelRow({
        model: 't16-c',
        inputTokens: 10,
        billableInputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ],
    accessChannels: [],
    unattributedRequests: 0,
    costStatus: 'unconfigured',
    estimatedCost: null,
    costPartial: false,
    holidayDataMissingYears: [],
    holidayData: [],
    series: [
      {
        bucket: '2026-11-07T11',
        label: '11:00',
        input: 100,
        rawInput: 100,
        output: 50,
        cacheRead: 200,
        cacheWrite: 30,
        total: 380,
      },
      {
        bucket: '2026-11-07T12',
        label: '12:00',
        input: 110,
        rawInput: 310,
        output: 45,
        cacheRead: 200,
        cacheWrite: 0,
        total: 355,
      },
    ],
    ...overrides,
  };
}

function render(overrides = {}) {
  return aiPanel({ range: '7d', ai: aiFixture(overrides) });
}

function cardValue(html, testid) {
  const match = new RegExp(`data-testid="${testid}"[\\s\\S]*?data-value="(\\d+)"`).exec(html);
  assert.ok(match, `缺少卡片 ${testid}`);
  return Number(match[1]);
}

function cardHtml(html, testid, nextTestid) {
  const start = html.indexOf(`data-testid="${testid}"`);
  const end = html.indexOf(`data-testid="${nextTestid}"`, start + 1);
  assert.ok(start >= 0 && end > start, `缺少卡片 ${testid}`);
  return html.slice(start, end);
}

function rowHtml(html, model) {
  const start = html.indexOf(`data-model="${model}"`);
  const end = html.indexOf('<tr ', start + 1);
  assert.ok(start >= 0, `缺少明细行 ${model}`);
  return html.slice(start, end === -1 ? undefined : end);
}

test('五张 token 卡片：testid / data-value / 可见标签 735/210/95/400/30', () => {
  const html = render();
  assert.ok(html.includes('data-testid="ai-token-cards"'));
  for (const testid of [
    'ai-token-total',
    'ai-token-input',
    'ai-token-output',
    'ai-token-cache-read',
    'ai-token-cache-write',
  ]) {
    assert.ok(html.includes(`data-testid="${testid}"`), `缺少 ${testid}`);
  }
  assert.deepEqual(
    [
      cardValue(html, 'ai-token-total'),
      cardValue(html, 'ai-token-input'),
      cardValue(html, 'ai-token-output'),
      cardValue(html, 'ai-token-cache-read'),
      cardValue(html, 'ai-token-cache-write'),
    ],
    [735, 210, 95, 400, 30]
  );
  assert.equal(cardValue(html, 'ai-token-input'), 210, '输入卡必须用 billableInput，不得用原始 input 410');
  for (const label of ['Token 总量', '输入', '输出', '缓存读取', '缓存写入']) {
    assert.match(html, new RegExp(`>\\s*${label}\\s*<`), `缺少可见标签 ${label}`);
  }
  assert.ok(html.includes('非缓存输入'), '输入卡必须可见「非缓存」含义');
  assert.ok(html.includes('tokens'));
  assert.ok(html.includes('id="ai-token-subtitle"'), '单位/时间范围副标题必须常驻可见');
  assert.ok(
    html.includes('单位：tokens；当前时间范围合计。输入为非缓存输入，与趋势、明细同口径。'),
    '可见副标题文案不得改变'
  );
  assert.ok(
    html.includes('aria-describedby="ai-token-subtitle"'),
    'section 的 aria-describedby 必须指向可见副标题'
  );
  assert.ok(html.includes('data-testid="ai-token-scope"'), '5 项合计必须保留 testid');
  assert.ok(html.includes('5 项合计 = Token 总量'), '5 项合计常驻可见');
  assert.ok(html.includes('data-testid="ai-token-help"'), '必须有 Token 口径帮助按钮');
  assert.ok(html.includes('data-help-scope="ai-token"'));
  assert.ok(
    html.includes('Token 统计不含 count_tokens 请求，调用次数包含。'),
    '面板头 count_tokens 提示必须常驻可见'
  );
});

test('页面文案：公式与 6 条口径收进 aiTokenHelpHtml 弹层内容', () => {
  const html = render();
  const help = aiTokenHelpHtml();
  assert.ok(!html.includes('data-testid="ai-token-notes"'), '口径说明默认不得常驻在页面 DOM');
  assert.ok(help.includes('data-testid="ai-token-notes"'));
  assert.ok(help.includes('data-testid="ai-token-formula"'));
  assert.ok(help.includes('Token 总量 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入'));
  for (const copy of [
    '输入：Anthropic 的 input_tokens 不含缓存；OpenAI 的原始输入包含缓存命中，展示时已扣除。',
    '缓存读取：Anthropic cache_read_input_tokens / OpenAI cached_tokens；单列统计，不重复计入输入。',
    '缓存写入：Anthropic cache_creation_input_tokens；OpenAI 不上报，按 0 计。',
    '总量只反映规模，不代表费用；不同 token 类型单价不同，费用见「总预估费用」。',
    '历史记录未采集缓存明细时按 0 展示，不代表上游一定未使用缓存。',
    'Token 统计不含 count_tokens 请求，调用次数包含。',
  ]) {
    assert.ok(help.includes(copy), `缺少口径文案：${copy}`);
  }
  assert.equal((help.match(/<li>/g) || []).length, 6, '弹层内必须有 6 条口径列表');
  for (const copy of ['调用次数包含 count_tokens', '调用指标']) {
    assert.ok(html.includes(copy), `缺少常驻文案：${copy}`);
  }
});

test('趋势图：柱高按四项之和、六列表格、工具提示含四项', () => {
  const html = render();
  assert.ok(html.includes('data-testid="ai-token-trend"'));
  assert.ok(
    html.includes(
      'data-testid="ai-token-trend-summary">合计 735 · 输入 210 · 输出 95 · 缓存读取 400 · 缓存写入 30<'
    )
  );
  assert.ok(html.includes('data-testid="ai-token-trend-table"'));
  assert.equal((html.match(/<th scope="col"/g) || []).length, 6);
  for (const header of ['时间', '输入（非缓存）', '输出', '缓存读取', '缓存写入', '合计']) {
    assert.ok(html.includes(header), `趋势表缺少表头 ${header}`);
  }
  /* 柱高按 total 计算：380 / 400 = 95%，355 / 400 = 88.75%；按输入会是 25%。 */
  assert.ok(html.includes('style="height:95.00%"'), '首桶柱高应为 380/400');
  assert.ok(html.includes('style="height:88.75%"'), '次桶柱高应为 355/400');
  assert.ok(html.includes('data-viz-key="11:00"'));
  assert.ok(html.includes('合计 380'));
  assert.ok(html.includes('缓存读取 200 · 缓存写入 30'));
  assert.ok(html.includes('输入（非缓存）100 · 输出 50'));
});

test('趋势空态：全 0 不渲染图表；仅缓存仍渲染', () => {
  assert.equal(
    tokenChartHtml({ series: [{ label: '11:00', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }] }),
    ''
  );
  const cacheOnly = tokenChartHtml({
    series: [{ label: '11:00', input: 0, output: 0, cacheRead: 200, cacheWrite: 0, total: 200 }],
  });
  assert.ok(cacheOnly.includes('data-testid="ai-token-trend-table"'));
  assert.ok(cacheOnly.includes('data-viz-key="11:00"'));
  assert.ok(cacheOnly.includes('200'));
});

test('渠道·模型明细：输入主值/原始输入等式/缓存单列直接可见', () => {
  const html = render();
  assert.ok(html.includes('data-testid="ai-groups-table"'));
  const tableStart = html.indexOf('data-testid="ai-groups-table"');
  const tableEnd = html.indexOf('</table>', tableStart);
  const detailTable = html.slice(tableStart, tableEnd);
  assert.equal((detailTable.match(/<th[ >]/g) || []).length, 10);
  assert.ok(html.includes('输入（非缓存）'));
  assert.ok(html.includes('缓存读取 / 写入'));
  assert.ok(html.includes('缓存读取 / 写入单列，不重复计入输入'));

  const rowA = rowHtml(html, 't16-a');
  assert.ok(rowA.includes('data-label="输入（非缓存）"'));
  assert.ok(rowA.includes('>100<'));
  assert.ok(rowA.includes('原始输入 100<'), 'A 行原始输入 100');
  assert.ok(!rowA.includes('= 输入 100 + 缓存读 200'), '原始输入等于输入时不出等式');
  assert.ok(rowA.includes('读 200'));
  assert.ok(rowA.includes('写 30'));
  assert.ok(rowA.includes('>50<'));

  const rowB = rowHtml(html, 't16-b');
  assert.ok(rowB.includes('原始输入 300 = 输入 100 + 缓存读 200'));
  assert.ok(rowB.includes('读 200'));
  assert.ok(rowB.includes('>40<'));

  const rowC = rowHtml(html, 't16-c');
  assert.ok(rowC.includes('原始输入 10'));
  assert.ok(rowC.includes('读 0'));
  assert.ok(rowC.includes('写 0'));
  assert.ok(rowC.includes('>5<'));
});

test('筛选说明与明细范围：卡片/趋势仍是窗口合计', () => {
  const html = render();
  /* 未选择筛选时不出筛选范围说明。 */
  assert.ok(!html.includes('data-ai-filter-note'));
  assert.ok(html.includes('data-ai-groups-count>3 组<'));
});

test('全 0 token：五卡为 0、显示零值说明、不渲染趋势', () => {
  const html = render({
    tokens: {
      input: 0,
      billableInput: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
    series: [
      {
        bucket: '2026-11-07T11',
        label: '11:00',
        input: 0,
        rawInput: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    ],
  });
  assert.equal(cardValue(html, 'ai-token-total'), 0);
  assert.ok(html.includes('ai-token-zero-note'));
  assert.ok(!html.includes('data-testid="ai-token-trend"'));
});

test('无 AI 请求：空态不渲染 token 卡片', () => {
  const html = aiPanel({
    range: '24h',
    ai: aiFixture({ requests: 0, tokens: null, channels: [], series: [] }),
  });
  assert.ok(html.includes('还没有 AI 网关调用'));
  assert.ok(!html.includes('data-testid="ai-token-cards"'));
  assert.ok(!html.includes('data-testid="ai-groups-table"'));
});

test('大数值仍保留完整整数：data-value 不受 formatCount 缩写影响', () => {
  const html = render({
    tokens: {
      input: 12345678,
      billableInput: 12345678,
      output: 87654321,
      cacheRead: 10000,
      cacheWrite: 0,
      total: 100000999,
    },
    series: [],
  });
  assert.equal(cardValue(html, 'ai-token-total'), 100000999);
  assert.equal(cardValue(html, 'ai-token-input'), 12345678);
  assert.ok(html.includes('title="Token 总量 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入。仅反映规模，不代表费用。精确值：100,000,999 tokens"'));
});
