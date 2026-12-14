// 路径安全：realpath 归一化、拒绝符号链接、输入/输出/manifest 包含关系校验。
import fs from 'node:fs';
import path from 'node:path';

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathSafetyError';
  }
}

function lstatOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

/** 逐段 lstat；任何已存在的符号链接都拒绝，避免写入被重定向。 */
export function assertNoSymlink(target: string, label: string | undefined): void {
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  let current = root;
  const relative = absolute.slice(root.length);
  for (const segment of relative.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      throw new PathSafetyError(`${label} 路径包含符号链接，拒绝`);
    }
  }
}

export function assertNoSymlinkPath(target: string, label: string): string {
  assertNoSymlink(target, label);
  return path.resolve(target);
}

/**
 * 归一化路径：
 * - 已存在：realpath（并已拒绝符号链接）；
 * - 不存在：父目录必须存在，返回 realpath(父目录)/basename。
 */
export function resolveSafePath(
  raw: unknown,
  { label, mustExist = false }: { label?: string; mustExist?: boolean } = {},
): string {
  const absolute = path.resolve(String(raw));
  assertNoSymlink(absolute, label);
  const stat = lstatOrNull(absolute);
  if (stat) return fs.realpathSync(absolute);
  if (mustExist) throw new PathSafetyError(`${label} 不存在`);
  const missing: string[] = [];
  let ancestor = path.dirname(absolute);
  let ancestorStat = lstatOrNull(ancestor);
  while (!ancestorStat) {
    missing.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new PathSafetyError(`${label} 的父目录不存在`);
    ancestor = parent;
    ancestorStat = lstatOrNull(ancestor);
  }
  if (!ancestorStat.isDirectory()) throw new PathSafetyError(`${label} 的父目录不是目录`);
  return path.join(fs.realpathSync(ancestor), ...missing, path.basename(absolute));
}

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** manifest 只能落在 out 内，且不能覆盖源库/夹具 DB/key 或 out 目录本身。 */
export function assertManifestPlacement({
  manifestPath,
  out,
  sourcePath,
}: {
  manifestPath: string;
  out: string;
  sourcePath: string;
}): void {
  if (manifestPath === out) throw new PathSafetyError('manifest 不能是输出目录本身');
  if (!isInside(out, manifestPath)) {
    throw new PathSafetyError('manifest 必须位于输出目录内');
  }
  const forbidden = new Set([
    sourcePath,
    path.join(out, 'subdeck.db'),
    path.join(out, 'secret.key'),
  ]);
  if (forbidden.has(manifestPath)) {
    throw new PathSafetyError('manifest 不能覆盖源库或夹具文件');
  }
}

/** 源库不能位于输出目录内，否则 --force 替换输出目录会删掉源。 */
export function assertSourceOutsideOut({
  sourcePath,
  out,
}: {
  sourcePath: string;
  out: string;
}): void {
  if (isInside(out, sourcePath)) {
    throw new PathSafetyError('源库不能位于输出目录内');
  }
}
