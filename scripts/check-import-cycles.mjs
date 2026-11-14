#!/usr/bin/env node
// 全图导入环检查（零依赖，替代 import-x/no-cycle）；npm run lint 内含，也可单独运行。
// 用法：node scripts/check-import-cycles.mjs [根路径...]，默认扫描 server.js、src、scripts、web/src。
import { DEFAULT_ROOTS, findImportCycles, formatCycleReport } from './lib/import-cycles.js';

const roots = process.argv.slice(2);
const report = formatCycleReport(
  findImportCycles(process.cwd(), roots.length ? roots : DEFAULT_ROOTS),
);
if (report.ok) console.log(report.text);
else console.error(report.text);
process.exitCode = report.ok ? 0 : 1;
