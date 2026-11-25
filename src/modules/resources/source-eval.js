import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAiToolContext, executeAiTool } from '../ai-tools/service.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export const EVAL_DATASET_PATH = path.join(REPO_ROOT, 'eval', 'dataset-1.31.0.json');
export const EVAL_OFFLINE_FIXTURES_PATH = path.join(
  REPO_ROOT,
  'eval',
  'fixtures',
  'offline-1.31.0.json',
);
export const EVAL_BASELINE_REPORT_PATH = path.join(REPO_ROOT, 'eval', 'baseline-1.31.0.md');
export const EVAL_TAGS = Object.freeze([
  'standard-cms',
  'custom-api',
  'js-render',
  'anti-scrape',
  'mobile',
]);
export const EVAL_KINDS = Object.freeze(['video', 'novel']);
export const EVAL_FIXTURE_HOST = 'https://93.184.216.34';

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function loadDataset(filePath = EVAL_DATASET_PATH) {
  return readJson(filePath);
}

export function loadOfflineFixtures(filePath = EVAL_OFFLINE_FIXTURES_PATH) {
  return readJson(filePath);
}

function validateDatasetEntryBasics(entry, prefix, ids, kindCounts, errors) {
  if (!nonEmptyString(entry?.id)) errors.push(`${prefix}: id 缺失`);
  if (ids.has(entry?.id)) errors.push(`${prefix}: id 重复`);
  ids.add(entry?.id);
  if (!EVAL_KINDS.includes(entry?.kind)) errors.push(`${prefix}: kind 非法`);
  else kindCounts[entry.kind] += 1;
  if (!nonEmptyString(entry?.name)) errors.push(`${prefix}: name 缺失`);
  if (!nonEmptyString(entry?.url) || !/^https:\/\//i.test(entry.url)) {
    errors.push(`${prefix}: url 必须为 https 地址`);
  }
  const expectedType = entry?.kind === 'video' ? 'tvbox_json' : 'legado_book_source';
  if (entry?.type !== expectedType) {
    errors.push(`${prefix}: type 应为 ${expectedType}`);
  }
}

function validateDatasetEntryDetails(entry, prefix, tagSeen, errors) {
  if (!Array.isArray(entry?.tags) || entry.tags.length === 0) {
    errors.push(`${prefix}: tags 为空`);
  } else {
    for (const tag of entry.tags) {
      if (!EVAL_TAGS.includes(tag)) errors.push(`${prefix}: 未知标签 ${tag}`);
      else tagSeen.add(tag);
    }
  }
  if (!nonEmptyString(entry?.baseline)) errors.push(`${prefix}: baseline 缺失`);
  if (!['candidate', 'verified'].includes(entry?.status)) {
    errors.push(`${prefix}: status 必须是 candidate 或 verified`);
  }
  if (!nonEmptyString(entry?.notes)) errors.push(`${prefix}: notes 缺失`);
  if (entry?.fixture !== undefined && !nonEmptyString(entry.fixture)) {
    errors.push(`${prefix}: fixture 必须是非空字符串`);
  }
}

export function validateDataset(dataset) {
  const errors = [];
  const entries = Array.isArray(dataset?.entries) ? dataset.entries : [];
  if (!nonEmptyString(dataset?.version)) errors.push('dataset.version 缺失');
  if (entries.length !== 20) errors.push(`数据集应包含 20 条，实际 ${entries.length} 条`);
  const ids = new Set();
  const kindCounts = { video: 0, novel: 0 };
  const tagSeen = new Set();
  for (const entry of entries) {
    const prefix = entry?.id || '(缺少 id)';
    validateDatasetEntryBasics(entry, prefix, ids, kindCounts, errors);
    validateDatasetEntryDetails(entry, prefix, tagSeen, errors);
  }
  if (kindCounts.video !== 10) errors.push(`视频条目应为 10 条，实际 ${kindCounts.video} 条`);
  if (kindCounts.novel !== 10) errors.push(`小说条目应为 10 条，实际 ${kindCounts.novel} 条`);
  for (const tag of EVAL_TAGS) {
    if (!tagSeen.has(tag)) errors.push(`标签覆盖缺失：${tag}`);
  }
  return {
    ok: errors.length === 0,
    errors,
    summary: {
      total: entries.length,
      video: kindCounts.video,
      novel: kindCounts.novel,
      candidate: entries.filter((entry) => entry?.status === 'candidate').length,
      verified: entries.filter((entry) => entry?.status === 'verified').length,
      tags: Object.fromEntries(EVAL_TAGS.map((tag) => [tag, tagSeen.has(tag)])),
    },
  };
}

