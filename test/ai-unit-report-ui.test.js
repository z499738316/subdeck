import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-unit-report-'));
process.env.DATA_DIR = dataDir;

const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');
const { db } = await import('../src/db.js');

const statsJs = fs.readFileSync(new URL('../public/js/stats.js', import.meta.url), 'utf8');
const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const budgetJs = fs.readFileSync(new URL('../public/js/ai-budget.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');

const NOW = Date.parse('2026-11-05T12:00:00.000Z');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
}

function insertAiResource({
  slug,
  name,
  modelType,
  mode = 'per_unit',
  unit,
  unitSize = 1,
  unitPrice = 0,
}) {
  const now = new Date(NOW).toISOString();
  const result = db
    .prepare(
      `INSERT INTO resources
         (slug, name, kind, ai_model_type, ai_pricing_configured, ai_billing_mode,
          ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price, created_at, updated_at)
       VALUES (?, ?, 'ai_model', ?, 1, ?, ?, ?, ?, ?, ?)`
    )
    .run(slug, name, modelType, mode, unit, unitSize, unitPrice, now, now);
  return Number(result.lastInsertRowid);
}

function aiLog({
  resourceId,
  model,
  modelPath,
  method = 'POST',
  status = 200,
  detail = {},
  index = 0,
}) {
  recordAccessLog({
    createdAt: new Date(NOW - 60_000 - index * 1000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    method,
    path: modelPath,
    status,
    bytes: 10,
    durationMs: 20,
    model,
    firstByteMs: 10,
    detail: { resource_id: resourceId, ...detail },
  });
}

function statsNow() {
  flushAccessLogs();
  return getTrafficStats({ range: '24h', now: NOW, tzMinutes: 0 });
}

test('统计接口：四项单位、估算/未知计数与按单位费用', () => {
  reset();
  const tts = insertAiResource({
    slug: 'unit-tts',
    name: '语音合成渠道',
    modelType: 'tts',
    unit: 'characters',
    unitSize: 10_000,
    unitPrice: 0.015,
  });
  const asr = insertAiResource({
    slug: 'unit-asr',
    name: '语音识别渠道',
    modelType: 'asr',
    unit: 'audio_seconds',
    unitSize: 60,
    unitPrice: 0.006,
  });

  aiLog({
    index: 0,
    resourceId: tts,
    model: 'qwen3-tts',
    modelPath: '/gw/tts/v1/audio/speech',
    detail: { units: { characters: 6_000, requests: 1 } },
  });
  aiLog({
    index: 1,
    resourceId: tts,
    model: 'qwen3-tts',
    modelPath: '/gw/tts/v1/audio/speech',
    detail: { units: { characters: 9_000, requests: 1 }, usage_estimated: true },
  });
  aiLog({
    index: 2,
    resourceId: asr,
    model: 'fun-asr',
    modelPath: '/gw/asr/v1/audio/transcriptions',
    detail: { units: { requests: 1 }, usage_estimated: true, cost_unknown: true },
  });
  // 以下三条都不应计入单位用量：GET 查询、非 2xx、非非对话入口。
  aiLog({
    index: 3,
    resourceId: tts,
    model: 'qwen3-tts',
    modelPath: '/gw/tts/v1/audio/speech',
    method: 'GET',
    detail: { units: { characters: 1_000, requests: 1 } },
  });
  aiLog({
    index: 4,
    resourceId: tts,
    model: 'qwen3-tts',
    modelPath: '/gw/tts/v1/audio/speech',
    status: 500,
    detail: { units: { characters: 1_000, requests: 1 } },
  });
  aiLog({
    index: 5,
    resourceId: tts,
    model: 'qwen3-tts',
    modelPath: '/gw/chat/v1/chat/completions',
    detail: { units: { characters: 1_000, requests: 1 } },
  });

  const stats = statsNow();
  assert.deepEqual(stats.ai.units, {
    characters: 15_000,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    requests: 3,
    estimatedRequests: 2,
    costUnknownRequests: 1,
  });

  const ttsRow = stats.ai.channels.find((item) => item.channelKey === `id:${tts}`);
  assert.ok(ttsRow, '缺少 tts 渠道行');
  assert.equal(ttsRow.modelType, 'tts');
  assert.equal(ttsRow.units.characters, 15_000);
  assert.equal(ttsRow.units.requests, 2);
  assert.equal(ttsRow.units.estimatedRequests, 1);
  assert.equal(ttsRow.units.costUnknownRequests, 0);
  assert.equal(ttsRow.estimatedRequests, 1);
  assert.equal(ttsRow.costUnknownRequests, 0);
  assert.equal(ttsRow.costStatus, 'configured');
  assert.equal(ttsRow.estimatedCost, 0.0225);

  const asrRow = stats.ai.channels.find((item) => item.channelKey === `id:${asr}`);
  assert.ok(asrRow, '缺少 asr 渠道行');
  assert.equal(asrRow.modelType, 'asr');
  assert.equal(asrRow.units.requests, 1);
  assert.equal(asrRow.units.estimatedRequests, 1);
  assert.equal(asrRow.units.costUnknownRequests, 1);
  assert.equal(asrRow.costStatus, 'error');
  assert.equal(asrRow.estimatedCost, null);
  assert.equal(asrRow.statusReason, '用量未知，费用未计入总计');
});

test('统计接口兼容：无单位数据时四项为 0，旧 Token 汇总不受影响', () => {
  reset();
  const chat = insertAiResource({
    slug: 'unit-chat',
    name: '对话渠道',
    modelType: 'chat',
    mode: 'usage',
    unit: 'tokens',
  });
  aiLog({
    index: 0,
    resourceId: chat,
    model: 'gpt-x',
    modelPath: '/gw/chat/v1/chat/completions',
    detail: {},
  });
  const stats = statsNow();
  assert.deepEqual(stats.ai.units, {
    characters: 0,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    requests: 0,
    estimatedRequests: 0,
    costUnknownRequests: 0,
  });
  assert.equal(stats.ai.requests, 1);
  assert.equal(stats.ai.channels.length, 1);
});

test('单位报表 UI 契约：四卡 + 独立 10 列表格 + 筛选与空态', () => {
  for (const text of [
    "['characters', '字符', '字符']",
    "['audioSeconds', '音频秒', '秒']",
    "['images', '图片', '张']",
    "['videoSeconds', '视频秒', '秒']",
  ]) {
    assert.ok(statsJs.includes(text), `缺少单位指标 ${text}`);
  }
  for (const key of [
    'ai',
    'embedding',
    'rerank',
    'tts',
    'asr',
    'image',
    'video',
    'moderation',
  ]) {
    assert.ok(statsJs.includes(`${key}:`), `缺少类型短名 ${key}`);
  }
  for (const text of [
    'data-testid="ai-unit-card"',
    'data-testid="ai-unit-cards"',
    'data-testid="ai-unit-meta"',
    'data-testid="ai-unit-table"',
    'data-unit="${key}" data-value="${totals[key]}"',
    '按单位用量（非对话模型）',
    '字符 / 音频秒 / 图片 / 视频秒；按当前时间范围与筛选合计，与 Token 明细分开统计。',
    '本窗口没有估算或未知用量',
    '估算 ${formatCount(totals.estimatedRequests)} 次 · 费用未知',
    '（未知费用不计入预算）',
    '当前时间范围没有非对话模型请求；字符、音频秒、图片、视频秒均为 0。',
    'data-filter="ai-unit-combo"',
    '<th>渠道</th><th>模型</th><th>类型</th><th class="num">字符</th><th class="num">音频秒</th><th class="num">图片</th><th class="num">视频秒</th><th class="num">请求</th><th>估算·未知</th><th class="num">预估费用</th>',
    'title="无法取得用量，不计入费用预算"',
    'title="上游未返回精确用量，按估算值计入预算"',
  ]) {
    assert.ok(statsJs.includes(text), `缺少报表 UI：${text}`);
  }
  // 单位筛选独立更新，不重算 Token 区块。
  assert.ok(statsJs.includes('function updateAiUnitOnly()'));
  assert.ok(statsJs.includes("else if (filter === 'ai-unit-combo')"));
  assert.ok(statsJs.includes('${aiUnitPanelHtml(ai)}'));

  assert.ok(css.includes('.ai-unit-card'));
  assert.ok(css.includes('.ai-unit-grid'));
  assert.ok(css.includes('.ai-unit-grid {\n    grid-template-columns: repeat(2, minmax(0, 1fr));'));
});

test('计费编辑器 UI 契约：按单位面板、单位过滤与 6 个单位变量', () => {
  for (const text of [
    "const AI_UNIT_UI = {",
    "tokens: { label: 'tokens', short: 'Token', defaultSize: 1_000_000, types: ['embedding', 'rerank', 'moderation'] }",
    "characters: { label: '字符', short: '字符', defaultSize: 10_000, types: ['tts'] }",
    "audio_seconds: { label: '音频秒', short: '秒', defaultSize: 60, types: ['asr'] }",
    "images: { label: '图片（张）', short: '张', defaultSize: 1, types: ['image'] }",
    "video_seconds: { label: '视频秒', short: '秒', defaultSize: 1, types: ['video'] }",
    "requests: { label: '请求（次）', short: '次', defaultSize: 1, types: ['embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation'] }",
    'function aiUnitsForModelTypeUi',
    'function formatBillingUnitLabel',
    'function aiUnitOptionsHtml',
    'id="ai-billing-unit" aria-describedby',
    'id="ai-billing-unit-size"',
    'id="ai-billing-unit-size-suffix"',
    'id="ai-billing-unit-price"',
    'id="ai-billing-unit-multiplier"',
    'id="ai-billing-unit-example" role="status"',
    'id="ai-billing-unit-types"',
    'id="ai-billing-unit-video-hint" hidden',
    'id="ai-billing-unit-request-hint" hidden',
    'id="ai-billing-unit-error"',
    'id="ai-billing-unit-size-error"',
    'id="ai-billing-unit-price-error"',
    'id="ai-billing-unit-multiplier-error"',
    'data-mode-panel="per_unit"',
    '按模型类型过滤；请求（次）是所有非对话类型的兜底单位。',
    '必须是正整数；例如 10000 表示每万字符计价。',
    '视频只在创建任务成功时计费一次；查询与下载不计费，后续失败不退款。',
    '仅对成功响应（2xx）计 1 次；4xx/5xx 不计入用量与费用。',
    'data-testid="ai-billing-unit-vars"',
    '<code>chars</code>',
    '<code>audioSeconds</code>',
    '<code>images</code>',
    '<code>videoSeconds</code>',
    '<code>units</code>',
    '<code>requests</code>',
    '已启用 · 按单位 · ¥${formatUnitPriceText(',
    ' / ${label}`;',
    '（免费）',
    '倍率为 0，预估费用恒为 ¥0.00',
    '按单位计费与对话类型不兼容，已切回按量；单位价格保留但不生效。',
  ]) {
    assert.ok(appJs.includes(text), `缺少计费编辑器：${text}`);
  }
  // chat 仍严格 3 个模式；非对话才渲染第 4 个。
  assert.equal((appJs.match(/type="radio" name="ai-billing-mode"/g) || []).length, 4);
  assert.ok(appJs.includes("initialModelType === 'chat' ? '' : perUnitModeOptionMarkup"));
  // 原表达式变量表仍 13 行，新表使用独立 class，不污染既有选择器。
  assert.equal((appJs.match(/<table class="billing-variable-table">/g) || []).length, 1);
  assert.ok(appJs.includes('<table class="billing-unit-variable-table">'));
  assert.equal((appJs.match(/<tr><td><code>/g) || []).length, 19);

  assert.ok(css.includes('.billing-mode-grid:has(.billing-mode-option:nth-child(4))'));
  assert.ok(css.includes('.billing-unit-grid'));
  assert.ok(css.includes('.billing-unit-example'));
  assert.ok(css.includes('.billing-unit-vars'));
  assert.ok(css.includes('.billing-unit-variable-table'));
});

test('预算 UI：非 token 单位隐藏 token 输入但不清理已保存限额', () => {
  for (const text of [
    "export function tokenBudgetAppliesToModel(modelType, pricing = null)",
    "export function tokenBudgetAppliesToScene(scene)",
    "const BUDGET_TOKEN_SCENES = new Set(['chat', 'embedding', 'rerank', 'moderation'])",
    'data-budget-token-field',
    'data-testid="ai-budget-token-note"',
    '已保存的 token 限额会保留，但不参与拦截。',
    'setTokenBudget(tokenBudget, unitLabel = \'\')',
  ]) {
    assert.ok(budgetJs.includes(text), `缺少预算 UI：${text}`);
  }
  assert.ok(appJs.includes('syncBudgetTokenVisibility'));
  assert.ok(appJs.includes('tokenBudgetAppliesToModel(modelType,'));
  assert.ok(appJs.includes('tokenBudgetAppliesToScene(aiConfig.scene)'));
});
