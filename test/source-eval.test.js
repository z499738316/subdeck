import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-source-eval-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const {
  EVAL_BASELINE_REPORT_PATH,
  EVAL_DATASET_PATH,
  EVAL_OFFLINE_FIXTURES_PATH,
  EVAL_TAGS,
  loadDataset,
  loadOfflineFixtures,
  runLiveEvaluation,
  runOfflineEvaluation,
  validateDataset,
  validateOfflineFixtures,
} = await import('../src/modules/resources/source-eval.js');
const { db } = await import('../src/db.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('评测集：20 条（10 视频 + 10 小说）、字段完整、标签覆盖、基线均为 unknown', () => {
  const dataset = loadDataset();
  const result = validateDataset(dataset);
  assert.deepEqual(result.errors, []);
  assert.equal(result.summary.total, 20);
  assert.equal(result.summary.video, 10);
  assert.equal(result.summary.novel, 10);
  assert.equal(result.summary.candidate, 20);
  assert.equal(result.summary.verified, 0);
  for (const tag of EVAL_TAGS) assert.equal(result.summary.tags[tag], true, tag);

  const ids = new Set(dataset.entries.map((entry) => entry.id));
  assert.equal(ids.size, 20);
  for (const entry of dataset.entries) {
    assert.equal(entry.status, 'candidate');
    assert.equal(entry.baseline, 'unknown');
    assert.match(entry.url, /^https:\/\//);
    assert.ok(entry.notes.length > 0);
  }
});

test('离线 fixture：2 视频 + 2 小说，宿主固定且参数不指向外部地址', () => {
  const dataset = loadDataset();
  const manifest = loadOfflineFixtures();
  const result = validateOfflineFixtures(manifest, dataset);
  assert.deepEqual(result.errors, []);
  assert.equal(result.summary.cases, 4);
  assert.equal(result.summary.video, 2);
  assert.equal(result.summary.novel, 2);
  assert.ok(result.summary.routes >= 14);
  assert.equal(manifest.fixtureHost, 'https://93.184.216.34');
  for (const item of manifest.cases) {
    assert.ok(dataset.entries.some((entry) => entry.id === item.entryId));
    assert.ok(JSON.stringify(item.args).includes(manifest.fixtureHost));
  }
  assert.equal(fs.existsSync(EVAL_DATASET_PATH), true);
  assert.equal(fs.existsSync(EVAL_OFFLINE_FIXTURES_PATH), true);
});

test('离线评测：4/4 通过，输出工具选择、分阶段通过率、轮次、耗时与 token n/a', async () => {
  const result = await runOfflineEvaluation();
  assert.equal(result.mode, 'offline');
  assert.equal(result.status, 'completed');
  assert.equal(result.model, 'n/a');
  assert.equal(result.token, 'n/a');
  assert.equal(result.cases.length, 4);
  assert.equal(result.summary.denominator, 4);
  assert.equal(result.summary.passed, 4);
  assert.equal(result.summary.failed, 0);
  assert.equal(result.summary.skipped, 0);
  assert.equal(result.summary.successRate, 1);
  assert.equal(result.summary.rounds, 4);
  assert.ok(result.summary.durationMs >= 0);
  assert.ok(result.fixtureRequests >= 14);
  assert.deepEqual(
    Object.keys(result.summary.stagePassRate).sort(),
    ['content', 'detail', 'play', 'search', 'toc']
  );
  for (const [stage, item] of Object.entries(result.summary.stagePassRate)) {
    assert.equal(item.rate, 1, stage);
  }
  for (const item of result.cases) {
    assert.deepEqual(item.toolSelection, {
      expected: item.tool,
      actual: item.tool,
      match: true,
    });
  }
  assert.equal(result.summary.dataset.fixtureCovered, 4);
  assert.equal(result.summary.dataset.uncovered.length, 16);
  assert.equal(globalThis.fetch, originalFetch, '评测后必须恢复全局 fetch');
});

test('live 模式默认不执行，且不发起任何网络请求', async () => {
  let called = 0;
  globalThis.fetch = () => {
    called += 1;
    throw new Error('live 默认不应访问网络');
  };
  try {
    const result = await runLiveEvaluation({ allowLive: false });
    assert.equal(result.status, 'not_run');
    assert.equal(result.summary.denominator, 0);
    assert.equal(result.summary.notRun, 20);
    assert.equal(result.summary.successRate, null);
    assert.equal(result.model.status, 'not_run');
    assert.equal(result.token, 'n/a');
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('live --allow-live：候选未提供接口时全部 skipped，跳过不计入分母', async () => {
  let called = 0;
  globalThis.fetch = () => {
    called += 1;
    throw new Error('候选集没有 live 配置，不应访问网络');
  };
  try {
    const result = await runLiveEvaluation({ allowLive: true });
    assert.equal(result.status, 'completed');
    assert.equal(result.summary.denominator, 0);
    assert.equal(result.summary.skipped, 20);
    assert.equal(result.summary.successRate, null);
    assert.equal(result.model.status, 'not_run');
    assert.equal(result.token, 'n/a');
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('基线报告：首个基线、对比 N/A、日期/commit/数据集版本/命令/缺口齐全', () => {
  const report = fs.readFileSync(EVAL_BASELINE_REPORT_PATH, 'utf8');
  assert.match(report, /首个基线，对比 N\/A/);
  assert.match(report, /2026-11-08/);
  assert.match(report, /1\.31\.0-p0/);
  assert.match(report, /npm run eval:offline/);
  assert.match(report, /npm run eval:live/);
  assert.match(report, /not_run/);
  assert.match(report, /缺口/);
});

test('文档化命令 npm run eval:offline 可直接产出 JSON 结果', () => {
  const cliDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-source-eval-cli-'));
  try {
    const output = execFileSync(
      process.execPath,
      ['--no-warnings', 'scripts/eval-sources.js', '--mode', 'offline', '--json'],
      {
        cwd: root,
        env: {
          ...process.env,
          DATA_DIR: cliDataDir,
          SUB_DECK_HOLIDAY_SCHEDULER: '0',
        },
        encoding: 'utf8',
        timeout: 30_000,
      }
    );
    const result = JSON.parse(output);
    assert.equal(result.mode, 'offline');
    assert.equal(result.summary.passed, 4);
    assert.equal(result.summary.failed, 0);
  } finally {
    fs.rmSync(cliDataDir, { recursive: true, force: true });
  }
});
