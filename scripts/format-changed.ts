#!/usr/bin/env node
// 只格式化变更集；base 即不干净的存量文件默认跳过（避免巨型 diff）。
// 研发必须 review 本命令产生的 diff。
import fs from 'node:fs';
import path from 'node:path';
import {
  listBaseFiles,
  listChangedFiles,
  readFileSafe,
  readJsonSafe,
  resolveBase,
} from './lib/gate-common.ts';
import { formatText, isFormatCandidate } from './lib/format-scope.ts';

function loadExemptions(cwd: string): Record<string, string> {
  const data = readJsonSafe<{ files?: Record<string, string> }>(
    path.join(cwd, '.quality/format-exempt.json'),
    { files: {} },
  );
  return data.files && typeof data.files === 'object' ? data.files : {};
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) {
    console.error(`format 无法确定 base：${baseResult.error}`);
    process.exit(2);
  }
  const baseFilesResult = listBaseFiles(cwd, baseResult.base);
  if (!baseFilesResult.ok) {
    console.error(`format 无法读取 base 文件列表：${baseFilesResult.error}`);
    process.exit(2);
  }
  const changed = listChangedFiles(cwd, baseResult.base);
  if (!changed.ok) {
    console.error(`format 无法读取变更集：${changed.error}`);
    process.exit(2);
  }
  const exemptions = loadExemptions(cwd);
  const candidates = changed.files.filter((rel) => isFormatCandidate(rel));
  let written = 0;
  let skipped = 0;
  for (const rel of candidates) {
    const absolute = path.join(cwd, rel);
    let stat;
    try {
      stat = fs.lstatSync(absolute);
    } catch {
      continue;
    }
    // 拒绝 symlink / 非普通文件，避免 format 跟随链接写穿到仓库外。
    if (!stat.isFile()) {
      skipped += 1;
      console.log(`跳过（非普通文件或 symlink）：${rel}`);
      continue;
    }
    const source = readFileSafe(absolute);
    if (source === null) continue;
    const isNew = !baseFilesResult.files.has(rel);
    if (!isNew && exemptions[rel]) {
      skipped += 1;
      console.log(`跳过（格式豁免）：${rel}`);
      continue;
    }
    const formatted = await formatText(source, absolute);
    if (formatted !== source) {
      fs.writeFileSync(absolute, formatted);
      written += 1;
      console.log(`已格式化：${rel}`);
    }
  }
  console.log(
    `format 完成：检查 ${candidates.length} 个文件，写入 ${written} 个，跳过 ${skipped} 个。`,
  );
  if (written) console.log('请 review diff 后再提交。');
}

main().catch((e) => {
  console.error(`format 执行异常：${e.message}`);
  process.exit(2);
});
