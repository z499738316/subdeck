#!/usr/bin/env node
// Sub-Deck 流水线状态机：任务目录、阶段产物、Agent 运行记录与门禁。
// 用法:
//   feishu-pipeline init --title "标题" [--request "需求原文"] [--request-file 文件]
//   feishu-pipeline check-request [--task <id>]
//   feishu-pipeline start <角色> [--task <id>]
//   feishu-pipeline finish <角色> [--task <id>]
//   feishu-pipeline interrupt <角色> --reason "原因" [--task <id>]
//   feishu-pipeline interrupt --running --reason "原因" [--task <id>]
//   feishu-pipeline skip <角色> --reason "原因" [--task <id>]
//   feishu-pipeline rework <角色> --reason "原因" [--from <角色>] [--category 分类] [--task <id>]
//   feishu-pipeline reject --from ui|dev --to product|ui --reason "原因" [--task <id>]
//   feishu-pipeline reject --cancel [--task <id>]
//   feishu-pipeline decide --by assistant|user --decision "裁决" [--rework 角色] [--task <id>]
//   feishu-pipeline check <角色> [--task <id>]
//   feishu-pipeline status [--task <id>]
//   feishu-pipeline close [--task <id>]
//   feishu-pipeline list
//   feishu-pipeline metrics [--last N] [--json]   # Lead Time / 返工 / 阶段耗时统计
// 完整通道 start dev/test 会打印 prep 并行硬提醒；finish dev 会按任务 base commit 检查风险升级。
// 项目根存在 .claude/pipeline-gates.json 时，finish dev/test 在原有校验后执行质量门禁；
// 无配置项目行为完全不变。详见下方“质量门禁（opt-in）”说明。
// 环境变量: FEISHU_PIPELINE_DIR（默认 <cwd>/.claude/pipeline）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
type J = Record<string, unknown>;
type Ns = string | null;
type StageDef = { role: string; artifact: string; label: string; skippable: boolean };
type Rejection = J & { from?: Ns; to?: Ns; reason?: Ns; at?: string };
type Decision = J & { by?: string; decision?: string; at?: string };
type Rework = J & { role?: string; from?: Ns; reason?: string; category?: string };
type GateState = J & { command: Ns; last_status: Ns; last_at: Ns; attempts: J[] };
type StageCore = { status: string; started_at?: Ns; started_at_ms?: number | null };
type StageFlags = { agent_runs?: number };
type StageState = J & StageCore & StageFlags & StageText;
type StageText = { reason?: Ns; interrupt_reason?: Ns; gate?: GateState };
type StateIds = { task: string; title: string; created_at: string; base_commit: string };
type StateMid = { status: string; stages: Record<string, StageState> };
type StateAgents = { agent_runs: Array<{ role?: string; at?: string; at_ms?: number }> };
type StateRejections = { rejections: Rejection[]; pending_rejection: Rejection | null };
type StateDecisions = { decisions: Decision[]; rework?: Rework[] };
type StateA = J & StateIds & StateMid;
type State = StateA & StateAgents & StateRejections & StateDecisions;
type CliKey1 = 'task' | 'title' | 'request' | 'requestFile' | 'reason' | 'from';
type CliKey2 = 'category' | 'to' | 'by' | 'decision' | 'next' | 'reworkRole';
type CliKey3 = 'startedAfter' | 'startedBefore' | 'id';
type CB = { _: string[]; last?: number };
type CF = { cancel?: boolean; running?: boolean; force?: boolean; json?: boolean };
type CliFlags = CB & CF;
type Args = CliFlags & { [K in CliKey1 | CliKey2 | CliKey3]?: string };
type GE = { command: string; timeoutSeconds: number };
type ConfigResult = { error?: string; gates?: Record<string, GE>; dir?: string; file?: string };
type RunCore = { exitCode: number | null; timedOut: boolean; durationMs: number };
type RE = { signal?: string; spawnError?: Error; outputTail: string[]; logError?: Ns };
type RunResult = RunCore & RE;
type ExecCore = { status: string; command: Ns; exitCode: number | null; timedOut: boolean };
type ExecTail = { logRel: Ns; outputTail: string[]; error: Ns };
type ExecResult = ExecCore & ExecTail & { durationMs: number };
type GateCommandFields = { command: string; cwd: string; timeoutSeconds: number };
type GateCommandInput = GateCommandFields & { env: NodeJS.ProcessEnv; logFile: string };
type ResetOptions = { from?: string | null; reason?: string; category?: string | null };
type RiskCounts = { files: number; added: number; deleted: number };
type RiskScope = RiskCounts & { highRisk: string[]; all: string[] };
const PIPELINE_DIR =
  process.env.FEISHU_PIPELINE_DIR || path.join(process.cwd(), '.claude', 'pipeline');