function validateFixtureCase(item, entryIds, kindCounts, caseIds, errors) {
  const prefix = item?.id || '(缺少 id)';
  if (!nonEmptyString(item?.id)) errors.push(`${prefix}: id 缺失`);
  if (caseIds.has(item?.id)) errors.push(`${prefix}: id 重复`);
  caseIds.add(item?.id);
  if (!entryIds.has(item?.entryId)) errors.push(`${prefix}: entryId 不在数据集中`);
  if (!EVAL_KINDS.includes(item?.kind)) errors.push(`${prefix}: kind 非法`);
  else kindCounts[item.kind] += 1;
  const expectedTool = item?.kind === 'video' ? 'test_tvbox_site' : 'test_legado_book_source';
  if (item?.tool !== expectedTool) errors.push(`${prefix}: tool 应为 ${expectedTool}`);
  const argsText = JSON.stringify(item?.args || {});
  if (!argsText.includes(EVAL_FIXTURE_HOST)) {
    errors.push(`${prefix}: 参数只能使用离线 fixture 地址`);
  }
  if (!item?.expect || !nonEmptyString(item.expect.verdict)) {
    errors.push(`${prefix}: expect.verdict 缺失`);
  }
}

function validateFixtureRoute(route, errors) {
  const prefix = route?.path || '(缺少 path)';
  if (!nonEmptyString(route?.path) || !route.path.startsWith('/')) {
    errors.push(`${prefix}: path 必须以 / 开头`);
  }
  if (!nonEmptyString(route?.body)) errors.push(`${prefix}: body 缺失`);
  if (!nonEmptyString(route?.contentType)) errors.push(`${prefix}: contentType 缺失`);
}

export function validateOfflineFixtures(manifest, dataset) {
  const errors = [];
  const entries = Array.isArray(dataset?.entries) ? dataset.entries : [];
  const entryIds = new Set(entries.map((entry) => entry?.id));
  const cases = Array.isArray(manifest?.cases) ? manifest.cases : [];
  const routes = Array.isArray(manifest?.routes) ? manifest.routes : [];
  if (!nonEmptyString(manifest?.version)) errors.push('fixtures.version 缺失');
  if (manifest?.fixtureHost !== EVAL_FIXTURE_HOST) {
    errors.push(`fixtures.fixtureHost 必须为 ${EVAL_FIXTURE_HOST}`);
  }
  if (cases.length < 4) errors.push(`离线 fixture 至少 4 个用例，实际 ${cases.length} 个`);
  const kindCounts = { video: 0, novel: 0 };
  const caseIds = new Set();
  for (const item of cases) {
    validateFixtureCase(item, entryIds, kindCounts, caseIds, errors);
  }
  if (kindCounts.video < 2) errors.push(`视频 fixture 至少 2 个，实际 ${kindCounts.video} 个`);
  if (kindCounts.novel < 2) errors.push(`小说 fixture 至少 2 个，实际 ${kindCounts.novel} 个`);
  for (const route of routes) {
    validateFixtureRoute(route, errors);
  }
  if (!routes.length) errors.push('fixtures.routes 为空');
  return {
    ok: errors.length === 0,
    errors,
    summary: {
      cases: cases.length,
      video: kindCounts.video,
      novel: kindCounts.novel,
      routes: routes.length,
    },
  };
}

function queryMatches(expected, url) {
  if (!expected) return true;
  return Object.entries(expected).every(
    ([key, value]) => url.searchParams.get(key) === String(value),
  );
}

