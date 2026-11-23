import fs from 'node:fs';
import path from 'node:path';
import { VISUAL_DIR } from './helpers/e2e-helpers';
import { assertSafeVisualDir } from './path-safety';

/*
 * 每轮 E2E 开始前重建视觉目录：上一轮的 manifest.json 与全部 PNG 一并删除，
 * 避免 captureShot 跨轮追加导致条目数漂移。
 * 默认目录 <repo>/.claude/pipeline/visual（已 gitignored），E2E_VISUAL_DIR 仍可覆盖，
 * 但只允许仓库内子目录或系统临时目录子目录，且拒绝仓库根/家目录/根目录及其祖先。
 */
export default async function globalSetup(): Promise<void> {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const target = assertSafeVisualDir(VISUAL_DIR, repoRoot);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
}
