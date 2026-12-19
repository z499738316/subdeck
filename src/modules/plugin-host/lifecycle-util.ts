/* L2 生命周期服务公共小工具。 */
import type { ServiceContext } from './service-context.js';
import type { HostPluginRecord } from './store.js';

export function nowIso(ctx: ServiceContext): string {
  return new Date(ctx.clock()).toISOString();
}

export function versionOf(record: HostPluginRecord): string {
  return record.manifest.version;
}