function installFixtureFetch(manifest, onRequest) {
  const originalFetch = globalThis.fetch;
  const host = new URL(manifest.fixtureHost).origin;
  const routes = Array.isArray(manifest.routes) ? manifest.routes : [];
  globalThis.fetch = async (input) => {
    if (typeof onRequest === 'function') onRequest();
    let url;
    try {
      url = new URL(typeof input === 'string' ? input : input?.url || String(input));
    } catch {
      return new Response('invalid fixture url', { status: 400 });
    }
    if (url.origin !== host) {
      return new Response('fixture host blocked', { status: 403 });
    }
    const route = routes.find(
      (item) => item.path === url.pathname && queryMatches(item.query, url),
    );
    if (!route) return new Response('fixture not found', { status: 404 });
    return new Response(route.body, {
      status: Number(route.status) || 200,
      headers: { 'content-type': route.contentType || 'text/html; charset=utf-8' },
    });
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function outcomeFromResult(result, expect = {}) {
  const stages = Array.isArray(result?.stages) ? result.stages : [];
  const stageMap = {};
  for (const stage of stages) {
    if (stage && stage.stage) stageMap[String(stage.stage)] = Boolean(stage.ok);
  }
  const expectedStages = Array.isArray(expect.stages) ? expect.stages : [];
  const stagesOk = expectedStages.every((stage) => stageMap[stage] === true);
  let ok;
  if (expect.error_code) {
    ok = result?.ok === false && result.error_code === expect.error_code;
  } else {
    ok = result?.ok !== false && (!expect.verdict || result.verdict === expect.verdict) && stagesOk;
  }
  return {
    ok,
    verdict: result?.verdict || '',
    errorCode: result?.error_code || '',
    stages: stageMap,
  };
}

function summarizeStagePassRate(executed) {
  const stageTotals = {};
  const stagePassed = {};
  for (const item of executed) {
    for (const [stage, ok] of Object.entries(item.stages || {})) {
      stageTotals[stage] = (stageTotals[stage] || 0) + 1;
      if (ok) stagePassed[stage] = (stagePassed[stage] || 0) + 1;
    }
  }
  return Object.fromEntries(
    Object.entries(stageTotals).map(([stage, total]) => [
      stage,
      {
        passed: stagePassed[stage] || 0,
        total,
        rate: total ? (stagePassed[stage] || 0) / total : null,
      },
    ]),
  );
}

function summarizeDatasetCoverage(dataset, manifest, cases) {
  const covered = new Set(cases.map((item) => item.entryId).filter(Boolean));
  return {
    version: dataset?.version || '',
    total: dataset?.entries?.length || 0,
    video: dataset?.entries?.filter((entry) => entry.kind === 'video').length || 0,
    novel: dataset?.entries?.filter((entry) => entry.kind === 'novel').length || 0,
    candidate: dataset?.entries?.filter((entry) => entry.status === 'candidate').length || 0,
    verified: dataset?.entries?.filter((entry) => entry.status === 'verified').length || 0,
    fixtureCovered: covered.size,
    uncovered: (dataset?.entries || [])
      .filter((entry) => !covered.has(entry.id))
      .map((entry) => entry.id),
    fixtureCases: manifest?.cases?.length || 0,
  };
}

function summarizeCases({ cases, dataset, manifest, durationMs, fixtureRequests, skipped = [] }) {
  const executed = cases.filter((item) => item.status === 'executed');
  const passed = executed.filter((item) => item.ok);
  const failed = executed.filter((item) => !item.ok);
  const denominator = executed.length;
  return {
    denominator,
    executed: denominator,
    passed: passed.length,
    failed: failed.length,
    skipped: skipped.length,
    successRate: denominator ? passed.length / denominator : null,
    stagePassRate: summarizeStagePassRate(executed),
    rounds: executed.reduce((total, item) => total + (item.rounds || 0), 0),
    durationMs,
    fixtureRequests,
    dataset: summarizeDatasetCoverage(dataset, manifest, cases),
  };
}

export function currentCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

async function executeOfflineCase(item, now) {
  const caseStarted = now();
  let result;
  try {
    result = await executeAiTool(item.tool, item.args || {}, createAiToolContext());
  } catch (err) {
    result = { ok: false, error_code: 'eval_error', error: err?.message || '评测执行失败' };
  }
  const outcome = outcomeFromResult(result, item.expect);
  return {
    id: item.id,
    entryId: item.entryId,
    kind: item.kind,
    tool: item.tool,
    toolSelection: { expected: item.tool, actual: item.tool, match: true },
    status: 'executed',
    ok: outcome.ok,
    verdict: outcome.verdict,
    errorCode: outcome.errorCode,
    error: result?.error || '',
    stages: outcome.stages,
    rounds: 1,
    durationMs: Math.max(0, now() - caseStarted),
  };
}

export async function runOfflineEvaluation({
  datasetPath = EVAL_DATASET_PATH,
  fixturePath = EVAL_OFFLINE_FIXTURES_PATH,
  now = Date.now,
} = {}) {
  const dataset = loadDataset(datasetPath);
  const datasetCheck = validateDataset(dataset);
  if (!datasetCheck.ok) {
    throw new Error(`评测数据集校验失败：${datasetCheck.errors.join('；')}`);
  }
  const manifest = loadOfflineFixtures(fixturePath);
  const fixtureCheck = validateOfflineFixtures(manifest, dataset);
  if (!fixtureCheck.ok) {
    throw new Error(`离线 fixture 校验失败：${fixtureCheck.errors.join('；')}`);
  }

  let fixtureRequests = 0;
  const restoreFetch = installFixtureFetch(manifest, () => {
    fixtureRequests += 1;
  });
  const started = now();
  const cases = [];
  try {
    for (const item of manifest.cases) {
      cases.push(await executeOfflineCase(item, now));
    }
  } finally {
    restoreFetch();
  }
  const durationMs = Math.max(0, now() - started);
  const summary = summarizeCases({ cases, dataset, manifest, durationMs, fixtureRequests });
  return {
    mode: 'offline',
    status: 'completed',
    datasetVersion: dataset.version,
    commit: currentCommit(),
    startedAt: new Date(started).toISOString(),
    durationMs,
    model: 'n/a',
    token: 'n/a',
    fixtureRequests,
    cases,
    summary,
    errors: [],
  };
}

function notRunLiveResult({ dataset, datasetCheck, model, now }) {
  const reason = 'live 模式默认不执行；需要用户确认网络访问与费用后显式传入 --allow-live。';
  return {
    mode: 'live',
    status: 'not_run',
    reason,
    datasetVersion: dataset.version,
    commit: currentCommit(),
    startedAt: new Date(now()).toISOString(),
    durationMs: 0,
    model: { name: model, status: 'not_run', reason: '未提供模型 Key 或未确认费用' },
    token: 'n/a',
    results: dataset.entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      status: 'not_run',
      reason,
    })),
    summary: {
      denominator: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      unreachable: 0,
      notRun: dataset.entries.length,
      successRate: null,
      stagePassRate: {},
      dataset: datasetCheck.summary,
    },
  };
}

