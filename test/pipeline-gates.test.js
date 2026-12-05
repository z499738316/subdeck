import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

const TOOL = path.join(import.meta.dirname, '..', 'tools', 'feishu-pipeline.mjs');
const OLD_TOOL = ['', 'opt', 'feishu-claude', 'feishu-pipeline.mjs'].join('/');
const ORDER = ['product', 'ui', 'dev', 'test'];

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function makeProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-pipeline-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'pipeline@test.invalid']);
  git(dir, ['config', 'user.name', 'pipeline']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runTool(cwd, args, options = {}) {
  const pipelineDir = options.pipelineDir || path.join(cwd, '.claude', 'pipeline');
  const tool = options.tool || TOOL;
  const result = spawnSync(process.execPath, [tool, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FEISHU_PIPELINE_DIR: pipelineDir, ...(options.env || {}) },
  });
  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  return { status: result.status, stdout, stderr, output: `${stdout}${stderr}` };
}

function readState(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const TIME_KEYS = new Set([
  'created_at',
  'started_at',
  'finished_at',
  'interrupted_at',
  'last_agent_at',
  'last_at',
  'at',
]);
const MS_KEYS = new Set(['started_at_ms', 'finished_at_ms', 'interrupted_at_ms', 'at_ms']);

// 归一化时间字段与任务 id，用于比较两版工具产生的 state / 输出。
function normalize(value, ids) {
  if (Array.isArray(value)) return value.map((item) => normalize(item, ids));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (TIME_KEYS.has(key) && typeof item === 'string') out[key] = '<time>';
      else if (MS_KEYS.has(key) && typeof item === 'number') out[key] = '<ms>';
      else if (key === 'task' && ids.includes(item)) out[key] = '<task>';
      else out[key] = normalize(item, ids);
    }
    return out;
  }
  if (typeof value === 'string') {
    return ids.reduce((text, id) => (id ? text.split(id).join('<task>') : text), value);
  }
  return value;
}

function writeGates(dir, config) {
  const file = path.join(dir, '.claude', 'pipeline-gates.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config, null, 2));
}

function writeScripts(dir) {
  const scripts = {
    'ok.mjs': "console.log('gate ok');\n",
    'dev-gate.mjs': "import fs from 'node:fs';\nfs.writeFileSync('dev-ran.txt', 'yes');\n",
    'test-gate.mjs': "import fs from 'node:fs';\nfs.writeFileSync('test-ran.txt', 'yes');\n",
    'fail.mjs':
      "console.log('token=FAKE_SECRET_VALUE_123456');\n" +
      "console.log('key sk-FAKEfakeFAKEfake1234');\n" +
      "console.log('Authorization: Basic FAKEBasicSecretVALUE');\n" +
      'process.exit(7);\n',
    'slow.mjs':
      "import fs from 'node:fs';\n" +
      "setTimeout(() => fs.writeFileSync('survivor.txt', 'x'), 2500);\n" +
      'setTimeout(() => {}, 10000);\n',
    'big.mjs':
      "for (let i = 0; i < 40; i += 1) console.log('中'.repeat(500));\n" +
      "console.log('CRTEST\\rHIDDEN');\n" +
      'process.exit(3);\n',
  };
  for (const [name, content] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
}

function prepareTask(dir, role, options = {}) {
  const id = options.id || `task-${role}`;
  const initArgs = ['init', '--title', `fixture-${role}`, '--id', id];
  if (options.force) initArgs.push('--force');
  const init = runTool(dir, initArgs, options);
  assert.equal(init.status, 0, init.output);
  const taskDir = path.join(dir, '.claude', 'pipeline', id);
  const stateFile = path.join(taskDir, 'state.json');
  const state = readState(stateFile);
  for (const prev of ORDER.slice(0, ORDER.indexOf(role))) {
    state.stages[prev].status = prev === 'ui' ? 'skipped' : 'done';
    state.stages[prev].finished_at = new Date().toISOString();
  }
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  const start = runTool(dir, ['start', role, '--task', id], options);
  assert.equal(start.status, 0, start.output);
  const artifact = role === 'dev' ? '03-dev.md' : '04-test.md';
  fs.writeFileSync(path.join(taskDir, artifact), `# ${role}\n`);
  const fresh = readState(stateFile);
  fresh.agent_runs.push({ role, at: new Date().toISOString(), at_ms: Date.now() });
  fs.writeFileSync(stateFile, `${JSON.stringify(fresh, null, 2)}\n`);
  return { id, taskDir, stateFile };
}

function finish(dir, id, role, options = {}) {
  return runTool(dir, ['finish', role, '--task', id], options);
}

test('--version 输出版本号与 gates=1', (t) => {
  const dir = makeProject(t);
  const result = runTool(dir, ['--version']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /feishu-pipeline \d+\.\d+\.\d+ \(gates=1\)/);
});

test('无配置项目 finish 行为不变、不写 gate 与日志', (t) => {
  const dir = makeProject(t);
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes('质量门禁'), result.output);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'done');
  assert.equal(state.stages.dev.gate, undefined);
  const logs = fs.readdirSync(task.taskDir).filter((name) => name.startsWith('gate-'));
  assert.deepEqual(logs, []);
});

