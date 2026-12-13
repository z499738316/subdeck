#!/usr/bin/env node
// 流水线产物衔接检查：01 AC → 03 实现覆盖 → 04 测试结论 → 05 发布记录。
//
// 用法：
//   node scripts/check-pipeline-artifacts.ts [--stage dev|test|deploy|all] [--task <id>] [--strict] [--json]
//
// 默认任务取 .claude/pipeline/current 的内容；默认阶段 all、WARN 模式（退出码 0）。
// --strict 时存在 FAIL 才退出 1；WARN 始终不影响退出码。
// 每条 finding 含 level/stage/file/message/fix/ac（ac 为 AC 号或 null），人读输出带修复指引。
// 检查只读，不修改任何产物。

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pipelineDir = path.join(root, '.claude', 'pipeline');
const argv = process.argv.slice(2);

function flag(name: string, fallback: string | null = null): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}

const stage = flag('--stage', 'all') ?? 'all';
const taskArg = flag('--task');
const strict = argv.includes('--strict');
const json = argv.includes('--json');
const validStages = new Set(['dev', 'test', 'deploy', 'all']);

interface Finding {
  level: string;
  stage: string;
  file: string;
  message: string;
  fix: string;
  ac: number | null;
}

interface TaskState {
  stages?: Record<string, { status?: string }>;
  status?: string;
  title?: string;
}

if (!validStages.has(stage)) {
  console.error(`[check-pipeline] 无效 --stage: ${stage}（可选 dev/test/deploy/all）`);
  process.exit(2);
}

function resolveTask(): string | null {
  if (taskArg) return taskArg;
  const current = path.join(pipelineDir, 'current');
  if (!fs.existsSync(current)) return null;
  return fs.readFileSync(current, 'utf8').trim() || null;
}

const task = resolveTask();
if (!task) {
  console.error('[check-pipeline] 找不到当前任务：.claude/pipeline/current 不存在或为空');
  process.exit(2);
}

const taskDir = path.join(pipelineDir, task);
if (!fs.existsSync(taskDir)) {
  console.error(`[check-pipeline] 任务目录不存在: ${taskDir}`);
  process.exit(2);
}

