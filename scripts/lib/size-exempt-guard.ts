// size-exempt 防放大（S3-6c）：与 base 版本的 .quality/size-exempt.json 对比，文件级 maxLines 与
// 函数级 functions[key].maxLines 只能减少或删除；新增/放大条目必须 task 等于当前任务短码，且
// maxLines 等于实际行数（文件 countLines、函数为实际函数行数）。skip:true 整文件豁免的新增（含把已有
// 条目改为 skip）同样算新增/放大，但无行数可比，只校验 task；删除 skip 允许。拿不到 base 时失败关闭。
import fs from 'node:fs';
import path from 'node:path';
import { countLines, readBaseFile, readFileSafe, readJsonSafe, runGit } from './gate-common.ts';
import { parseFunctions } from './function-size.ts';

interface ExemptFunction {
  maxLines?: unknown;
  task?: string;
}

export interface ExemptEntry {
  maxLines?: unknown;
  functions?: Record<string, ExemptFunction>;
  task?: string;
  skip?: boolean;
  reason?: string;
}

interface ExemptData {
  files?: Record<string, ExemptEntry>;
}

interface TaskStateLike {
  status?: string;
  title?: string;
}

interface GrowthItem {
  rel: string;
  key: string | null;
  oldValue: number | null;
  newValue: number | null;
  task?: string;
  skip?: boolean;
}

export const SIZE_EXEMPT_FILE = '.quality/size-exempt.json';
export const TASK_OVERRIDE_ENV = 'SIZE_EXEMPT_TASK';

// 内部流水线把当前任务指针放在隐藏工具目录的 pipeline/current（该目录不随公开仓库发布）；
// 公开树没有该目录时只认覆盖变量。隐藏目录由代码发现，不在公开脚本里写死内部工具名。
function discoverTaskStateDirs(cwd: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(cwd, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith('.') || entry.name === '.git') continue;
    const pipeline = path.join(cwd, entry.name, 'pipeline');
    if (fs.existsSync(path.join(pipeline, 'current'))) dirs.push(pipeline);
  }
  return dirs;
}

// 当前任务短码：覆盖变量 → 内部流水线任务 state.json.title 首个空格前片段；都没有返回 null。
export function resolveTaskCode(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): { code: string | null; source: string | null } {
  const override = String(env[TASK_OVERRIDE_ENV] || '').trim();
  if (override) return { code: override, source: TASK_OVERRIDE_ENV };
  for (const pipelineDir of discoverTaskStateDirs(cwd)) {
    const current = readFileSafe(path.join(pipelineDir, 'current'));
    const taskId = current === null ? '' : current.trim();
    if (!taskId || taskId.includes('/') || taskId.includes('\\')) continue;
    const state = readJsonSafe<TaskStateLike | null>(
      path.join(pipelineDir, taskId, 'state.json'),
      null,
    );
    if (!state || state.status !== 'active') continue;
    const code = String(state.title || '')
      .trim()
      .split(/\s+/)[0];
    if (code) return { code, source: 'state.json' };
  }
  return { code: null, source: null };
}

