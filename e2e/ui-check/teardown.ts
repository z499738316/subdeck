import fs from 'node:fs';
import path from 'node:path';

/** 清理 ui:check 临时目录：只删除名称带 subdeck-uicheck- 前缀的目录（报告目录由入口脚本读取后删除）。 */
export default async function uiCheckGlobalTeardown(): Promise<void> {
  for (const dir of [process.env.E2E_DATA_DIR, process.env.UICHECK_VISUAL_DIR]) {
    if (dir && path.basename(dir).startsWith('subdeck-uicheck-')) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
