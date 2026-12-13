// feishu-pipeline metrics：只读统计任务目录，输出 Lead Time、阶段耗时、返工与门禁数据。
// 由 feishu-pipeline.ts 动态加载；不写任何文件。
import fs from 'node:fs';
import path from 'node:path';

const ROLES = ['product', 'ui', 'dev', 'test', 'deploy'];

interface RawStage {
  status?: string;
  started_at_ms?: number;
  finished_at_ms?: number;
  agent_runs?: number;
}

interface RawAgentRun {
  role?: string;
}

interface RawRework {
  category?: string;
}

interface RawState {
  created_at?: string;
  closed_at?: string;
  status?: string;
  stages?: Record<string, RawStage>;
  agent_runs?: RawAgentRun[];
  rework?: RawRework[];
}

interface StageMetrics {
  status?: string;
  minutes: number | null;
  runs: number;
}

interface TaskMetrics {
  task: string;
  created: string;
  closed: boolean;
  lead: number | null;
  stages: Record<string, StageMetrics>;
  rework: RawRework[];
  gateRuns: number;
}

interface StageAggregate {
  medianMin: number | null;
  multiRunPct: number | null;
  skippedPct: number | null;
}

export interface PipelineMetrics {
  tasks: number;
  closed: number;
  leadHours: { p50: number | null; p90: number | null };
  reworkTaskPct: number | null;
  reworkTotal: number;
  reworkByCategory: Record<string, number>;
  gateRuns: number;
  stages: Record<string, StageAggregate>;
}

function quantile(values: Array<number | null>, p: number): number | null {
  const a = values.filter((v): v is number => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.round(p * (a.length - 1)))];
}

function readTask(dir: string, name: string): TaskMetrics | null {
  const full = path.join(dir, name);
  let state: RawState;
  try {
    state = JSON.parse(fs.readFileSync(path.join(full, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
  const files = fs.readdirSync(full);
  const stages: Record<string, StageMetrics> = {};
  for (const role of ROLES) {
    const st = state.stages?.[role] || {};
    const dur =
      st.finished_at_ms && st.started_at_ms ? (st.finished_at_ms - st.started_at_ms) / 60000 : null;
    // 返工会把阶段内 agent_runs 清零，这里用任务级运行日志统计真实拉起次数。
    const runs = Array.isArray(state.agent_runs)
      ? state.agent_runs.filter((r) => r.role === role).length
      : st.agent_runs || 0;
    stages[role] = { status: st.status, minutes: dur, runs };
  }
  const lead =
    state.closed_at && state.created_at
      ? (Date.parse(state.closed_at) - Date.parse(state.created_at)) / 3600000
      : null;
  return {
    task: name,
    created: state.created_at || '',
    closed: state.status === 'closed',
    lead,
    stages,
    rework: state.rework || [],
    gateRuns: files.filter((f) => /^gate-(dev|test)-/.test(f)).length,
  };
}

export function collectMetrics(
  dir: string,
  { last = 30 }: { last?: number } = {},
): PipelineMetrics {
  const tasks = fs
    .readdirSync(dir)
    .filter((n) => /^\d{14}-/.test(n))
    .map((n) => readTask(dir, n))
    .filter((t): t is TaskMetrics => t !== null)
    .sort((a, b) => (a.created < b.created ? -1 : 1))
    .slice(-last);
  const closed = tasks.filter((t) => t.closed);
  const leads = closed.map((t) => t.lead);
  const stages: Record<string, StageAggregate> = {};
  for (const role of ROLES) {
    const done = tasks.filter((t) => t.stages[role].status === 'done');
    stages[role] = {
      medianMin: quantile(
        done.map((t) => t.stages[role].minutes),
        0.5,
      ),
      multiRunPct: done.length
        ? Math.round((100 * done.filter((t) => t.stages[role].runs > 1).length) / done.length)
        : null,
      skippedPct: tasks.length
        ? Math.round(
            (100 * tasks.filter((t) => t.stages[role].status === 'skipped').length) / tasks.length,
          )
        : null,
    };
  }
  const categories: Record<string, number> = {};
  for (const t of tasks) {
    for (const r of t.rework) {
      const c = r.category || '未分类';
      categories[c] = (categories[c] || 0) + 1;
    }
  }
  return {
    tasks: tasks.length,
    closed: closed.length,
    leadHours: { p50: quantile(leads, 0.5), p90: quantile(leads, 0.9) },
    reworkTaskPct: tasks.length
      ? Math.round((100 * tasks.filter((t) => t.rework.length).length) / tasks.length)
      : null,
    reworkTotal: tasks.reduce((n, t) => n + t.rework.length, 0),
    reworkByCategory: categories,
    gateRuns: tasks.reduce((n, t) => n + t.gateRuns, 0),
    stages,
  };
}

const fmt = (v: unknown, digits = 1) => (v == null ? '-' : Number(v).toFixed(digits));

export function printMetrics(
  dir: string,
  { last = 30, json = false }: { last?: number; json?: boolean } = {},
): void {
  if (!fs.existsSync(dir)) {
    console.log(`没有流水线目录：${dir}`);
    return;
  }
  const m = collectMetrics(dir, { last });
  if (json) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }
  console.log(`最近 ${m.tasks} 个任务（已关闭 ${m.closed}）`);
  console.log(`Lead Time P50 ${fmt(m.leadHours.p50)}h / P90 ${fmt(m.leadHours.p90)}h`);
  console.log(
    `返工任务 ${m.reworkTaskPct ?? '-'}%，返工 ${m.reworkTotal} 次，门禁运行 ${m.gateRuns} 次`,
  );
  const cats = Object.entries(m.reworkByCategory).sort((a, b) => b[1] - a[1]);
  if (cats.length) console.log(`返工分类：${cats.map(([k, v]) => `${k} ${v}`).join('，')}`);
  for (const role of ROLES) {
    const s = m.stages[role];
    console.log(
      `${role.padEnd(7)} 中位 ${fmt(s.medianMin)} 分钟，多次拉起 ${s.multiRunPct ?? '-'}%，跳过 ${s.skippedPct ?? '-'}%`,
    );
  }
}