function read(name: string): string | null {
  const file = path.join(taskDir, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function readState(): TaskState | null {
  const file = path.join(taskDir, 'state.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function acNumbers(text: string | null): Set<number> {
  const set = new Set<number>();
  if (!text) return set;
  for (const m of text.matchAll(/AC[-_ ]?0*(\d{1,3})(?!\d)/gi)) set.add(Number(m[1]));
  return set;
}

function acPattern(n: number): RegExp {
  return new RegExp(`AC[-_ ]?0*${n}(?!\\d)`, 'i');
}

const conclusions = ['通过', '失败', '阻塞', '跳过', '不通过', 'PASS', 'FAIL', 'BLOCKED', 'SKIP'];

function lineHasConclusion(line: string): boolean {
  const lower = line.toLowerCase();
  return conclusions.some((w) => lower.includes(w.toLowerCase()));
}

function findAcLine(text: string | null, n: number): string | null {
  if (!text) return null;
  const re = acPattern(n);
  const lines = text.split('\n');
  // 优先表格行（通常承载结论），其次标题行，最后任意命中行。
  const table = lines.find((l) => l.trim().startsWith('|') && re.test(l));
  if (table) return table;
  const heading = lines.find((l) => /^#{2,4}\s/.test(l.trim()) && re.test(l));
  if (heading) {
    const i = lines.indexOf(heading);
    return lines.slice(i, i + 5).find(lineHasConclusion) || heading;
  }
  return lines.find((l) => re.test(l)) || null;
}

const findings: Finding[] = [];

function add(
  level: string,
  stageName: string,
  file: string,
  message: string,
  fix: string,
  ac: number | null = null,
): void {
  findings.push({ level, stage: stageName, file, message, fix, ac });
}

function fail(
  stageName: string,
  file: string,
  message: string,
  fix: string,
  ac: number | null = null,
): void {
  add('FAIL', stageName, file, message, fix, ac);
}

function warn(
  stageName: string,
  file: string,
  message: string,
  fix: string,
  ac: number | null = null,
): void {
  add('WARN', stageName, file, message, fix, ac);
}

function padAc(n: number): string {
  return String(n).padStart(2, '0');
}

const state = readState();
function stageStatus(name: string): string {
  return state?.stages?.[name]?.status || 'unknown';
}

function stageSkipped(name: string): boolean {
  return ['skipped', 'done'].includes(stageStatus(name)) && stageStatus(name) === 'skipped';
}

const checkDev = ['dev', 'all'].includes(stage);
const checkTest = ['test', 'all'].includes(stage);
const checkDeploy = ['deploy', 'all'].includes(stage);

const req = read('01-requirements.md');
const dev = read('03-dev.md');
const test = read('04-test.md');
const deploy = read('05-deploy.md');
const acs = acNumbers(req);

// 01：必须有 AC 编号（没有编号则无法做下游映射）
if (!req) {
  fail(
    'product',
    '01-requirements.md',
    '缺少需求产物',
    '补 01-requirements.md（需求、范围与验收标准）',
  );
} else if (acs.size === 0) {
  fail(
    'product',
    '01-requirements.md',
    '没有 AC-NN 编号，无法做 AC 映射检查',
    '在 01-requirements.md 按模板补 AC-01 等编号条目',
  );
}

// 02：UI 阶段存在时产物应存在（skipped/pending 不要求）
if (!stageSkipped('ui') && stageStatus('ui') !== 'pending' && !read('02-ui.md')) {
  fail(
    'ui',
    '02-ui.md',
    'UI 阶段非 skipped/pending 但缺少产物',
    '补 02-ui.md，或在 state.json 将 ui 阶段置为 skipped',
  );
}

// dev：03 必须存在，且逐条 AC 有提及、有覆盖对照章节
if (checkDev) {
  if (!dev) {
    fail(
      'dev',
      '03-dev.md',
      '缺少研发产物',
      '补 03-dev.md（改动、自测证据与「## 2. AC 覆盖对照」）',
    );
  } else if (acs.size > 0) {
    const missing = [...acs].filter((n) => !acPattern(n).test(dev));
    for (const n of missing)
      fail(
        'dev',
        '03-dev.md',
        `AC-${padAc(n)} 未在研发产物中提及`,
        `在 03-dev.md 的「## 2. AC 覆盖对照」补 AC-${padAc(n)} 的实现与证据`,
        n,
      );
    if (!/##\s*2\.\s*AC 覆盖对照/i.test(dev))
      fail(
        'dev',
        '03-dev.md',
        '缺少「AC 覆盖对照」章节',
        '在 03-dev.md 增加「## 2. AC 覆盖对照」章节并逐条映射 AC',
      );
  }
}

// test：04 必须存在，每条 AC 提及且有结论
if (checkTest) {
  if (!test) {
    fail('test', '04-test.md', '缺少测试产物', '补 04-test.md 并逐条记录 AC 结论与证据');
  } else if (acs.size > 0) {
    for (const n of acs) {
      const line = findAcLine(test, n);
      if (!line) {
        fail(
          'test',
          '04-test.md',
          `AC-${padAc(n)} 未在测试结论中提及`,
          `在 04-test.md 逐条补充 AC-${padAc(n)} 的验证结论与证据`,
          n,
        );
      } else if (!lineHasConclusion(line)) {
        warn(
          'test',
          '04-test.md',
          `AC-${padAc(n)} 所在行没有明确结论（通过/失败/阻塞/跳过）`,
          `在 04-test.md AC-${padAc(n)} 所在行补明确结论词（通过/失败/阻塞/跳过）`,
          n,
        );
      }
    }
  }
}

// deploy：05 必须存在（任何 deploy 状态都不豁免）；标签按 deploy 是否显式 skipped 分两套
const RELEASE_LABELS: Array<[RegExp, string, string]> = [
  [/回滚/, '回滚', '补回滚方式（命令/目标版本/步骤）'],
  [/备份/, '备份', '补备份范围与位置（或写「不适用」）'],
  [/冒烟/, '冒烟', '补冒烟检查项与结果（或写「不适用」）'],
  [/不兼容变更/, '不兼容变更', '补不兼容变更（旧 → 新）或写「无」'],
  [/digest/i, '镜像 digest', '补镜像 digest 记录（或写「不适用」）'],
];

const SKIP_FAIL_LABELS: Array<[RegExp, string, string]> = [
  [
    /跳过|不发布|未部署|skipped/i,
    '跳过原因',
    '写明跳过原因（含「跳过/不发布/未部署/skipped」字样）',
  ],
  [/回滚/, '回滚', '补回滚方式（命令/目标版本/步骤）'],
  [/不兼容变更/, '不兼容变更', '补不兼容变更（旧 → 新）或写「无」'],
];

const SKIP_WARN_LABELS: Array<[RegExp, string, string]> = [
  [/备份/, '备份', '补备份范围与位置（或写「不适用」）'],
  [/冒烟/, '冒烟', '补冒烟检查项与结果（或写「不适用」）'],
  [/digest/i, '镜像 digest', '补镜像 digest 记录（或写「不适用」）'],
];

function applyLabels(labels: Array<[RegExp, string, string]>, level: string, text: string): void {
  for (const [re, label, fix] of labels) {
    if (!re.test(text))
      add(level, 'deploy', '05-deploy.md', `缺少「${label}」相关内容`, `在 05-deploy.md ${fix}`);
  }
}

if (checkDeploy) {
  if (!deploy) {
    fail(
      'deploy',
      '05-deploy.md',
      '缺少部署产物',
      '补 05-deploy.md；部署跳过也要写跳过原因、回滚与不兼容变更',
    );
  } else if (stageSkipped('deploy')) {
    applyLabels(SKIP_FAIL_LABELS, 'FAIL', deploy);
    applyLabels(SKIP_WARN_LABELS, 'WARN', deploy);
  } else {
    applyLabels(RELEASE_LABELS, 'FAIL', deploy);
  }
}

// 输出
const fails = findings.filter((f) => f.level === 'FAIL');
const warns = findings.filter((f) => f.level === 'WARN');

if (json) {
  console.log(
    JSON.stringify(
      { task, stage, strict, fails: fails.length, warns: warns.length, findings },
      null,
      2,
    ),
  );
} else {
  console.log(`[check-pipeline] task=${task} stage=${stage} strict=${strict}`);
  if (findings.length === 0) console.log('  [OK] 产物衔接检查通过');
  for (const f of findings) {
    const acLabel = f.ac === null ? '' : ` AC-${padAc(f.ac)}`;
    console.log(
      `  [${f.level}] stage=${f.stage}${acLabel} ${f.file}: ${f.message}｜修复：${f.fix}`,
    );
  }
  console.log(
    `  结果: ${fails.length} FAIL / ${warns.length} WARN${strict ? '（strict）' : '（WARN 模式，不阻断）'}`,
  );
}

process.exit(strict && fails.length > 0 ? 1 : 0);
