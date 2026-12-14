#!/usr/bin/env node
// 生成/更新 .quality/format-exempt.json：base 快照中已经不符合 Prettier 的存量文件。
// 只是登记，不格式化；v1 不检查这些文件的逐行格式增量。
import path from 'node:path';
import {
  isExcludedPath,
  listBaseFiles,
  readBaseFile,
  resolveBase,
  writeJsonFile,
} from './lib/gate-common.ts';
import { isFormatCandidate, isFormatted } from './lib/format-scope.ts';

async function main(): Promise<void> {
  const cwd = process.cwd();
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) {
    console.error(`format:baseline 无法确定 base：${baseResult.error}`);
    process.exit(2);
  }
  const baseFiles = listBaseFiles(cwd, baseResult.base);
  if (!baseFiles.ok) {
    console.error(`format:baseline 无法读取 base 文件列表：${baseFiles.error}`);
    process.exit(2);
  }
  const files = [...baseFiles.files]
    .filter(
      (rel) =>
        isFormatCandidate(rel) &&
        !isExcludedPath(rel) &&
        rel !== 'package-lock.json' &&
        !rel.startsWith('.quality/'),
    )
    .sort();
  const entries: Record<string, string> = {};
  let scanned = 0;
  for (const rel of files) {
    const source = readBaseFile(cwd, baseResult.base, rel);
    if (source === null) continue;
    scanned += 1;
    if (!(await isFormatted(source, path.join(cwd, rel)))) {
      entries[rel] = 'base 已不干净；v1 不检查其新增行格式';
    }
  }
  writeJsonFile(path.join(cwd, '.quality/format-exempt.json'), {
    version: 1,
    base: baseResult.base.slice(0, 12),
    generated_at: new Date().toISOString(),
    files: entries,
  });
  console.log(
    `已生成 .quality/format-exempt.json：扫描 ${scanned} 个文件，${Object.keys(entries).length} 个存量文件豁免。`,
  );
  console.log('请 review 后提交；新增文件仍必须通过 Prettier。');
}

main().catch((e) => {
  console.error(`format:baseline 执行异常：${e.message}`);
  process.exit(2);
});
