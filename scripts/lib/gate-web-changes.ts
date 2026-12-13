// gate:dev 条件步骤：判定相对门禁 base 是否改动了 web/（S2c AC-04）。
// 只被 scripts/lib/gate-steps.ts 与单测调用。base 解析与指纹共用 resolveGateBase，不另立口径。
import { spawnSync } from 'node:child_process';
import { resolveGateBase } from './gate-fingerprint.ts';

export const WEB_PREFIX = 'web/';
// 契约生成类型没有 UI 运行时效果；单独变化不触发布局自检。
export const UI_IGNORED_PATHS = new Set(['web/src/lib/contracts/generated.ts']);
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

function listPaths(
  cwd: string,
  args: string[],
): { ok: true; paths: string[]; error?: string } | { ok: false; paths?: string[]; error: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT });
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : String(result.stderr || '').trim();
    return { ok: false, error: `git ${args.join(' ')} 失败：${detail}` };
  }
  return { ok: true, paths: String(result.stdout).split('\0').filter(Boolean) };
}

// 改动集合 = base..HEAD 已提交 ∪ 工作区相对 HEAD ∪ 暂存区 ∪ 未跟踪且未忽略；
// --no-renames 让重命名拆成“删旧 + 加新”，源/目标路径都参与判定。
const SOURCES = (base: string): string[][] => [
  ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'],
  ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'],
  ['diff', '--cached', '--name-only', '--no-renames', '-z', '--'],
  ['ls-files', '--others', '--exclude-standard', '-z'],
];

/**
 * 返回 { ok: true, base, source, files } 或 { ok: false, error }；不抛异常。
 * files 为 web/ 下的改动路径（去重、排序）。
 */
export function detectWebChanges({
  cwd,
  env = process.env,
}: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
}):
  | { ok: true; base: string; source: string; files: string[]; error?: string }
  | { ok: false; base?: string; source?: string; files?: string[]; error: string } {
  const base = resolveGateBase(cwd, env);
  if (!base.ok) return { ok: false, error: base.error };
  const files = new Set<string>();
  for (const args of SOURCES(base.base)) {
    const listed = listPaths(cwd, args);
    if (!listed.ok) return { ok: false, error: listed.error };
    for (const rel of listed.paths) {
      if (rel.startsWith(WEB_PREFIX) && !UI_IGNORED_PATHS.has(rel)) files.add(rel);
    }
  }
  return { ok: true, base: base.base, source: base.source, files: [...files].sort() };
}

/** 条件步骤判定：判断不了时宁可多跑（run: true），并给出可打印的原因。 */
export function decideWebStep({
  cwd,
  env = process.env,
  name = 'ui:check',
}: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  name?: string;
}): { run: boolean; message: string } {
  const detected = detectWebChanges({ cwd, env });
  if (!detected.ok) {
    return { run: true, message: `${name}：无法判定 web/ 改动（${detected.error}），照常执行` };
  }
  const where = `相对 base ${detected.base.slice(0, 7)}（来源 ${detected.source}）`;
  if (detected.files.length === 0) {
    return { run: false, message: `${name} 跳过：${where}未改动 web/` };
  }
  return { run: true, message: `${name}：${where}检测到 ${detected.files.length} 个 web/ 改动` };
}