const ALIASES: Record<string, string> = {
  助理: 'assistant',
  assistant: 'assistant',
  产品: 'product',
  product: 'product',
  ui: 'ui',
  UI: 'ui',
  设计: 'ui',
  研发: 'dev',
  开发: 'dev',
  dev: 'dev',
  测试: 'test',
  test: 'test',
  部署: 'deploy',
  deploy: 'deploy',
};
const STAGES: StageDef[] = [
  { role: 'product', artifact: '01-requirements.md', label: '需求与验收标准', skippable: false },
  { role: 'ui', artifact: '02-ui.md', label: '界面/交互方案', skippable: true },
  { role: 'dev', artifact: '03-dev.md', label: '实现与自测摘要', skippable: true },
  { role: 'test', artifact: '04-test.md', label: '测试结论', skippable: false },
  { role: 'deploy', artifact: '05-deploy.md', label: '部署与冒烟记录', skippable: true },
];
const ROLE_LABEL: Record<string, string> = {
  assistant: '助理',
  product: '产品',
  ui: 'UI',
  dev: '研发',
  test: '测试',
  deploy: '部署',
  user: '用户',
};
// 打回路线不写死：任何下游角色都可以打回任意一个已完成的上游阶段。
// 测试实现失败仍优先走“测试失败 -> rework dev”；只有上游产物本身有问题才用 reject。
function rejectTargetsFor(role: string): string[] {
  const idx = STAGES.findIndex((s) => s.role === role);
  if (idx <= 0) return [];
  return STAGES.slice(0, idx).map((s) => s.role);
}
// 同一上游目标最多被打回几次；超过后必须由助理/用户裁决。
const MAX_REJECTIONS_PER_TARGET = Number(process.env.FEISHU_MAX_REJECTIONS || 2);
function now(): string {
  return new Date().toISOString();
}
function nowMs(): number {
  return Date.now();
}
function normalizeRole(r: unknown): string {
  const text = String(r);
  return ALIASES[text] || ALIASES[String(r || '').toLowerCase()] || '';
}
function fail(msg: string, code = 1): never {
  console.error(msg);
  process.exit(code);
}
function stageOf(role: string): StageDef | undefined {
  return STAGES.find((s) => s.role === role);
}
// task 来自 --task 或 current；只允许单层目录名，拒绝空值、. / ..、路径分隔符、绝对路径与控制字符。
function assertSafeTaskId(task: unknown): string {
  const id = String(task ?? '');
  if (!id) fail('任务 id 不能为空');
  if (id === '.' || id === '..') fail(`非法任务 id：${id}`);
  if (id.includes('/') || id.includes('\\') || id.includes('\0')) fail(`非法任务 id：${id}`);
  // eslint-disable-next-line no-control-regex -- 必须拒绝 C0 控制字符
  if (/[\u0000-\u001f]/.test(id)) fail(`非法任务 id（含控制字符）：${JSON.stringify(id)}`);
  if (path.isAbsolute(id)) fail(`非法任务 id（绝对路径）：${id}`);
  const base = path.resolve(PIPELINE_DIR);
  const resolved = path.resolve(base, id);
  if (resolved !== path.join(base, id) || path.dirname(resolved) !== base) {
    fail(`非法任务 id（越出流水线目录）：${id}`);
  }
  return id;
}
function taskDir(task: unknown): string {
  return path.join(PIPELINE_DIR, assertSafeTaskId(task));
}
function statePath(task: unknown): string {
  return path.join(taskDir(task), 'state.json');
}
function artifactPath(task: string, role: string): string {
  const def = stageOf(role) ?? fail(`未知角色：${role}`);
  return path.join(taskDir(task), def.artifact);
}
function currentPath(): string {
  return path.join(PIPELINE_DIR, 'current');
}
function readCurrent(): string {
  try {
    return fs.readFileSync(currentPath(), 'utf8').trim() || '';
  } catch {
    return '';
  }
}
function readState(task: string): State {
  try {
    return JSON.parse(fs.readFileSync(statePath(task), 'utf8'));
  } catch (e) {
    fail(`读取任务状态失败：${task}（${e instanceof Error ? e.message : String(e)}）`);
  }
}
function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function writeState(task: string, state: State): void {
  atomicWrite(statePath(task), JSON.stringify(state, null, 2) + '\n');
}
// ---------------------------------------------------------------------------
// 质量门禁（opt-in）
//
// 项目根（cwd 向上到 git 根之间最近的一层）存在 .claude/pipeline-gates.json 时，
// finish dev/test 在原有校验通过后、写 done 前执行配置的命令；失败保持 running。
// 无配置、角色未配置：不读日志、不写 state、不改变 stdout / 退出码。
// schema（version 1）：
//   { "version": 1,
//     "gates": {
//       "dev":  { "command": "npm run gate:dev",  "timeout_seconds": 600 },
//       "test": { "command": "npm run gate:test", "timeout_seconds": 2400 } } }
// 配置非法、超时、启动/日志错误一律 fail-closed；不提供 --skip-gates 或环境变量绕过。
// state 只记录 gate.command / last_status / last_at / attempts；attempts 保留最近 10 次。
// ---------------------------------------------------------------------------
const TOOL_VERSION = '1.1.0';
const GATE_CONFIG_REL = path.join('.claude', 'pipeline-gates.json');
const GATE_ROLES = ['dev', 'test'];
const GATE_LOG_MAX_BYTES = 256 * 1024;
const GATE_LOG_MAX_LINES = 200;
const GATE_TAIL_LINES = 20;
const GATE_LINE_MAX_CHARS = 500;
// state.output_tail 的总量上限（按 UTF-8 字节计），避免 state.json 膨胀。
const GATE_TAIL_MAX_BYTES = 8 * 1024;
const GATE_ATTEMPT_KEEP = 10;
// 先匹配通用 key=value / key: value，再兜底常见令牌前缀与 URL 查询参数。
const GATE_SECRET_RULES: Array<[RegExp, string]> = [
  // Authorization / Cookie 的值可能带空格（如 Basic base64），整行脱敏，避免只截掉第一个词。
  [/\b((?:proxy-)?authorization|cookie)\s*[:=]\s*[^\n]*/gi, '$1: [REDACTED]'],
  [
    /\b(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|cookie)["']?(\s*[:=]\s*)(["']?)[^\s"',;}\]&]+/gi,
    '$1$2$3[REDACTED]',
  ],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]'],
  [/\bghp_[A-Za-z0-9]{20,}/g, 'ghp_[REDACTED]'],
  [/\b(github_pat_|pat_)[A-Za-z0-9_]{20,}/g, '$1[REDACTED]'],
  [/([?&](?:token|key|secret|access_token|api_key)=)[^&\s]+/gi, '$1[REDACTED]'],
];
function findGitRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function findGateConfig(cwd: string): string | null {
  const start = path.resolve(cwd);
  const root = findGitRoot(start);
  // 非 git 仓库没有可信项目根，只检查 cwd，避免从 /tmp 等无关祖先目录误加载并执行配置。
  if (!root) {
    const candidate = path.join(start, GATE_CONFIG_REL);
    return fs.existsSync(candidate) ? candidate : null;
  }
  let dir = start;
  for (;;) {
    const candidate = path.join(dir, GATE_CONFIG_REL);
    if (fs.existsSync(candidate)) return candidate;
    if (dir === root) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function readGateConfig(file: string): ConfigResult {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { error: `${file}：无法读取配置（${e instanceof Error ? e.message : String(e)}）` };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { error: `${file}：JSON 非法（${e instanceof Error ? e.message : String(e)}）` };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: `${file}：配置必须是 JSON 对象` };
  }
  if (data.version !== 1) {
    return { error: `${file}：不支持的 version（${JSON.stringify(data.version)}），只支持 1` };
  }
  if (!data.gates || typeof data.gates !== 'object' || Array.isArray(data.gates)) {
    return { error: `${file}：缺少 gates 对象` };
  }
  const gates: Record<string, GE> = {};
  for (const role of GATE_ROLES) {
    const raw = data.gates[role];
    if (raw === undefined) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: `${file}：gates.${role} 必须是对象` };
    }
    if (typeof raw.command !== 'string' || !raw.command.trim()) {
      return { error: `${file}：gates.${role}.command 必须是非空字符串` };
    }
    if (raw.command.includes('\0')) {
      return { error: `${file}：gates.${role}.command 不能包含 NUL 字符` };
    }
    if (
      !Number.isInteger(raw.timeout_seconds) ||
      raw.timeout_seconds < 1 ||
      raw.timeout_seconds > 7200
    ) {
      return { error: `${file}：gates.${role}.timeout_seconds 必须是 1–7200 的整数` };
    }
    gates[role] = { command: raw.command, timeoutSeconds: raw.timeout_seconds };
  }
  // 命令在“项目的根目录”执行（`.claude/pipeline-gates.json` 的上一级），不是 .claude 目录。
  return { gates, dir: path.dirname(path.dirname(file)), file };
}
function stripAnsi(text: unknown): string {
  return (
    String(text || '')
      // eslint-disable-next-line no-control-regex -- ANSI 控制序列必须以控制字符匹配
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
      // eslint-disable-next-line no-control-regex -- 同上：CSI 序列以 ESC 开头
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // 清除 CR，避免输出用 \r 覆盖/伪装行
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '')
  );
}
function sanitizeGateText(text: unknown): string {
  let out = String(text || '');
  for (const [re, replacement] of GATE_SECRET_RULES) out = out.replace(re, replacement);
  return out;
}
function truncateLine(line: string, max: number): string {
  if (line.length <= max) return line;
  return `${line.slice(0, max)}…[truncated ${line.length - max} chars]`;
}
function tailLines(text: unknown, count: number): string[] {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-count);
}
function tailToBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  return buffer
    .subarray(buffer.length - maxBytes)
    .toString('utf8')
    .replace(/^�+/, '');
}
function truncateToBytesHead(text: string, maxBytes: number): string {
  const marker = '…[truncated]';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(marker, 'utf8'));
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > budget) break;
    bytes += size;
    end += char.length;
  }
  return `${text.slice(0, end)}${marker}`;
}
function capTailBytes(lines: string[], maxBytes: number): string[] {
  const out = [...lines];
  while (out.length > 1 && Buffer.byteLength(out.join('\n'), 'utf8') > maxBytes) out.shift();
  const joined = out.join('\n');
  if (Buffer.byteLength(joined, 'utf8') > maxBytes) return [truncateToBytesHead(joined, maxBytes)];
  return out;
}
function createTailBuffer(limit: number): { push(chunk: string): void; read(): string } {
  let text: string = '';
  return {
    push(chunk) {
      text += chunk;
      if (Buffer.byteLength(text, 'utf8') > limit) text = tailToBytes(text, limit);
    },
    read() {
      return text;
    },
  };
}
function killProcessGroup(child: ChildProcess | null | undefined): void {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* 进程组已退出 */
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* 进程已退出 */
  }
}
function writeGateLog(file: string, text: string): string | null {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${text}${text ? '\n' : ''}`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
function gateLogStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}
function runGateCommand(input: GateCommandInput): Promise<RunResult> {
  const { command, cwd, timeoutSeconds, env, logFile } = input;
  return new Promise((resolve) => {
    const startedMs = Date.now();
    const tail = createTailBuffer(GATE_LOG_MAX_BYTES);
    let timedOut = false;
    let spawnError: Error | null = null;
    let child: ChildProcess;
    try {
      child = spawn('sh', ['-c', command], {
        cwd,
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      const spawnError = e instanceof Error ? e : new Error(String(e));
      resolve({ exitCode: null, timedOut: false, spawnError, durationMs: 0, outputTail: [] });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutSeconds * 1000);
    child.stdout?.on('data', (chunk) => tail.push(chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => tail.push(chunk.toString('utf8')));
    child.on('error', (e) => {
      spawnError = e;
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) killProcessGroup(child);
      const raw = sanitizeGateText(stripAnsi(tail.read()));
      const logError = writeGateLog(logFile, tailLines(raw, GATE_LOG_MAX_LINES).join('\n'));
      const outputTail = capTailBytes(
        tailLines(raw, GATE_TAIL_LINES).map((line) => truncateLine(line, GATE_LINE_MAX_CHARS)),
        GATE_TAIL_MAX_BYTES,
      );
      resolve({
        exitCode: code,
        signal: signal ?? undefined,
        timedOut,
        spawnError: spawnError ?? undefined,
        durationMs: Date.now() - startedMs,
        outputTail,
        logError,
      });
    });
  });
}
async function executeGate(role: string, task: string, state: State): Promise<ExecResult | null> {
  if (!GATE_ROLES.includes(role)) return null;
  const configFile = findGateConfig(process.cwd());
  if (!configFile) return null;
  const parsed = readGateConfig(configFile);
  const logFile = path.resolve(PIPELINE_DIR, task, `gate-${role}-${gateLogStamp(new Date())}.log`);
  const logRel = path.relative(process.cwd(), logFile) || logFile;
  if (parsed.error) {
    return {
      status: 'failed',
      command: null,
      exitCode: null,
      timedOut: false,
      durationMs: 0,
      logRel: null,
      outputTail: [],
      error: parsed.error,
    };
  }
  const entry = parsed.gates?.[role];
  if (!entry) return null;
  const env = {
    ...process.env,
    GATE_BASE_REF: state.base_commit || '',
    FEISHU_PIPELINE_TASK: task,
    FEISHU_PIPELINE_DIR: PIPELINE_DIR,
    FEISHU_GATE_ROLE: role,
  };
  const run = await runGateCommand({
    command: entry.command,
    cwd: parsed.dir ?? process.cwd(),
    timeoutSeconds: entry.timeoutSeconds,
    env,
    logFile,
  });
  const error = run.spawnError
    ? `命令启动失败：${run.spawnError.message}`
    : run.logError
      ? `日志写入失败：${run.logError}`
      : null;
  const failed = Boolean(error) || run.timedOut || run.exitCode !== 0;
  return {
    status: failed ? 'failed' : 'passed',
    // command 也按统一规则脱敏后再打印/落盘，避免配置里内联的令牌泄露。
    command: sanitizeGateText(entry.command),
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    logRel,
    outputTail: run.outputTail,
    error,
  };
}
function recordGateAttempt(st: StageState, result: ExecResult): void {
  st.gate ??= { command: result.command, last_status: null, last_at: null, attempts: [] };
  st.gate.command = result.command;
  st.gate.last_status = result.status;
  st.gate.last_at = now();
  if (result.error) st.gate.error = result.error;
  else delete st.gate.error;
  const attempt: J = {
    at: st.gate.last_at,
    status: result.status,
    exit_code: result.exitCode ?? null,
    timed_out: Boolean(result.timedOut),
    duration_ms: result.durationMs || 0,
    log_file: result.logRel || null,
    output_tail: result.outputTail || [],
  };
  if (result.error) attempt.error = result.error;
  st.gate.attempts = [...(st.gate.attempts || []), attempt].slice(-GATE_ATTEMPT_KEEP);
}
function gateFailureMessage(role: string, task: string, result: ExecResult): string {
  const lines = [`质量门禁未通过（${ROLE_LABEL[role]} 阶段保持 running）：`];
  lines.push(`- 命令：${result.command || '（配置不可用）'}`);
  if (result.error) lines.push(`- 错误：${result.error}`);
  const code = result.exitCode === null || result.exitCode === undefined ? 'n/a' : result.exitCode;
  lines.push(`- 退出码：${code}${result.timedOut ? '（超时，已终止进程组）' : ''}`);
  lines.push(`- 耗时：${((result.durationMs || 0) / 1000).toFixed(1)}s`);
  if (result.logRel) lines.push(`- 日志：${result.logRel}`);
  if (result.outputTail?.length) {
    lines.push('- 最近输出：');
    for (const line of result.outputTail) lines.push(`  ${line}`);
  }
  lines.push(`修复后重新运行：feishu-pipeline finish ${role} --task ${task}`);
  return lines.join('\n');
}
function resolveTask(args: Args): string {
  const explicit = args.task || '';
  const task = explicit || readCurrent();
  if (!task) fail('没有当前任务。先运行：feishu-pipeline init --title "..."');
  assertSafeTaskId(task);
  if (!fs.existsSync(statePath(task))) fail(`任务不存在：${task}`);
  return task;
}
function previousStages(role: string): StageDef[] {
  const idx = STAGES.findIndex((s) => s.role === role);
  return idx <= 0 ? [] : STAGES.slice(0, idx);
}
function nextStages(role: string): StageDef[] {
  const idx = STAGES.findIndex((s) => s.role === role);
  return idx < 0 ? [] : STAGES.slice(idx + 1);
}
function stageSummary(state: State): string {
  const lines = [];
  const requestCheck = validateRequest(state.task);
  lines.push(
    `${requestCheck.errors.length ? '未完成' : '已就绪'} 助理 00-request.md` +
      (requestCheck.errors.length
        ? `（${requestCheck.errors.length} 项待补，运行 check-request 查看）`
        : ''),
  );
  for (const s of STAGES) {
    const st = state.stages[s.role];
    const art = fs.existsSync(path.join(taskDir(state.task), s.artifact));
    lines.push(
      `${st.status.padEnd(11)} ${ROLE_LABEL[s.role].padEnd(4)} ${s.artifact}` +
        `${art ? ' [有产物]' : ' [缺产物]'}` +
        `${st.agent_runs ? ` agent_runs=${st.agent_runs}` : ''}` +
        `${st.interrupt_reason ? ` 中断原因：${st.interrupt_reason}` : ''}` +
        `${st.reason ? ` 原因：${st.reason}` : ''}`,
    );
  }
  return lines.join('\n');
}
function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--task' || a === '-t') out.task = argv[++i] || '';
    else if (a === '--title') out.title = argv[++i] || '';
    else if (a === '--request') out.request = argv[++i] || '';
    else if (a === '--request-file') out.requestFile = argv[++i] || '';
    else if (a === '--reason') out.reason = argv[++i] || '';
    else if (a === '--from') out.from = argv[++i] || '';
    else if (a === '--category') out.category = argv[++i] || '';
    else if (a === '--last') out.last = Number(argv[++i]) || 0;
    else if (a === '--to') out.to = argv[++i] || '';
    else if (a === '--by') out.by = argv[++i] || '';
    else if (a === '--decision') out.decision = argv[++i] || '';
    else if (a === '--next') out.next = argv[++i] || '';
    else if (a === '--rework') out.reworkRole = argv[++i] || '';
    else if (a === '--cancel') out.cancel = true;
    else if (a === '--running') out.running = true;
    else if (a === '--started-after') out.startedAfter = argv[++i] || '';
    else if (a === '--started-before') out.startedBefore = argv[++i] || '';
    else if (a === '--id') out.id = argv[++i] || '';
    else if (a === '--force') out.force = true;
    else if (a === '--json') out.json = true;
    else out._.push(a);
  }
  return out;
}
function slugify(text: unknown): string {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (s || 'task').slice(0, 24);
}
function ensureInit(): void {
  fs.mkdirSync(PIPELINE_DIR, { recursive: true });
}
function buildRequestTemplate(title: string, request: unknown): string {
  const req = String(request || '').trim() || '（待助理补充需求原文）';
  return `# 任务：${title}

## 需求原文

${req}

## 澄清与约束

（助理补充：已确认事实、假设、待确认问题；没有就写“无”）

## 目标与范围

- 做：
- 不做：

## 车道与风险

- 车道：完整 / 快速（二选一）
- 风险：低 / 中 / 高 / 极高
- 高风险触发项：
- 自动升级条件：

## 验收人 / 验收方式

- 验收人：用户
- 验收方式：（待产品补充可验证标准）

## 阶段裁剪

- 产品：必做
- UI：待定（做/跳过，跳过写原因）
- 研发：必做
- 测试：必做
- 部署：待定（做/跳过，跳过写原因）

## 风险与回滚

（待助理补充；没有就写“无”）
`;
}
function sectionOf(text: unknown, name: string): string {
  const lines = String(text || '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().startsWith(`## ${name}`));
  if (start < 0) return '';
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}
function laneRiskOf(task: string): { lane: string; risk: string } {
  let text: string = '';
  try {
    text = fs.readFileSync(path.join(taskDir(task), '00-request.md'), 'utf8');
  } catch {
    /* missing */
  }
  const sec = sectionOf(text, '车道与风险');
  return {
    lane: (sec.match(/车道[ \t]*[:：][ \t]*(快速|完整)/) || [])[1] || '',
    risk: (sec.match(/风险[ \t]*[:：][ \t]*(低|中|高|极高)/) || [])[1] || '',
  };
}
function stageTrimOf(task: string): string {
  let text: string = '';
  try {
    text = fs.readFileSync(path.join(taskDir(task), '00-request.md'), 'utf8');
  } catch {
    /* missing */
  }
  return sectionOf(text, '阶段裁剪');
}
function stageSkipped(task: string, role: string): boolean {
  const label = ROLE_LABEL[role] || role;
  const re = new RegExp(`[-*]?[ \\t]*${label}[ \\t]*[:：][ \\t]*跳过`);
  return re.test(stageTrimOf(task));
}
// 左移 prep：01 冻结后即可产出，研发开工前必须就位；测试阶段的 security-review 仍是终审。
function earlyPrepMissing(task: string, laneRisk: { risk: string }): Array<[string, string]> {
  const want: Array<[string, string]> = [['test-plan.md', 'test-planner']];
  if (/^(高|极高)$/.test(laneRisk.risk))
    want.push(['security-threats.md', 'security-reviewer（威胁清单模式）']);
  return want.filter(([file]) => {
    try {
      return !fs.statSync(path.join(taskDir(task), 'prep', file)).size;
    } catch {
      return true;
    }
  });
}
function git(args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}
function diffScopeSince(base: string): RiskScope | null {
  if (!base) return null;
  const names = git(['diff', '--name-only', base, '--']).split('\n').filter(Boolean);
  const numstat = git(['diff', '--numstat', base, '--']).split('\n').filter(Boolean);
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  const all = [...new Set([...names, ...untracked])].filter(
    // 测试、e2e、文档、门禁基线（.quality/）不计入规模：补测试、收紧基线不应把任务推成高风险。
    (f) =>
      !/^(\.claude\/|docs\/|README|CHANGELOG|test\/|e2e\/|\.quality\/)|\.md$|\.(test|spec)\.[cm]?[jt]sx?$/.test(
        f,
      ),
  );
  let files = 0;
  let added = 0;
  let deleted = 0;
  for (const line of numstat) {
    const [a, d, f] = line.split('\t');
    if (!f || !all.includes(f)) continue;
    files += 1;
    added += Number(a) || 0;
    deleted += Number(d) || 0;
  }
  for (const f of untracked) {
    if (!all.includes(f) || numstat.some((line) => line.endsWith(`\t${f}`))) continue;
    files += 1;
    try {
      const text = fs.readFileSync(path.join(process.cwd(), f), 'utf8');
      if (text) added += text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0);
    } catch {
      /* binary/unreadable: count file only */
    }
  }
  const highRisk = all.filter((f) =>
    /(^|\/)src\/(db|auth|mcp|routes)|^server\.ts$|(^|\/)(nginx|deploy|billing|payment)/i.test(f),
  );
  return { files, added, deleted, highRisk, all };
}
const RISK_MAX_FILES = 8;
const RISK_MAX_LINES = 400;
const REWORK_CATEGORIES = [
  'AC遗漏',
  '安全',
  '视觉',
  '测试脆弱',
  '需求变更',
  '发布杂务',
  '环境',
  '其他',
];
function riskTriggers(scope: RiskScope | null): string[] {
  if (!scope) return [];
  const triggers = [];
  if (scope.highRisk.length) triggers.push(`高风险路径 ${scope.highRisk.join('、')}`);
  if (scope.files > RISK_MAX_FILES)
    triggers.push(`${scope.files} 个生产文件（>${RISK_MAX_FILES}）`);
  if (scope.added + scope.deleted > RISK_MAX_LINES)
    triggers.push(`生产代码 +${scope.added}/−${scope.deleted} 行（>${RISK_MAX_LINES}）`);
  return triggers;
}
function validateRequest(task: string): { errors: string[]; warnings: string[] } {
  const file = path.join(taskDir(task), '00-request.md');
  let text: string = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    /* missing */
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!text.trim()) {
    errors.push(`缺少 ${file}`);
    return { errors, warnings };
  }
  validateRequestBasics(text, errors);
  validateRequestDetails(text, errors, warnings);
  return { errors, warnings };
}
function validateRequestBasics(text: string, errors: string[]): void {
  const req = sectionOf(text, '需求原文');
  if (!req || /待助理补充/.test(req)) errors.push('“需求原文”还是空的');
  const clarify = sectionOf(text, '澄清与约束');
  if (!clarify || /助理补充：|待补充/.test(clarify)) {
    errors.push('“澄清与约束”未填写（没有就写“无”）');
  }
  const scope = sectionOf(text, '目标与范围');
  if (!/(^|\n)[ \t]*[-*]?[ \t]*做[ \t]*[:：][ \t]*\S/.test(scope))
    errors.push('“目标与范围”缺少“做：”内容');
  if (!/(^|\n)[ \t]*[-*]?[ \t]*不做[ \t]*[:：][ \t]*\S/.test(scope))
    errors.push('“目标与范围”缺少“不做：”内容');
}
function validateRequestDetails(text: string, errors: string[], warnings: string[]): void {
  const laneRisk = sectionOf(text, '车道与风险');
  if (!laneRisk) {
    warnings.push('缺少“车道与风险”（新任务请写清 快速/完整、低/中/高/极高）');
  } else {
    const lane = (laneRisk.match(/车道[ \t]*[:：][ \t]*(快速|完整)/) || [])[1] || '';
    const risk = (laneRisk.match(/风险[ \t]*[:：][ \t]*(低|中|高|极高)/) || [])[1] || '';
    if (!lane || /二选一/.test(laneRisk)) warnings.push('“车道与风险”里没写车道（快速/完整）');
    if (!risk || /低[ \t]*\/[ \t]*中[ \t]*\/[ \t]*高/.test(laneRisk))
      warnings.push('“车道与风险”里没写风险（低/中/高/极高）');
    if (lane === '快速' && /^(高|极高)$/.test(risk)) {
      warnings.push('快速通道不能承载高风险任务；请改为完整通道');
    }
  }
  const accept = sectionOf(text, '验收人 / 验收方式');
  if (!/验收人[ \t]*[:：][ \t]*\S/.test(accept)) errors.push('缺少“验收人”');
  if (!/验收方式[ \t]*[:：][ \t]*\S/.test(accept) || /待产品补充/.test(accept)) {
    errors.push('缺少“验收方式”（不能留“待产品补充”）');
  }
  const trim = sectionOf(text, '阶段裁剪');
  if (!/产品[ \t]*[:：][ \t]*必做/.test(trim)) errors.push('“阶段裁剪”里 产品 必须写“必做”');
  if (!/测试[ \t]*[:：][ \t]*必做/.test(trim)) errors.push('“阶段裁剪”里 测试 必须写“必做”');
  for (const label of ['UI', '研发', '部署']) {
    const m = trim.match(new RegExp(`[-*]?[ \\t]*${label}[ \\t]*[:：][ \\t]*([^\\n]*)`));
    if (!m) {
      errors.push(`“阶段裁剪”缺少 ${label} 行`);
      continue;
    }
    const v = m[1].trim();
    if (/待定/.test(v)) {
      errors.push(`“阶段裁剪”里 ${label} 还没决定（做/跳过）`);
    } else if (!/^(必做|做|跳过)/.test(v)) {
      errors.push(`“阶段裁剪”里 ${label} 要写“做”或“跳过（原因）”`);
    } else if (/^跳过/.test(v)) {
      const reason = v.replace(/^跳过/, '');
      if (!/[（(:：][ \t]*\S+|^[ \t]+\S+/.test(reason)) {
        errors.push(`“阶段裁剪”里 ${label} 跳过必须写原因`);
      }
    }
  }
  const risk = sectionOf(text, '风险与回滚');
  if (!risk || /待助理补充/.test(risk)) warnings.push('“风险与回滚”还没填（没有就写“无”）');
}
// 把 role 及其后续阶段重置为 pending，旧产物改名留存。
// from 记录是谁发起的（角色 / assistant / user），用于返工审计。
function resetFrom(
  state: State,
  task: string,
  role: string,
  options: ResetOptions = {},
): StageDef[] {
  const { from = null, reason = '', category = null } = options;
  const target = stageOf(role);
  if (!target) fail(`未知角色：${role}`);
  const idx = STAGES.indexOf(target);
  if (idx < 0) fail(`未知阶段：${role}`);
  const affected = STAGES.slice(idx);
  for (const s of affected) {
    const st = state.stages[s.role];
    st.status = 'pending';
    st.started_at = null;
    st.started_at_ms = null;
    st.finished_at = null;
    st.finished_at_ms = null;
    st.agent_runs = 0;
    st.last_agent_at = null;
    st.interrupted_at = null;
    st.interrupted_at_ms = null;
    st.interrupt_reason = null;
    st.reason = null;
    // 返工后旧门禁结果失效；日志文件保留供追溯。
    delete st.gate;
    // 旧产物改名留存，防止子代理没重写时被误当成新产物。
    const art = path.join(taskDir(task), s.artifact);
    if (fs.existsSync(art)) {
      try {
        fs.renameSync(art, `${art}.prev-${Date.now()}`);
      } catch {
        /* ignore */
      }
    }
  }
  state.status = 'active';
  state.rework = state.rework || [];
  state.rework.push({ role, from, reason, ...(category ? { category } : {}), at: now() });
  if (state.pending_rejection?.to === role) state.pending_rejection = null;
  return affected;
}
const argv = parseArgs(process.argv.slice(2));
const cmd = argv._[0];
if (!cmd)
  fail(
    '缺少命令。可用：init/check-request/start/finish/interrupt/skip/rework/check/status/close/list/metrics',
  );
if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log(`feishu-pipeline ${TOOL_VERSION} (gates=1)`);
  process.exit(0);
}
if (cmd === 'init') {
  ensureInit();
  const title = argv.title || '未命名任务';
  const id =
    argv.id || `${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${slugify(title)}`;
  assertSafeTaskId(id);
  const active = readCurrent();
  if (active && fs.existsSync(statePath(active))) {
    const st = readState(active);
    if (st.status === 'active' && !argv.force) {
      fail(`已有进行中的任务：${active}\n先 close 它，或加 --force 强制新建。`);
    }
  }
  fs.mkdirSync(taskDir(id), { recursive: true });
  fs.mkdirSync(path.join(taskDir(id), 'prep'), { recursive: true });
  let request = argv.request || '';
  if (argv.requestFile) {
    try {
      request = fs.readFileSync(argv.requestFile, 'utf8');
    } catch (e) {
      fail(`读取需求文件失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  atomicWrite(path.join(taskDir(id), '00-request.md'), buildRequestTemplate(title, request));
  const state: State = {
    task: id,
    title,
    created_at: now(),
    base_commit: git(['rev-parse', 'HEAD']),
    status: 'active',
    stages: {},
    agent_runs: [],
    rejections: [],
    decisions: [],
    pending_rejection: null,
  };
  for (const s of STAGES) {
    state.stages[s.role] = {
      status: 'pending',
      artifact: s.artifact,
      started_at: null,
      finished_at: null,
      agent_runs: 0,
      last_agent_at: null,
      interrupted_at: null,
      interrupted_at_ms: null,
      interrupt_reason: null,
      reason: null,
    };
  }
  writeState(id, state);
  atomicWrite(currentPath(), id + '\n');
  console.log(`已创建任务 ${id}`);
  console.log(`任务目录：${taskDir(id)}`);
  console.log(
    `下一步：补全 ${path.join(taskDir(id), '00-request.md')}，然后运行 feishu-pipeline check-request --task ${id}`,
  );
  process.exit(0);
}
if (cmd === 'check-request') {
  const task = resolveTask(argv);
  const { errors, warnings } = validateRequest(task);
  for (const w of warnings) console.error(`提醒：${w}`);
  if (errors.length) {
    console.error('助理职责检查未通过：');
    for (const e of errors) console.error(`- ${e}`);
    console.error(`请先补 ${path.join(taskDir(task), '00-request.md')}，再 start product。`);
    process.exit(1);
  }
  console.log(`助理职责检查通过：${path.join(taskDir(task), '00-request.md')}`);
  process.exit(0);
}
if (cmd === 'start') {
  const role = normalizeRole(argv._[1]);
  if (!role || role === 'assistant') fail('start 需要角色：product/ui/dev/test/deploy');
  const task = resolveTask(argv);
  const state = readState(task);
  if (state.pending_rejection) {
    const p = state.pending_rejection;
    fail(
      `有待发送的打回消息：${ROLE_LABEL[p.from ?? '']} -> ${ROLE_LABEL[p.to ?? '']}。\n` +
        `先让 ${ROLE_LABEL[p.from ?? '']} 用 feishu-role --reject 发群，或运行 feishu-pipeline reject --cancel。`,
    );
  }
  const st = state.stages[role];
  const wasInterrupted = st.status === 'interrupted';
  const interruptedReason = st.interrupt_reason || '';
  if (st.status === 'running') fail(`${ROLE_LABEL[role]} 阶段已经在运行中。`);
  if (st.status === 'done') fail(`${ROLE_LABEL[role]} 阶段已完成；如需返工先 rework。`);
  if (st.status === 'skipped') fail(`${ROLE_LABEL[role]} 阶段已跳过；如需执行先 rework。`);
  for (const prev of previousStages(role)) {
    const ps = state.stages[prev.role];
    if (ps.status !== 'done' && ps.status !== 'skipped') {
      fail(`前序阶段未完成：${ROLE_LABEL[prev.role]}（${ps.status}）。先完成或 skip 它。`);
    }
  }
  if (role === 'product') {
    const { errors, warnings } = validateRequest(task);
    for (const w of warnings) console.error(`提醒：${w}`);
    if (errors.length) {
      console.error('助理职责未完成：00-request.md 还有未填项。');
      for (const e of errors) console.error(`- ${e}`);
      console.error(
        `先补 ${path.join(taskDir(task), '00-request.md')}，或运行 feishu-pipeline check-request --task ${task}。`,
      );
      process.exit(1);
    }
  }
  st.status = 'running';
  st.started_at = now();
  st.started_at_ms = nowMs();
  st.interrupted_at = null;
  st.interrupted_at_ms = null;
  st.interrupt_reason = null;
  writeState(task, state);
  console.log(`已开始 ${ROLE_LABEL[role]} 阶段（任务 ${task}）`);
  if (wasInterrupted) {
    console.log(
      `上次该阶段被中断：${interruptedReason || '未记录原因'}；本次已重新计时，必须重新运行前台 Agent。`,
    );
  }
  console.log(
    `必读输入：${path.join(taskDir(task), '00-request.md')}` +
      (previousStages(role).length ? '，以及前序产物' : ''),
  );
  console.log(`输出产物：${artifactPath(task, role)}`);
  console.log(
    `调用 Agent(subagent_type=${role}) 写产物并返回摘要；完成后运行：feishu-pipeline finish ${role} --task ${task}`,
  );
  const laneRisk = laneRiskOf(task);
  if (laneRisk.lane === '完整') {
    const scope = diffScopeSince(state.base_commit);
    const triggers = riskTriggers(scope);
    if (role === 'dev') {
      for (const [file, agent] of earlyPrepMissing(task, laneRisk)) {
        console.log(
          `完整通道硬提醒：缺少 prep/${file}。先前台运行 Agent(${agent}) 写完，再启动 Agent(dev)；研发必须按它自测。`,
        );
      }
      console.log(
        '研发交接前须在 03-dev.md 写 AC 对照表（AC → 证据 → 命令/结果），改了 web/ 还要附 390/900/1440 布局自检。',
      );
    }
    if (role === 'test') {
      if (stageSkipped(task, 'deploy')) {
        console.log(
          '完整通道提醒：00-request 的“部署：跳过”已生效，本次不要启动 deploy-preflight；只发 Agent(test)。',
        );
      } else {
        console.log(
          '完整通道硬提醒：在同一条 assistant 消息里同时发出 Agent(test) + Agent(deploy-preflight)；不要先等 test 返回。',
        );
        console.log(
          'deploy-preflight 只写 prep/deploy-preflight.md；prompt 必须带当前 git 快照（HEAD、origin/main、git status --porcelain）。',
        );
      }
      if (/^(高|极高)$/.test(laneRisk.risk) || triggers.length) {
        const why = triggers.length ? triggers.join('；') : `00-request 风险为${laneRisk.risk}`;
        console.log(
          `安全审查提醒：${why}；同一条消息里再加 Agent(security-reviewer) 写 prep/security-review.md。`,
        );
      }
    }
  }
  process.exit(0);
}
if (cmd === 'finish') {
  const role = normalizeRole(argv._[1]);
  if (!role || role === 'assistant') fail('finish 需要角色：product/ui/dev/test/deploy');
  const task = resolveTask(argv);
  const state = readState(task);
  const st = state.stages[role];
  if (st.status === 'interrupted') {
    fail(
      `${ROLE_LABEL[role]} 阶段已被中断，不能直接 finish。\n` +
        `上次中断：${st.interrupt_reason || '未记录原因'}\n` +
        `先运行 feishu-pipeline start ${role} --task ${task} 重新开始，并让前台 Agent 重新写产物、重新运行。`,
    );
  }
  if (st.status !== 'running') fail(`${ROLE_LABEL[role]} 阶段当前不是 running（${st.status}）。`);
  const art = artifactPath(task, role);
  let size = 0;
  try {
    size = fs.statSync(art).size;
  } catch {
    /* missing */
  }
  if (!size) fail(`缺少产物或产物为空：${art}\n先让 ${ROLE_LABEL[role]} 子代理写入产物。`);
  const startedMs = st.started_at_ms || Date.parse(st.started_at || '') || 0;
  const mtimeMs = fs.statSync(art).mtimeMs;
  if (mtimeMs < startedMs - 2000) {
    fail(
      `产物早于本阶段开始时间（${new Date(mtimeMs).toISOString()} < ${new Date(startedMs).toISOString()}）。\n` +
        `这是旧产物，不能用于本次阶段；让 ${ROLE_LABEL[role]} 子代理重新写入。`,
    );
  }
  const runs = state.agent_runs.filter((r) => r.role === role && (r.at_ms || 0) >= startedMs);
  if (!runs.length) {
    fail(
      `没有记录到 ${ROLE_LABEL[role]} 子代理运行。\n` +
        `必须先用 Agent 工具调用 subagent_type=${role}，并等待其完成；` +
        `hook 只在 Agent 完成后记录。\n产物不会被采纳。`,
    );
  }
  const laneRisk = laneRiskOf(task);
  if (laneRisk.lane === '完整') {
    const prepMap: Record<string, [string, string]> = {
      dev: ['test-plan.md', 'test-planner'],
      test: ['deploy-preflight.md', 'deploy-preflight'],
    };
    const need = prepMap[role];
    const deploySkipped = role === 'test' && stageSkipped(task, 'deploy');
    if (need && !deploySkipped) {
      const prepFile = path.join(taskDir(task), 'prep', need[0]);
      let prepSize = 0;
      try {
        prepSize = fs.statSync(prepFile).size;
      } catch {
        /* missing */
      }
      if (!prepSize) {
        console.log(`注意：完整通道缺少 prep/${need[0]}（${need[1]} 未运行或未写入）。`);
        console.log('prep 不阻塞本阶段，但建议在下一阶段开始前补跑，并在最终汇报中注明。');
      }
    }
    if (role === 'dev') {
      const triggers = riskTriggers(diffScopeSince(state.base_commit));
      if (triggers.length && !/^(高|极高)$/.test(laneRisk.risk)) {
        console.log(`自动升级检查：${triggers.join('；')}。`);
        console.log(
          `按 v2 规则本次应为“风险：高”；当前 00-request 写的是“风险：${laneRisk.risk || '未填'}”。`,
        );
        console.log(
          '请在 finish test 前把 00-request 的风险改为高，并确认 prep/security-review.md 已生成。',
        );
      }
    }
    const effectiveHigh =
      /^(高|极高)$/.test(laneRisk.risk) ||
      (role === 'test' && riskTriggers(diffScopeSince(state.base_commit)).length > 0);
    if (role === 'test' && effectiveHigh) {
      const secFile = path.join(taskDir(task), 'prep', 'security-review.md');
      let secSize = 0;
      try {
        secSize = fs.statSync(secFile).size;
      } catch {
        /* missing */
      }
      if (!secSize) {
        const why = /^(高|极高)$/.test(laneRisk.risk)
          ? `00-request 风险为${laneRisk.risk}`
          : '本次 diff 命中高风险触发项';
        console.log(
          `注意：${why}，但缺少 prep/security-review.md；建议补跑 security-reviewer 或在 05 前说明。`,
        );
      }
    }
    if (role === 'test' || role === 'deploy') {
      let artText = '';
      try {
        artText = fs.readFileSync(art, 'utf8');
      } catch {
        /* ignore */
      }
      if (artText && !/prep[^\n]{0,20}(引用|差异)/.test(artText)) {
        console.log(
          `注意：${ROLE_LABEL[role]} 产物缺少「prep 引用与差异」小节；请补上读了哪些 prep、与最终 HEAD/diff 的差异。`,
        );
      }
    }
  }
  // 质量门禁：opt-in；失败写 state 后退出，阶段保持 running。
  const gateResult = await executeGate(role, task, state);
  if (gateResult) {
    recordGateAttempt(st, gateResult);
    if (gateResult.status !== 'passed') {
      writeState(task, state);
      fail(gateFailureMessage(role, task, gateResult));
    }
    const seconds = ((gateResult.durationMs || 0) / 1000).toFixed(1);
    console.log(`质量门禁通过：${gateResult.command}（${seconds}s，日志 ${gateResult.logRel}）`);
  }
  st.status = 'done';
  st.finished_at = now();
  st.finished_at_ms = nowMs();
  st.interrupted_at = null;
  st.interrupted_at_ms = null;
  st.interrupt_reason = null;
  writeState(task, state);
  console.log(`已完成 ${ROLE_LABEL[role]} 阶段（${runs.length} 次 Agent 运行）`);
  const remaining = nextStages(role).filter((s) => state.stages[s.role].status !== 'skipped');
  if (role === 'product' && laneRiskOf(task).lane === '完整') {
    for (const [file, agent] of earlyPrepMissing(task, laneRiskOf(task))) {
      console.log(
        `完整通道硬提醒：01 已冻结，与下一阶段同一条消息并行发出 Agent(${agent})，只写 prep/${file}（研发开工前必读）。`,
      );
    }
  }
  if (remaining.length) {
    console.log(`下一步：feishu-pipeline start ${remaining[0].role} --task ${task}`);
  } else {
    console.log('所有阶段已结束。检查 status，然后 close。');
  }
  process.exit(0);
}
// 把卡在 running 的阶段标记为 interrupted，不伪造完成。
// 典型场景：后台子代理随 Claude 进程/会话结束被终止，或用户 /stop。
// interrupted 阶段不能 finish，必须重新 start 并重新运行前台 Agent。
if (cmd === 'interrupt') {
  const role = normalizeRole(argv._[1]);
  const wantAll = Boolean(argv.running);
  if (role === 'assistant') fail('interrupt 需要角色：product/ui/dev/test/deploy，或 --running。');
  if (!role && !wantAll) fail('interrupt 需要角色，或 --running 中断所有运行中的阶段。');
  const reason = String(argv.reason || '').trim();
  if (!reason) fail('interrupt 必须写 --reason "原因"。');
  const afterMs = argv.startedAfter !== undefined ? Number(argv.startedAfter) : null;
  const beforeMs = argv.startedBefore !== undefined ? Number(argv.startedBefore) : null;
  for (const [name, v] of [
    ['--started-after', afterMs],
    ['--started-before', beforeMs],
  ]) {
    if (v !== null && !Number.isFinite(v)) fail(`${name} 必须是毫秒时间戳。`);
  }
  // 桥接退出时可能没有当前任务；这种情况安静地返回 0，避免日志噪音。
  const task = argv.task || readCurrent();
  if (!task) {
    console.log('INTERRUPTED=0');
    console.log('没有当前任务，无需中断。');
    process.exit(0);
  }
  if (!fs.existsSync(statePath(task))) {
    console.log('INTERRUPTED=0');
    console.log(`任务不存在：${task}`);
    process.exit(0);
  }
  const state = readState(task);
  const targets: string[] = [];
  if (role) {
    if (!state.stages[role]) fail(`未知阶段：${role}`);
    targets.push(role);
  } else {
    for (const s of STAGES) {
      if (state.stages[s.role].status === 'running') targets.push(s.role);
    }
  }
  const changed: string[] = [];
  for (const r of targets) {
    const st = state.stages[r];
    if (st.status !== 'running') {
      if (role) console.log(`${ROLE_LABEL[r]} 当前状态是 ${st.status}，无需中断。`);
      continue;
    }
    const stageStartMs = st.started_at_ms || Date.parse(st.started_at || '') || 0;
    if (afterMs !== null && stageStartMs < afterMs) {
      if (role) console.log(`${ROLE_LABEL[r]} 阶段开始时间早于 --started-after，未中断。`);
      continue;
    }
    if (beforeMs !== null && stageStartMs >= beforeMs) {
      if (role) console.log(`${ROLE_LABEL[r]} 阶段开始时间不早于 --started-before，未中断。`);
      continue;
    }
    st.status = 'interrupted';
    st.interrupted_at = now();
    st.interrupted_at_ms = nowMs();
    st.interrupt_reason = reason;
    changed.push(r);
  }
  if (changed.length) writeState(task, state);
  console.log(`INTERRUPTED=${changed.length}`);
  for (const r of changed) {
    console.log(`已中断 ${ROLE_LABEL[r]} 阶段（任务 ${task}）：${reason}`);
  }
  console.log(
    `下一步：feishu-pipeline start <角色> --task ${task}，重新运行前台 Agent 后再 finish。`,
  );
  process.exit(0);
}
if (cmd === 'skip') {
  const role = normalizeRole(argv._[1]);
  if (!role || role === 'assistant') fail('skip 需要角色：product/ui/dev/test/deploy');
  const stage = stageOf(role) ?? fail(`未知角色：${role}`);
  if (!stage.skippable) fail(`${ROLE_LABEL[role]} 阶段不可跳过。`);
  const reason = String(argv.reason || '').trim();
  if (!reason) fail('skip 必须写 --reason "原因"。');
  const task = resolveTask(argv);
  const state = readState(task);
  const st = state.stages[role];
  if (st.status === 'done') fail(`${ROLE_LABEL[role]} 已完成，不能跳过。`);
  if (st.status === 'running')
    fail(`${ROLE_LABEL[role]} 正在运行，不能跳过；先 finish 或 rework。`);
  st.status = 'skipped';
  st.reason = reason;
  st.finished_at = now();
  writeState(task, state);
  console.log(`已跳过 ${ROLE_LABEL[role]}：${reason}`);
  process.exit(0);
}
if (cmd === 'rework') {
  const role = normalizeRole(argv._[1]);
  if (!role || role === 'assistant') fail('rework 需要角色：product/ui/dev/test/deploy');
  const reason = String(argv.reason || '').trim();
  if (!reason) fail('rework 必须写 --reason "原因"。');
  const from = String(argv.from || '').trim() || null;
  const category = String(argv.category || '').trim() || null;
  if (category && !REWORK_CATEGORIES.includes(category))
    fail(`--category 只能是：${REWORK_CATEGORIES.join('/')}`);
  const task = resolveTask(argv);
  const state = readState(task);
  resetFrom(state, task, role, { from, reason, category });
  writeState(task, state);
  console.log(`已重置 ${ROLE_LABEL[role]} 及其后续阶段（原因：${reason}）`);
  if (!category)
    console.log(`提醒：下次请带 --category（${REWORK_CATEGORIES.join('/')}），便于统计返工原因。`);
  if (from) console.log(`发起：${ROLE_LABEL[from] || from}`);
  console.log(`下一步：feishu-pipeline start ${role} --task ${task}`);
  process.exit(0);
}
// 记录一次“打回”，但不立即重置阶段；等打回角色把消息发到群里后，
// feishu-role 会自动调用 rework 重置目标及后续阶段。
if (cmd === 'reject') {
  const task = resolveTask(argv);
  const state = readState(task);
  if (argv.cancel) {
    if (!state.pending_rejection) fail('没有待取消的打回消息。');
    const p = state.pending_rejection;
    const rec = (state.rejections || []).find(
      (r) => r.at === p.at && r.from === p.from && r.to === p.to,
    );
    if (rec) rec.canceled_at = now();
    state.pending_rejection = null;
    writeState(task, state);
    console.log(`已取消待发送打回：${ROLE_LABEL[p.from ?? '']} -> ${ROLE_LABEL[p.to ?? '']}`);
    process.exit(0);
  }
  const from = normalizeRole(argv.from);
  const to = normalizeRole(argv.to);
  const targets = rejectTargetsFor(from);
  if (!from || !targets.length) {
    fail('reject --from 必须是产品之后的下游角色（ui/dev/test/deploy）。');
  }
  if (!to || !targets.includes(to)) {
    fail(`${ROLE_LABEL[from]} 只能打回上游：${targets.map((r) => ROLE_LABEL[r]).join('、')}`);
  }
  if (state.pending_rejection) {
    const p = state.pending_rejection;
    fail(
      `已有待发送打回：${ROLE_LABEL[p.from ?? '']} -> ${ROLE_LABEL[p.to ?? '']}。先发送或 reject --cancel。`,
    );
  }
  if (state.status !== 'active') fail('任务未处于 active，不能打回。');
  const fromIdx = STAGES.findIndex((s) => s.role === from);
  const toIdx = STAGES.findIndex((s) => s.role === to);
  if (fromIdx <= toIdx) fail('打回目标必须是上游阶段。');
  if (state.stages[from].status !== 'done') {
    fail(`${ROLE_LABEL[from]} 阶段未完成（${state.stages[from].status}），不能打回。先 finish。`);
  }
  if (state.stages[to].status !== 'done') {
    fail(`${ROLE_LABEL[to]} 阶段未完成（${state.stages[to].status}），不能打回。`);
  }
  const reason = String(argv.reason || '').trim();
  if (reason.length < 8) fail('reject 必须写 --reason，至少 8 个字，说明具体问题和期望修改。');
  state.rejections = state.rejections || [];
  // 已取消的打回不占配额，但仍占用记录序号，避免文件名冲突。
  const count = state.rejections.filter((r) => r.to === to && !r.canceled_at).length;
  if (count >= MAX_REJECTIONS_PER_TARGET) {
    fail(
      `已对 ${ROLE_LABEL[to]} 打回 ${count} 次，达到上限 ${MAX_REJECTIONS_PER_TARGET}。\n` +
        `请助理裁决：feishu-pipeline decide --by assistant --decision "..." --rework <角色> --task ${task}\n` +
        `助理判断不了再私聊问用户，拿到决定后用 --by user 记录。`,
    );
  }
  const round = state.rejections.filter((r) => r.to === to).length + 1;
  const recordRel = path.join(
    'rejections',
    `${String(round).padStart(2, '0')}-${from}-to-${to}.md`,
  );
  const recordAbs = path.join(taskDir(task), recordRel);
  const fromDef = stageOf(from) ?? fail('打回阶段不存在');
  const toDef = stageOf(to) ?? fail('打回阶段不存在');
  atomicWrite(
    recordAbs,
    `# 打回记录 ${round}

- 任务：${task}「${state.title}」
- 发起：${ROLE_LABEL[from]}
- 目标：${ROLE_LABEL[to]}
- 时间：${now()}
- 原因：${reason}

## 相关产物

- ${toDef.artifact}（被打回）
- ${fromDef.artifact}（打回意见）
`,
  );
  const rejection: Rejection = { from, to, reason, round, at: now(), record: recordRel };
  state.rejections.push(rejection);
  state.pending_rejection = rejection;
  writeState(task, state);
  console.log(`已记录打回：${ROLE_LABEL[from]} -> ${ROLE_LABEL[to]}（第 ${round} 次）`);
  console.log(`记录：${recordAbs}`);
  console.log(
    `下一步：feishu-role ${from} --mention ${to} --reject --reason "${reason}" "<打回结论>"`,
  );
  console.log(`发送成功后会自动重置 ${ROLE_LABEL[to]} 及后续阶段。`);
  process.exit(0);
}
// 助理或用户裁决：记录 06-decision-NN.md；可用 --rework 直接重置需要重做的角色。
if (cmd === 'decide') {
  const task = resolveTask(argv);
  const state = readState(task);
  const by = String(argv.by || 'assistant').trim();
  if (!['assistant', 'user'].includes(by)) fail('--by 只支持 assistant 或 user。');
  const decision = String(argv.decision || '').trim();
  if (!decision) fail('decide 必须写 --decision "裁决内容"。');
  const reworkRole = String(argv.reworkRole || '').trim()
    ? normalizeRole(String(argv.reworkRole).trim())
    : '';
  if (String(argv.reworkRole || '').trim() && !reworkRole) fail(`未知角色：${argv.reworkRole}`);
  if (reworkRole === 'assistant') fail('不能重置助理；请指定 product/ui/dev/test/deploy。');
  const pending = state.pending_rejection;
  // 裁决也可能发生在打回消息已发送、pending 已清空之后；取最近一次未裁决的打回。
  const related: Rejection | null =
    pending ||
    [...(state.rejections || [])].reverse().find((r) => !r.resolved_at && !r.canceled_at) ||
    null;
  const idx = (state.decisions || []).length + 1;
  const rel = `06-decision-${String(idx).padStart(2, '0')}.md`;
  const body = `# 裁决 ${idx}

- 任务：${task}「${state.title}」
- 裁决人：${by === 'user' ? '用户' : '助理'}
- 时间：${now()}
- 关联打回：${related ? `${ROLE_LABEL[related.from ?? '']} -> ${ROLE_LABEL[related.to ?? '']}（${related.reason}）` : '无'}
- 下一步重做：${reworkRole ? ROLE_LABEL[reworkRole] : '无'}

## 裁决

${decision}
`;
  atomicWrite(path.join(taskDir(task), rel), body);
  state.decisions = state.decisions || [];
  state.decisions.push({ by, decision, rework: reworkRole || null, at: now(), record: rel });
  if (related) {
    const rec = (state.rejections || []).find(
      (r) => r.at === related.at && r.from === related.from && r.to === related.to,
    );
    if (rec) rec.resolved_at = now();
  }
  if (pending) state.pending_rejection = null;
  if (reworkRole) {
    resetFrom(state, task, reworkRole, { from: by, reason: `裁决：${decision}` });
  }
  writeState(task, state);
  console.log(`已记录裁决 ${idx}（${by === 'user' ? '用户' : '助理'}）`);
  console.log(`记录：${path.join(taskDir(task), rel)}`);
  if (reworkRole) {
    console.log(`已重置 ${ROLE_LABEL[reworkRole]} 及后续阶段。`);
    console.log(`下一步：feishu-pipeline start ${reworkRole} --task ${task}`);
  } else {
    console.log(
      `未重置阶段；如需重做：feishu-pipeline rework <角色> --from ${by} --reason "裁决：..."`,
    );
  }
  process.exit(0);
}
if (cmd === 'check') {
  const role = normalizeRole(argv._[1]);
  if (!role || role === 'assistant') fail('check 需要角色：product/ui/dev/test/deploy');
  const task = resolveTask(argv);
  const state = readState(task);
  const st = state.stages[role];
  if (st.status !== 'done') {
    console.error(`流水线门禁：${ROLE_LABEL[role]} 阶段未完成（${st.status}）。`);
    process.exit(1);
  }
  const art = artifactPath(task, role);
  if (!fs.existsSync(art) || fs.statSync(art).size === 0) {
    console.error(`流水线门禁：${ROLE_LABEL[role]} 缺少产物 ${art}`);
    process.exit(1);
  }
  process.exit(0);
}
if (cmd === 'status') {
  const task = resolveTask(argv);
  const state = readState(task);
  if (argv.json) {
    console.log(JSON.stringify(state, null, 2));
    process.exit(0);
  }
  console.log(`任务：${state.task}  「${state.title}」  ${state.status}`);
  console.log(`目录：${taskDir(task)}`);
  console.log(`创建：${state.created_at}`);
  console.log(stageSummary(state));
  if (state.pending_rejection) {
    const p = state.pending_rejection;
    console.log(
      `待发送打回：${ROLE_LABEL[p.from ?? '']} -> ${ROLE_LABEL[p.to ?? '']}（第 ${p.round} 次）：${p.reason}`,
    );
  }
  if (state.rejections?.length) {
    console.log('打回记录：');
    for (const r of state.rejections) {
      let tail = '';
      if (r.canceled_at) tail = '（已取消）';
      else if (r.resolved_at) tail = '（已裁决）';
      console.log(
        `- ${r.at} 第 ${r.round} 次 ${ROLE_LABEL[r.from ?? '']} -> ${ROLE_LABEL[r.to ?? '']}: ${r.reason}${tail}`,
      );
    }
  }
  if (state.decisions?.length) {
    console.log('裁决记录：');
    for (const d of state.decisions) {
      console.log(`- ${d.at} ${d.by === 'user' ? '用户' : '助理'}：${d.decision}`);
    }
  }
  if (state.rework?.length) {
    console.log('返工记录：');
    for (const r of state.rework) {
      console.log(
        `- ${r.at} ${ROLE_LABEL[r.role ?? '']}${r.from ? `（来自 ${ROLE_LABEL[r.from] || r.from}）` : ''}：${r.reason}`,
      );
    }
  }
  process.exit(0);
}
if (cmd === 'close') {
  const task = resolveTask(argv);
  const state = readState(task);
  if (state.pending_rejection) {
    const p = state.pending_rejection;
    fail(
      `有待发送的打回消息：${ROLE_LABEL[p.from ?? '']} -> ${ROLE_LABEL[p.to ?? '']}。\n` +
        `先发送或运行 feishu-pipeline reject --cancel --task ${task} 再关闭。`,
    );
  }
  state.status = 'closed';
  state.closed_at = now();
  writeState(task, state);
  if (readCurrent() === task) {
    try {
      fs.unlinkSync(currentPath());
    } catch {
      /* ignore */
    }
  }
  console.log(`已关闭任务 ${task}（产物保留在 ${taskDir(task)}）`);
  process.exit(0);
}
if (cmd === 'metrics') {
  const metrics = await import(new URL('./feishu-pipeline-metrics.ts', import.meta.url).href);
  metrics.printMetrics(PIPELINE_DIR, { last: argv.last || 30, json: !!argv.json });
  process.exit(0);
}
if (cmd === 'list') {
  ensureInit();
  const entries = fs
    .readdirSync(PIPELINE_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  if (!entries.length) {
    console.log('暂无任务');
    process.exit(0);
  }
  for (const t of entries) {
    try {
      const s = JSON.parse(fs.readFileSync(statePath(t), 'utf8'));
      const done = STAGES.filter((x) => s.stages[x.role].status === 'done').length;
      console.log(`${s.status.padEnd(7)} ${t}  ${done}/${STAGES.length}  ${s.title}`);
    } catch {
      console.log(`?       ${t}`);
    }
  }
  process.exit(0);
}
fail(`未知命令：${cmd}`);
