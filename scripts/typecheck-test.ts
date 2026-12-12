#!/usr/bin/env node
// 测试类型检查门禁（批次 8a）：TS 7.0.2（@typescript/native）+ allowJs + noImplicitAny。
// 只检查已迁移的 `.test.ts`（tsconfig.test.json include），未迁移 `.js`/`.mjs` 由 allowJs
// 作为模块依赖载入但不检查（checkJs:false）；测试运行期仍由 Node 26 原生 type stripping。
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
  console.error(`typecheck:test 需要 TypeScript 7.0.2，实际：${versionText || '无法执行 tsc'}`);
  process.exit(2);
}

console.log(`typecheck:test：${versionText}（配置 tsconfig.test.json）`);

const result = spawnSync(TSC, ['-p', 'tsconfig.test.json', '--noEmit'], {
  cwd: ROOT,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