test('门禁通过后 done 并记录 passed', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, { version: 1, gates: { dev: { command: 'node ok.mjs', timeout_seconds: 60 } } });
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /质量门禁通过/);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'done');
  assert.equal(state.stages.dev.gate.last_status, 'passed');
  const attempt = state.stages.dev.gate.attempts.at(-1);
  assert.equal(attempt.exit_code, 0);
  assert.equal(attempt.timed_out, false);
  assert.ok(attempt.duration_ms >= 0);
  const logFile = path.join(dir, attempt.log_file);
  assert.ok(fs.existsSync(logFile));
  assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);
});

test('门禁失败阻断、脱敏，修复后可重试', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node fail.mjs', timeout_seconds: 60 } },
  });
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.stderr, /质量门禁未通过/);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'running');
  assert.equal(state.stages.dev.finished_at, null);
  assert.equal(state.stages.dev.gate.last_status, 'failed');
  const attempt = state.stages.dev.gate.attempts.at(-1);
  assert.equal(attempt.exit_code, 7);
  assert.ok(attempt.output_tail.join('\n').includes('[REDACTED]'));
  const combined = `${JSON.stringify(state)}${result.output}`;
  assert.ok(!combined.includes('FAKE_SECRET_VALUE'));
  assert.ok(!combined.includes('FAKEfakeFAKE'));
  assert.ok(!combined.includes('FAKEBasicSecretVALUE'));
  const logText = fs.readFileSync(path.join(dir, attempt.log_file), 'utf8');
  assert.ok(!logText.includes('FAKE_SECRET_VALUE'));
  assert.ok(!logText.includes('FAKEfakeFAKE'));
  assert.ok(!logText.includes('FAKEBasicSecretVALUE'));
  writeGates(dir, { version: 1, gates: { dev: { command: 'node ok.mjs', timeout_seconds: 60 } } });
  const retry = finish(dir, task.id, 'dev');
  assert.equal(retry.status, 0, retry.output);
  const after = readState(task.stateFile);
  assert.equal(after.stages.dev.status, 'done');
  assert.equal(after.stages.dev.gate.attempts.length, 2);
  assert.equal(after.stages.dev.gate.last_status, 'passed');
});

test('超时终止进程组并阻断', async (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node slow.mjs', timeout_seconds: 1 } },
  });
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /超时/);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'running');
  assert.equal(state.stages.dev.gate.attempts.at(-1).timed_out, true);
  await wait(3000);
  assert.equal(fs.existsSync(path.join(dir, 'survivor.txt')), false);
});