function maxLinesOf(item: { maxLines?: unknown } | null | undefined): number | null {
  const value = item?.maxLines;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function filesOf(data: ExemptData | null | undefined): Record<string, ExemptEntry> {
  return data?.files && typeof data.files === 'object' ? data.files : {};
}

function isSkip(entry: ExemptEntry | null | undefined): boolean {
  return Boolean(entry?.skip);
}

// 返回需要校验的新增/放大项：{ rel, key, oldValue, newValue, task, skip? }；key 为 null 表示文件级。
export function listGrowth(current: ExemptData, base: ExemptData): GrowthItem[] {
  const growth: GrowthItem[] = [];
  const baseFiles = filesOf(base);
  for (const [rel, entry] of Object.entries(filesOf(current))) {
    const baseEntry = baseFiles[rel];
    const fileMax = maxLinesOf(entry);
    const baseFileMax = maxLinesOf(baseEntry);
    if (isSkip(entry) && !isSkip(baseEntry)) {
      growth.push({
        rel,
        key: null,
        oldValue: baseFileMax,
        newValue: null,
        task: entry.task,
        skip: true,
      });
    }
    if (fileMax !== null && (baseFileMax === null || fileMax > baseFileMax)) {
      growth.push({ rel, key: null, oldValue: baseFileMax, newValue: fileMax, task: entry.task });
    }
    const functions =
      entry?.functions && typeof entry.functions === 'object' ? entry.functions : {};
    for (const [key, item] of Object.entries(functions)) {
      const fnMax = maxLinesOf(item);
      const baseFnMax = maxLinesOf(baseEntry?.functions?.[key]);
      if (fnMax === null || (baseFnMax !== null && fnMax <= baseFnMax)) continue;
      growth.push({
        rel,
        key,
        oldValue: baseFnMax,
        newValue: fnMax,
        task: item.task ?? entry.task,
      });
    }
  }
  return growth;
}

function actualLines(cwd: string, rel: string, key: string | null): number | null {
  const source = readFileSafe(path.join(cwd, rel));
  if (source === null) return null;
  if (key === null) return countLines(source);
  const parsed = parseFunctions(source, rel);
  if (!parsed.ok) return null;
  return parsed.functions.find((fn) => fn.key === key)?.length ?? null;
}

function describe(item: GrowthItem): string {
  if (item.skip) {
    const from = item.oldValue === null ? '' : `，原 maxLines ${item.oldValue}`;
    return `${item.rel} skip:true（新增整文件豁免${from}）`;
  }
  const target =
    item.key === null ? `${item.rel} maxLines` : `${item.rel} functions["${item.key}"].maxLines`;
  const change =
    item.oldValue === null ? `新增 ${item.newValue}` : `${item.oldValue} → ${item.newValue}`;
  return `${target}（${change}）`;
}

export function judgeGrowth(
  item: GrowthItem,
  { taskCode, actual }: { taskCode: string | null; actual: number | null },
): string | null {
  const head = `size-exempt 新增/放大：${describe(item)}`;
  if (!taskCode) {
    return `${head} 无当前任务短码（无 active 流水线任务），新增/放大一律失败；如确需登记请设置 ${TASK_OVERRIDE_ENV}=<任务短码>`;
  }
  if (item.task !== taskCode) {
    return `${head} task "${item.task ?? ''}" 不等于当前任务短码 "${taskCode}"`;
  }
  if (item.skip) return null;
  if (actual !== item.newValue) {
    return `${head} maxLines 必须等于实际行数 ${actual ?? '（无法计算）'}`;
  }
  return null;
}

function loadBaseExempt(cwd: string, base: string): { data?: ExemptData; error?: string } {
  const listed = runGit(cwd, ['ls-tree', '--name-only', base, '--', SIZE_EXEMPT_FILE]);
  if (!listed.ok)
    return { error: `无法读取 base 文件列表：${listed.stderr.trim() || 'git ls-tree 失败'}` };
  if (!listed.stdout.trim()) return { data: { files: {} } };
  const text = readBaseFile(cwd, base, SIZE_EXEMPT_FILE);
  if (text === null) return { error: `无法读取 base 版本的 ${SIZE_EXEMPT_FILE}` };
  try {
    return { data: JSON.parse(text) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { error: `base 版本的 ${SIZE_EXEMPT_FILE} JSON 非法：${message}` };
  }
}

// 返回 { error } 表示无法判定（调用方失败关闭），否则 { failures, taskCode, checked }。
export function checkExemptGrowth(
  cwd: string,
  base: string,
  env: NodeJS.ProcessEnv = process.env,
):
  | { error: string; failures?: undefined; taskCode?: undefined; checked?: undefined }
  | { error?: undefined; failures: string[]; taskCode: string | null; checked: number } {
  const baseState = loadBaseExempt(cwd, base);
  if (baseState.error) return { error: `size-exempt 防放大无法对比 base：${baseState.error}` };
  const current = readJsonSafe(path.join(cwd, SIZE_EXEMPT_FILE), { files: {} });
  const { code: taskCode } = resolveTaskCode(cwd, env);
  const growth = listGrowth(current, baseState.data || {});
  const failures: string[] = [];
  for (const item of growth) {
    const actual = item.skip ? null : actualLines(cwd, item.rel, item.key);
    const reason = judgeGrowth(item, { taskCode, actual });
    if (reason) failures.push(reason);
  }
  return { failures, taskCode, checked: growth.length };
}
