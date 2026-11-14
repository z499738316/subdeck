#!/usr/bin/env node
// 流水线产物衔接检查：01 AC → 03 实现覆盖 → 04 测试结论 → 05 发布记录。
//
// 用法：
//   node scripts/check-pipeline-artifacts.mjs [--stage dev|test|deploy|all] [--task <id>] [--strict] [--json]
//
// 默认任务取 .claude/pipeline/current 的内容；默认阶段 all、WARN 模式（退出码 0）。
// --strict 时存在 FAIL 才退出 1；WARN 始终不影响退出码。
// 检查只读，不修改任何产物。

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pipelineDir = path.join(root, '.claude', 'pipeline');
const argv = process.argv.slice(2);

function flag(name, fallback = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}

const stage = flag('--stage', 'all');
const taskArg = flag('--task');
const strict = argv.includes('--strict');
const json = argv.includes('--json');
const validStages = new Set(['dev', 'test', 'deploy', 'all']);

if (!validStages.has(stage)) {
  console.error(`[check-pipeline] 无效 --stage: ${stage}（可选 dev/test/deploy/all）`);
  process.exit(2);
}

function resolveTask() {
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

function read(name) {
  const file = path.join(taskDir, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function readState() {
  const file = path.join(taskDir, 'state.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function acNumbers(text) {
  const set = new Set();
  if (!text) return set;
  for (const m of text.matchAll(/AC[-_ ]?0*(\d{1,3})(?!\d)/gi)) set.add(Number(m[1]));
  return set;
}

function acPattern(n) {
  return new RegExp(`AC[-_ ]?0*${n}(?!\\d)`, 'i');
}

const conclusions = ['通过', '失败', '阻塞', '跳过', '不通过', 'PASS', 'FAIL', 'BLOCKED', 'SKIP'];

function lineHasConclusion(line) {
  const lower = line.toLowerCase();
  return conclusions.some((w) => lower.includes(w.toLowerCase()));
}

function findAcLine(text, n) {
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

const findings = [];
function add(level, file, message) {
  findings.push({ level, file, message });
}

const state = readState();
function stageStatus(name) {
  return state?.stages?.[name]?.status || 'unknown';
}

function stageSkipped(name) {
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

// 01：必须有 AC 编号（没有编号则无法做下游映射，只警告）
if (!req) {
  add('FAIL', '01-requirements.md', '缺少需求产物');
} else if (acs.size === 0) {
  add('WARN', '01-requirements.md', '没有 AC-NN 编号，跳过 AC 映射检查（建议按模板补编号）');
}

// 02：UI 阶段存在时产物应存在（skipped 不要求）
if (!stageSkipped('ui') && stageStatus('ui') !== 'pending' && !read('02-ui.md')) {
  add('WARN', '02-ui.md', 'UI 阶段非 skipped 但缺少产物');
}

// dev：03 必须存在，且逐条 AC 有提及
if (checkDev) {
  if (!dev) {
    add('FAIL', '03-dev.md', '缺少研发产物');
  } else if (acs.size > 0) {
    const missing = [...acs].filter((n) => !acPattern(n).test(dev));
    for (const n of missing)
      add('WARN', `03-dev.md`, `AC-${String(n).padStart(2, '0')} 未在研发产物中提及`);
    const table = /##\s*2\.\s*AC 覆盖对照/i.test(dev);
    if (!table) add('WARN', '03-dev.md', '缺少「AC 覆盖对照」章节');
  }
}

// test：04 必须存在，每条 AC 有结论
if (checkTest) {
  if (!test) {
    add('FAIL', '04-test.md', '缺少测试产物');
  } else if (acs.size > 0) {
    for (const n of acs) {
      const line = findAcLine(test, n);
      if (!line) {
        add('WARN', '04-test.md', `AC-${String(n).padStart(2, '0')} 未在测试结论中提及`);
      } else if (!lineHasConclusion(line)) {
        add(
          'WARN',
          '04-test.md',
          `AC-${String(n).padStart(2, '0')} 所在行没有明确结论（通过/失败/阻塞/跳过）`,
        );
      }
    }
  }
}

// deploy：05 必须存在，且包含关键章节
if (checkDeploy) {
  if (!deploy) {
    add('FAIL', '05-deploy.md', '缺少部署产物');
  } else {
    const required = [
      [/回滚/, '回滚'],
      [/备份/, '备份'],
      [/冒烟/, '冒烟'],
      [/不兼容变更/, '不兼容变更'],
      [/digest/i, '镜像 digest'],
    ];
    for (const [re, label] of required) {
      if (!re.test(deploy)) add('WARN', '05-deploy.md', `缺少「${label}」相关内容`);
    }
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
  for (const f of findings) console.log(`  [${f.level}] ${f.file}: ${f.message}`);
  console.log(
    `  结果: ${fails.length} FAIL / ${warns.length} WARN${strict ? '（strict）' : '（WARN 模式，不阻断）'}`,
  );
}

process.exit(strict && fails.length > 0 ? 1 : 0);