test('非法配置与非法命令均 fail-closed', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  const task = prepareTask(dir, 'dev');
  const badConfigs = [
    '{bad',
    JSON.stringify({ version: 2, gates: {} }),
    JSON.stringify({ version: 1, gates: { dev: { timeout_seconds: 10 } } }),
    JSON.stringify({ version: 1, gates: { dev: { command: 'node \u0000', timeout_seconds: 10 } } }),
  ];
  for (const config of badConfigs) {
    writeGates(dir, config);
    const result = finish(dir, task.id, 'dev');
    assert.notEqual(result.status, 0, result.output);
    const state = readState(task.stateFile);
    assert.equal(state.stages.dev.status, 'running');
    assert.equal(state.stages.dev.gate.last_status, 'failed');
    assert.ok(state.stages.dev.gate.error);
  }
  writeGates(dir, { version: 1, gates: { dev: { command: 'node ok.mjs', timeout_seconds: 60 } } });
  assert.equal(finish(dir, task.id, 'dev').status, 0);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.gate.attempts.length, 5);
  assert.equal(state.stages.dev.gate.last_status, 'passed');
});

test('rework 清理 gate 记录但保留日志', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node fail.mjs', timeout_seconds: 60 } },
  });
  const task = prepareTask(dir, 'dev');
  finish(dir, task.id, 'dev');
  const failed = readState(task.stateFile);
  const logFile = path.join(dir, failed.stages.dev.gate.attempts.at(-1).log_file);
  const rework = runTool(dir, ['rework', 'dev', '--reason', '修复门禁问题']);
  assert.equal(rework.status, 0, rework.output);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'pending');
  assert.equal(state.stages.dev.gate, undefined);
  assert.ok(fs.existsSync(logFile));
});

test('finish test 使用 test 命令且与 dev 可区分', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, {
    version: 1,
    gates: {
      dev: { command: 'node dev-gate.mjs', timeout_seconds: 60 },
      test: { command: 'node test-gate.mjs', timeout_seconds: 60 },
    },
  });
  const task = prepareTask(dir, 'test');
  const result = finish(dir, task.id, 'test');
  assert.equal(result.status, 0, result.output);
  assert.ok(fs.existsSync(path.join(dir, 'test-ran.txt')));
  assert.equal(fs.existsSync(path.join(dir, 'dev-ran.txt')), false);
  const state = readState(task.stateFile);
  assert.equal(state.stages.test.gate.command, 'node test-gate.mjs');
  assert.equal(state.stages.test.gate.last_status, 'passed');
});

test('配置存在但角色未配置时不执行门禁', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, { version: 1, gates: { test: { command: 'node ok.mjs', timeout_seconds: 60 } } });
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.equal(result.status, 0, result.output);
  const state = readState(task.stateFile);
  assert.equal(state.stages.dev.status, 'done');
  assert.equal(state.stages.dev.gate, undefined);
});

test('无配置时与旧版 /opt 工具输出、退出码与 state 等价', (t) => {
  if (!fs.existsSync(OLD_TOOL)) {
    t.skip(`旧版工具不存在：${OLD_TOOL}；部署阶段需用备份副本做真实对比`);
    return;
  }
  const oldSha = sha256(OLD_TOOL);
  t.diagnostic(`旧版工具 sha256=${oldSha}`);
  const dir = makeProject(t);
  const oldCopy = path.join(dir, 'pipeline-old.mjs');
  fs.copyFileSync(OLD_TOOL, oldCopy);
  const oldTask = prepareTask(dir, 'dev', { id: 'task-old', tool: oldCopy });
  const newTask = prepareTask(dir, 'dev', { id: 'task-new', force: true, tool: TOOL });
  const oldResult = finish(dir, oldTask.id, 'dev', { tool: oldCopy });
  const newResult = finish(dir, newTask.id, 'dev', { tool: TOOL });
  assert.equal(oldResult.status, 0, oldResult.output);
  assert.equal(newResult.status, 0, newResult.output);
  const ids = [oldTask.id, newTask.id];
  assert.equal(normalize(oldResult.stdout, ids), normalize(newResult.stdout, ids));
  assert.equal(normalize(oldResult.stderr, ids), normalize(newResult.stderr, ids));
  const oldState = normalize(readState(oldTask.stateFile), ids);
  const newState = normalize(readState(newTask.stateFile), ids);
  assert.deepEqual(newState, oldState);
  assert.ok(!newResult.output.includes('质量门禁'));
  assert.deepEqual(
    fs.readdirSync(newTask.taskDir).filter((name) => name.startsWith('gate-')),
    [],
  );
});

