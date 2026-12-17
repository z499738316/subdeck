import { removeOwnedUiCheckDir } from '../path-safety.ts';

/** 清理 ui:check 临时目录：只删除带 ui-check 所有权标记、位于系统临时目录且非符号链接的自建目录。 */
export default async function uiCheckGlobalTeardown(): Promise<void> {
  for (const dir of [process.env.E2E_DATA_DIR, process.env.UICHECK_VISUAL_DIR]) {
    if (!dir) continue;
    removeOwnedUiCheckDir(dir);
  }
}
