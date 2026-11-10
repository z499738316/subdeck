import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VISUAL_DIR } from './r1-helpers';

/*
 * 每轮 E2E 开始前重建视觉目录：上一轮的 manifest.json 与全部 PNG 一并删除，
 * 避免 captureShot 跨轮追加导致条目数漂移。
 * 默认目录 <repo>/.claude/pipeline/visual（已 gitignored），E2E_VISUAL_DIR 仍可覆盖。
 */
export default async function globalSetup(): Promise<void> {
  const target = path.resolve(VISUAL_DIR);
  const repoRoot = path.resolve(import.meta.dirname, '..');
  if (target === path.parse(target).root || target === repoRoot || target === os.homedir()) {
    throw new Error(`拒绝清理不安全的视觉目录：${target}`);
  }
  if (repoRoot.startsWith(`${target}${path.sep}`)) {
    throw new Error(`视觉目录不能是仓库根目录的祖先：${target}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
}