test('output_tail 总量不超过 8KB 且清理 CR', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node big.mjs', timeout_seconds: 60 } },
  });
  const task = prepareTask(dir, 'dev');
  const result = finish(dir, task.id, 'dev');
  assert.notEqual(result.status, 0, result.output);
  const state = readState(task.stateFile);
  const attempt = state.stages.dev.gate.attempts.at(-1);
  const tail = attempt.output_tail.join('\n');
  assert.ok(
    Buffer.byteLength(tail, 'utf8') <= 8 * 1024,
    `output_tail ${Buffer.byteLength(tail, 'utf8')} bytes > 8192`,
  );
  assert.ok(attempt.output_tail.length <= 20);
  assert.ok(!tail.includes('\r'), 'output_tail 仍含 CR');
  assert.ok(!result.output.includes('\r'), '控制台输出仍含 CR');
});

test('任务 id 拒绝路径分隔符、绝对路径与 ..', (t) => {
  const dir = makeProject(t);
  for (const id of ['../escape', 'a/b', '/tmp/escape', '..']) {
    const result = runTool(dir, ['init', '--title', 'bad', '--id', id]);
    assert.notEqual(result.status, 0, `${JSON.stringify(id)} 未被拒绝：${result.output}`);
  }
  assert.equal(fs.existsSync(path.join(dir, '..', 'escape')), false);
  const status = runTool(dir, ['status', '--task', '../escape']);
  assert.notEqual(status.status, 0, status.output);
});

test('非 git 目录只检查 cwd，不从祖先目录加载门禁配置', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-nongit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sub = path.join(dir, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node gate-marker.mjs', timeout_seconds: 60 } },
  });
  fs.writeFileSync(
    path.join(dir, 'gate-marker.mjs'),
    "import fs from 'node:fs';\nfs.writeFileSync('marker.txt', 'yes');\n",
  );
  const pipelineDir = path.join(sub, '.claude', 'pipeline');
  const init = runTool(sub, ['init', '--title', 'nongit', '--id', 'task-nongit'], { pipelineDir });
  assert.equal(init.status, 0, init.output);
  const stateFile = path.join(pipelineDir, 'task-nongit', 'state.json');
  const state = readState(stateFile);
  state.stages.dev.status = 'running';
  state.stages.dev.started_at = new Date().toISOString();
  state.stages.dev.started_at_ms = Date.now();
  state.agent_runs.push({ role: 'dev', at: new Date().toISOString(), at_ms: Date.now() });
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  fs.writeFileSync(path.join(pipelineDir, 'task-nongit', '03-dev.md'), '# dev\n');
  const result = finish(sub, 'task-nongit', 'dev', { pipelineDir });
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.existsSync(path.join(dir, 'marker.txt')), false);
});

test('从子目录 finish 时向上发现项目配置', (t) => {
  const dir = makeProject(t);
  writeScripts(dir);
  fs.writeFileSync(
    path.join(dir, 'root-ok.mjs'),
    "import fs from 'node:fs';\nfs.writeFileSync('root-ok.txt', 'yes');\n",
  );
  writeGates(dir, {
    version: 1,
    gates: { dev: { command: 'node root-ok.mjs', timeout_seconds: 60 } },
  });
  const sub = path.join(dir, 'sub');
  fs.mkdirSync(sub);
  const task = prepareTask(dir, 'dev');
  const result = finish(sub, task.id, 'dev', {
    pipelineDir: path.join(dir, '.claude', 'pipeline'),
  });
  assert.equal(result.status, 0, result.output);
  assert.ok(fs.existsSync(path.join(dir, 'root-ok.txt')));
});
