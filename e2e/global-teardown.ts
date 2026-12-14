import fs from 'node:fs';
import path from 'node:path';

/** 清理 E2E 临时 DATA_DIR；只有 config 创建并写入 ownership 标记的目录才删除。 */
export default async function globalTeardown() {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir || !dataDir.includes('subdeck-r1-e2e-')) return;
  if (!fs.existsSync(path.join(dataDir, '.subdeck-e2e-owned'))) return;
  fs.rmSync(dataDir, { recursive: true, force: true });
}
