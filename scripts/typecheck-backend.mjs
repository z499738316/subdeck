#!/usr/bin/env node
// 后端类型检查门禁：TS 7.0.2（@typescript/native）+ allowJs + noImplicitAny。
// 批次 4b 起 checkJs:false：只检查已迁移的 .ts；未迁移 JS 由 allowJs 作为模块依赖载入但不检查。
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = process.cwd();
const TSC = path.join(
  ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
);

const version = spawnSync(TSC, ['-v'], { encoding: 'utf8' });
const versionText = `${version.stdout || ''}${version.stderr || ''}`.trim();
if (version.status !== 0 || !versionText.includes('7.0.2')) {
  console.error(`typecheck:backend 需要 TypeScript 7.0.2，实际：${versionText || '无法执行 tsc'}`);
  process.exit(2);
}

console.log(`typecheck:backend：${versionText}（配置 tsconfig.backend.json）`);

const result = spawnSync(TSC, ['-p', 'tsconfig.backend.json', '--noEmit'], {
  cwd: ROOT,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
