/*
 * 设置写更新私有目录桥（S6-6b-1）。只做 import/re-export，不含领域逻辑；
 * 同时是 src/modules/settings/update/ 的唯一 owner（PRIVATE_DIRS）。
 */
export {
  updateSettingsWithDeps,
  updateAiConfigWithDeps,
  updateAutomationWithDeps,
} from '../update/update.js';
export type { SettingsWriteDeps } from '../update/update.js';
