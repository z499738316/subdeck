import fs from 'node:fs';

/** 清理 E2E 临时 DATA_DIR；只删除本进程创建的目录。 */
export default async function globalTeardown() {
  const dataDir = process.env.E2E_DATA_DIR;
  if (dataDir && dataDir.includes('subdeck-r1-e2e-')) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