function liveEvaluationArgs(entry, live) {
  if (entry.kind === 'video') {
    return { url: live.api, type: Number(live.type ?? 0), keyword: live.keyword || '测试' };
  }
  return { book_source: live.bookSource, keyword: live.keyword || '测试', max_items: 3 };
}

async function executeLiveEntry(entry, now) {
  const live = entry.live || null;
  if (
    !live ||
    (entry.kind === 'video' && !live.api) ||
    (entry.kind === 'novel' && !live.bookSource)
  ) {
    return {
      id: entry.id,
      kind: entry.kind,
      status: 'skipped',
      reason: '候选站点未提供可用的采集接口或书源规则，需用户补充后再跑 live',
    };
  }
  const startedAt = now();
  const tool = entry.kind === 'video' ? 'test_tvbox_site' : 'test_legado_book_source';
  let result;
  try {
    result = await executeAiTool(tool, liveEvaluationArgs(entry, live), createAiToolContext());
  } catch (err) {
    result = { ok: false, error_code: 'eval_error', error: err?.message || 'live 执行失败' };
  }
  const outcome = outcomeFromResult(result, {
    verdict: 'pass',
    stages:
      entry.kind === 'video'
        ? ['search', 'detail', 'play']
        : ['search', 'detail', 'toc', 'content'],
  });
  const unreachable = ['target_blocked', 'timeout', 'network_error', 'upstream_error'].includes(
    result?.error_code,
  );
  return {
    id: entry.id,
    kind: entry.kind,
    tool,
    status: unreachable ? 'unreachable' : outcome.ok ? 'pass' : 'fail',
    verdict: outcome.verdict,
    errorCode: outcome.errorCode,
    error: result?.error || '',
    stages: outcome.stages,
    rounds: 1,
    durationMs: Math.max(0, now() - startedAt),
    reason: unreachable ? '站点不可达或网络请求失败' : '',
  };
}

