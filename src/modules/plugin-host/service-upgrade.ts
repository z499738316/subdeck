/* L2 升级/回滚/检查更新与自动更新入口（门面重导出）。 */
import path from 'node:path';

export type { UpgradeFlags } from './upgrade-helpers.js';
export { upgradePlugin } from './upgrade-flow.js';
export { rollbackPlugin } from './rollback-flow.js';
export { checkUpdatesPlugin } from './update-check.js';
export type { CheckUpdatesResult } from './update-check.js';
export { getConfigCipher } from './store.js';
export { listSubdirs } from './paths.js';
export { path };
