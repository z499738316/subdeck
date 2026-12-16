import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 清理 E2E 临时 DATA_DIR；只有 config 创建并写入 ownership 标记的目录才删除。 */
export default async function globalTeardown() {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) return;
  try {
    const resolved = path.resolve(dataDir);
    const tmpRoot = path.resolve(os.tmpdir());
    if (!resolved.startsWith(`${tmpRoot}${path.sep}`)) return;
    if (!path.basename(resolved).startsWith('subdeck-r1-e2e-')) return;
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    if (!fs.existsSync(path.join(resolved, '.subdeck-e2e-owned'))) return;
    fs.rmSync(resolved, { recursive: true, force: true });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'Error';
    if (code !== 'ENOENT') console.warn(`[e2e] globalTeardown 清理临时 DATA_DIR 失败（${code}）`);
  }
}
