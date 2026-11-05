#!/usr/bin/env node
// PostToolUse(Agent/Task) hook：把角色子代理的运行记录到当前流水线任务。
// 只记录前台运行、且对应阶段处于 running 的 Agent；出错不影响主流程。
import fs from 'node:fs';
import path from 'node:path';

function log(msg) {
  try {
    const dir = pipelineDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'hook.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch { /* ignore */ }
}
function pipelineDir() {
  return process.env.FEISHU_PIPELINE_DIR || path.join(process.cwd(), '.claude', 'pipeline');
}
function readStdin() {
  return new Promise(resolve => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { s += d; });
    process.stdin.on('end', () => resolve(s));
    process.stdin.on('error', () => resolve(s));
  });
}
function atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

const ROLES = new Set(['product', 'ui', 'dev', 'test', 'deploy']);

(async () => {
  try {
    const raw = await readStdin();
    if (!raw.trim()) return;
    const input = JSON.parse(raw);
    const tool = input.tool_name || input.toolName || '';
    if (tool !== 'Agent' && tool !== 'Task') return;
    let ti = input.tool_input || input.toolInput || {};
    if (typeof ti === 'string') {
      try { ti = JSON.parse(ti); } catch { return; }
    }
    const role = ti.subagent_type || ti.subagentType || '';
    if (!ROLES.has(role)) return;
    if (ti.run_in_background === true || ti.runInBackground === true) {
      log(`skip background agent role=${role}`);
      return;
    }
    const dir = pipelineDir();
    let task = '';
    try { task = fs.readFileSync(path.join(dir, 'current'), 'utf8').trim(); } catch { return; }
    if (!task) return;
    const stateFile = path.join(dir, task, 'state.json');
    let state;
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (e) {
      log(`read state failed task=${task}: ${e.message}`);
      return;
    }
    const st = state.stages?.[role];
    if (!st || st.status !== 'running') {
      log(`ignore agent role=${role} task=${task} stage=${st?.status || 'missing'}`);
      return;
    }
    const at = new Date().toISOString();
    const atMs = Date.now();
    state.agent_runs = state.agent_runs || [];
    state.agent_runs.push({
      role,
      at,
      at_ms: atMs,
      tool,
      tool_use_id: input.tool_use_id || input.toolUseId || '',
      description: String(ti.description || '').slice(0, 200),
      prompt_excerpt: String(ti.prompt || '').slice(0, 500),
    });
    st.agent_runs = (st.agent_runs || 0) + 1;
    st.last_agent_at = at;
    atomicWrite(stateFile, JSON.stringify(state, null, 2) + '\n');
    log(`recorded agent role=${role} task=${task}`);
  } catch (e) {
    log(`error: ${e.message}`);
  }
  process.exit(0);
})();