function summarizeLiveResults(results) {
  const attempted = results.filter((item) => item.status === 'pass' || item.status === 'fail');
  const passed = results.filter((item) => item.status === 'pass');
  const failed = results.filter((item) => item.status === 'fail');
  const skipped = results.filter((item) => item.status === 'skipped');
  const unreachable = results.filter((item) => item.status === 'unreachable');
  const stageTotals = {};
  const stagePassed = {};
  for (const item of attempted) {
    for (const [stage, ok] of Object.entries(item.stages || {})) {
      stageTotals[stage] = (stageTotals[stage] || 0) + 1;
      if (ok) stagePassed[stage] = (stagePassed[stage] || 0) + 1;
    }
  }
  return {
    denominator: attempted.length,
    passed: passed.length,
    failed: failed.length,
    skipped: skipped.length,
    unreachable: unreachable.length,
    notRun: 0,
    successRate: attempted.length ? passed.length / attempted.length : null,
    stagePassRate: Object.fromEntries(
      Object.entries(stageTotals).map(([stage, total]) => [
        stage,
        {
          passed: stagePassed[stage] || 0,
          total,
          rate: total ? (stagePassed[stage] || 0) / total : null,
        },
      ]),
    ),
  };
}

export async function runLiveEvaluation({
  datasetPath = EVAL_DATASET_PATH,
  allowLive = false,
  model = 'n/a',
  now = Date.now,
} = {}) {
  const dataset = loadDataset(datasetPath);
  const datasetCheck = validateDataset(dataset);
  if (!datasetCheck.ok) {
    throw new Error(`评测数据集校验失败：${datasetCheck.errors.join('；')}`);
  }

  if (!allowLive) {
    return notRunLiveResult({ dataset, datasetCheck, model, now });
  }

  const started = now();
  const results = [];
  for (const entry of dataset.entries) {
    results.push(await executeLiveEntry(entry, now));
  }
  return {
    mode: 'live',
    status: 'completed',
    datasetVersion: dataset.version,
    commit: currentCommit(),
    startedAt: new Date(started).toISOString(),
    durationMs: Math.max(0, now() - started),
    model: {
      name: model,
      status: 'not_run',
      reason: 'live 命令不自动调用模型；模型级评测需用户提供 Key 与费用确认',
    },
    token: 'n/a',
    results,
    summary: { ...summarizeLiveResults(results), dataset: datasetCheck.summary },
    errors: [],
  };
}

function percent(rate) {
  return rate === null || rate === undefined ? 'n/a' : `${(rate * 100).toFixed(1)}%`;
}

export function formatHumanSummary(result) {
  const lines = [];
  if (result.mode === 'offline') {
    lines.push(`Sub-Deck 源站评测（offline，数据集 ${result.datasetVersion}）`);
    lines.push(
      `数据集: ${result.summary.dataset.total} 条（视频 ${result.summary.dataset.video} / 小说 ${result.summary.dataset.novel}），候选 ${result.summary.dataset.candidate} / 已验证 ${result.summary.dataset.verified}`,
    );
    lines.push(
      `用例: ${result.summary.executed} 执行 / ${result.summary.passed} 通过 / ${result.summary.failed} 失败 / ${result.summary.skipped} 跳过`,
    );
    lines.push(
      `成功率: ${percent(result.summary.successRate)}（${result.summary.passed}/${result.summary.denominator}，跳过不计入分母）`,
    );
    const stages = Object.entries(result.summary.stagePassRate)
      .map(([stage, item]) => `${stage} ${item.passed}/${item.total}`)
      .join('，');
    lines.push(`分阶段: ${stages || 'n/a'}`);
    lines.push(
      `轮次: ${result.summary.rounds} / 耗时: ${result.summary.durationMs}ms / token: ${result.token}`,
    );
    lines.push(
      `离线覆盖: ${result.summary.dataset.fixtureCovered}/${result.summary.dataset.total} 条（其余 ${result.summary.dataset.uncovered.length} 条仅候选，未离线覆盖）`,
    );
    return lines.join('\n');
  }
  if (result.status === 'not_run') {
    return `Sub-Deck 源站评测（live）未执行：${result.reason}\n命令: npm run eval:live -- --allow-live`;
  }
  lines.push(`Sub-Deck 源站评测（live，数据集 ${result.datasetVersion}）`);
  lines.push(
    `用例: ${result.summary.denominator} 计入分母 / ${result.summary.passed} 通过 / ${result.summary.failed} 失败 / ${result.summary.skipped} 跳过 / ${result.summary.unreachable} 不可达`,
  );
  lines.push(`成功率: ${percent(result.summary.successRate)}（跳过与不可达不计入分母）`);
  lines.push(`模型: ${result.model.status}（${result.model.reason}） / token: ${result.token}`);
  return lines.join('\n');
}
