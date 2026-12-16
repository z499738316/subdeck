import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/*
 * E2E 路径安全：global setup 会递归删除视觉目录，测试服务会向 DATA_DIR 写夹具。
 * 两个路径都可能被外部环境变量覆盖，这里统一拒绝仓库根/家目录/文件系统根及其祖先，
 * 并把允许范围收紧到“仓库内子目录 / 系统临时目录子目录”，避免误删或误写生产数据。
 */

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * 校验视觉目录可安全删除：只允许仓库内子目录或系统临时目录子目录。
 * 返回解析后的绝对路径（不创建、不删除）。
 */
export function assertSafeVisualDir(
  target: string,
  repoRoot: string,
  tmpRoot: string = os.tmpdir(),
): string {
  const resolved = path.resolve(target);
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedTmp = path.resolve(tmpRoot);
  const resolvedHome = path.resolve(os.homedir());
  if (resolved === path.parse(resolved).root) {
    throw new Error(`拒绝清理文件系统根目录：${resolved}`);
  }
  if (resolved === resolvedHome) {
    throw new Error(`拒绝清理家目录：${resolved}`);
  }
  if (isInside(resolved, resolvedHome)) {
    throw new Error(`视觉目录不能是家目录的祖先：${resolved}`);
  }
  if (resolved === resolvedRepo) {
    throw new Error(`拒绝清理仓库根目录：${resolved}`);
  }
  if (isInside(resolved, resolvedRepo)) {
    throw new Error(`视觉目录不能是仓库根目录的祖先：${resolved}`);
  }
  if (isInside(resolvedRepo, resolved) || isInside(resolvedTmp, resolved)) {
    return resolved;
  }
  throw new Error(
    `拒绝清理仓库与系统临时目录之外的视觉目录：${resolved}（必须是仓库内或 ${resolvedTmp} 下的子目录）`,
  );
}

/**
 * 校验 E2E_DATA_DIR 覆盖值：必须是系统临时目录下的子目录，
 * 防止误把测试夹具写进仓库、家目录或生产 DATA_DIR。返回解析后的绝对路径。
 */
export function assertTempDataDir(target: string, tmpRoot: string = os.tmpdir()): string {
  const resolved = path.resolve(target);
  const resolvedTmp = path.resolve(tmpRoot);
  if (!isInside(resolvedTmp, resolved)) {
    throw new Error(
      `E2E_DATA_DIR 必须是系统临时目录（${resolvedTmp}）下的子目录，实际：${resolved}；` +
        'E2E 临时实例不得写入仓库、家目录或生产数据目录。',
    );
  }
  return resolved;
}

export const UI_CHECK_OWNER_MARKER = '.subdeck-temp-owned';

/** 标记 ui:check 自建临时目录的所有权（供 teardown 仅清理自身创建目录）。 */
export function markUiCheckOwnedDir(dir: string, role: string): void {
  fs.writeFileSync(
    path.join(dir, UI_CHECK_OWNER_MARKER),
    `${JSON.stringify({ version: 1, kind: 'ui-check', role, pid: process.pid })}\n`,
  );
}

/** 仅当目录位于系统临时目录内、名称为 ui-check 前缀、非 symlink 且带 ui-check 所有权标记时返回 true。 */
export function isOwnedUiCheckDir(dir: string, tmpRoot: string = os.tmpdir()): boolean {
  if (typeof dir !== 'string' || !dir) return false;
  const resolved = path.resolve(dir);
  const root = path.resolve(tmpRoot);
  if (resolved === root || !isInside(root, resolved)) return false;
  if (!path.basename(resolved).startsWith('subdeck-uicheck-')) return false;
  try {
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const markerPath = path.join(resolved, UI_CHECK_OWNER_MARKER);
    const markerStat = fs.lstatSync(markerPath);
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) return false;
    const info = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { kind?: unknown };
    return Boolean(info && typeof info === 'object' && info.kind === 'ui-check');
  } catch {
    return false;
  }
}

export function removeOwnedUiCheckDir(dir: string, tmpRoot: string = os.tmpdir()): boolean {
  if (!isOwnedUiCheckDir(dir, tmpRoot)) return false;
  try {
    fs.rmSync(path.resolve(dir), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
