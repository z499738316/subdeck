// 真实规模性能回归：合成源为迁移全链 72 表矩阵，覆盖生成→自检→C1。
// 默认跳过；运行：FIXTURE_PERF=1 npm test
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { EXPECTED_COLUMNS } from '../tools/fixture/schema-columns.ts';
import { auditFixture } from '../tools/fixture-audit.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { createLargeSyntheticSource } from './helpers/fixture-large-source.ts';

const SLOW = process.env.FIXTURE_PERF !== '1';
const SKIP_REASON = '真实规模性能测试默认跳过；运行 FIXTURE_PERF=1 npm test';

function sampleRss() {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peak) peak = rss;
  }, 50);
  timer.unref();
  return { stop: () => (clearInterval(timer), peak) };
}

function auditDeps() {
  return { gitIgnored: () => 0, gitStatusShort: () => '', listToolTmpDirs: (): string[] => [] };
}

test('PERF 真实规模生成/自检/C1 在预算内完成', { skip: SLOW && SKIP_REASON }, async (t) => {
  const ctx = await createLargeSyntheticSource();
  t.after(() => ctx.cleanup());
  const out = path.join(ctx.root, 'out');
  const previous = process.env.FIXTURE_PROFILE;
  process.env.FIXTURE_PROFILE = '1';
  const rss = sampleRss();
  const startedAt = Date.now();
  let auditMs;
  try {
    const generated = generateFixture({ source: ctx.source, out, quiet: true, logger: () => {} });
    const auditStartedAt = Date.now();
    const audit = auditFixture({
      dbPath: path.join(generated.out, 'subdeck.db'),
      outDir: generated.out,
      manifestPath: generated.manifestPath,
      deps: auditDeps(),
    });
    auditMs = Date.now() - auditStartedAt;
    assertBudget({ generated, audit, ctx, startedAt: startedAt, auditMs, rss });
  } finally {
    if (previous === undefined) delete process.env.FIXTURE_PROFILE;
    else process.env.FIXTURE_PROFILE = previous;
    if (rss) rss.stop();
  }
});

type PerfReport = {
  ok: boolean;
  errors: string[];
  scan: { hits: number };
  sensitive_equality_hits: number;
  profile?: {
    stats: { rows: number; text_cells: number };
    timings_ms: Record<string, number>;
    token_counts?: unknown;
  };
};

function assertBudget({
  generated,
  audit,
  ctx,
  startedAt,
  auditMs,
  rss,
}: {
  generated: { report: PerfReport };
  audit: { ok: boolean; violations: unknown; checks: Record<string, { ok: boolean }> };
  ctx: Awaited<ReturnType<typeof createLargeSyntheticSource>>;
  startedAt: number;
  auditMs: number;
  rss: { stop: () => number };
}) {
  const totalMs = Date.now() - startedAt;
  const peakRss = rss.stop();
  const profile = generated.report.profile;
  if (profile === undefined) throw new Error('性能报告缺少 profile');
  // 列数从矩阵派生（不硬编码；迁移演进时随 EXPECTED_COLUMNS 变化）。
  const expectedColumns = Object.values(EXPECTED_COLUMNS).reduce(
    (total, columns) => total + columns.length,
    0,
  );
  assert.equal(ctx.columns, expectedColumns, '合成源列数必须与全链矩阵一致');
  // 行数下限保持真实规模（种子行数随矩阵演进可能小幅超过填充目标）。
  assert.ok(ctx.rows >= 137291, '合成源总行数必须不低于真实规模');
  assert.equal(profile.stats.rows, ctx.rows);
  assert.ok(profile.stats.text_cells > 1_000_000);
  assert.equal(generated.report.ok, true, generated.report.errors.join('; '));
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.equal(audit.ok, true, JSON.stringify(audit.violations));
  assert.equal(audit.checks.ciphertext.ok, true);
  assert.ok(profile.timings_ms.output_scan < 300_000, 'verify 输出扫描应 <5min');
  assert.ok(profile.timings_ms.total < 300_000, 'verify 总计应 <5min');
  assert.ok(totalMs < 600_000, '生成+自检+C1 应 <10min');
  assert.ok(peakRss < 1.5 * 1024 * 1024 * 1024, '峰值 RSS 应 <=1.5GiB');
  console.log(
    JSON.stringify({
      event: 'fixture_perf',
      total_ms: totalMs,
      audit_ms: auditMs,
      peak_rss_mb: Math.round(peakRss / 1024 / 1024),
      verify: profile.timings_ms,
      stats: profile.stats,
      token_counts: profile.token_counts,
      scan_hits: generated.report.scan.hits,
      equality_hits: generated.report.sensitive_equality_hits,
      audit_ok: audit.ok,
    }),
  );
}
