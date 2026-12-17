/*
 * 插件领域服务门面：组合 repository/状态/沙箱执行器/管理操作/公开执行。
 * 由组合根注入 db、可注入时钟/logger/spawnImpl/auditWriter（测试用 fake clock 与 spy）。
 */
import { moduleLogger } from '../../infra/logger.js';
import type { PlatformDatabase } from '../../types/db.js';
import { createPluginRuntimeState } from './state.js';
import { createPluginRunner } from './runner.js';
import { listPluginRows, summaryOfRow } from './repository.js';
import { detailOf } from './service-context.js';
import type { PluginServiceContext, PluginAuditWriterLike } from './service-context.js';
import {
  disablePlugin,
  dryRunPlugin,
  enablePlugin,
  installPlugin,
  setPluginBindings,
  uninstallPlugin,
  updatePlugin,
} from './service-admin.js';
import type {
  BindingsResult,
  DryRunServiceResult,
  EnableResult,
  InstallResult,
  UninstallResult,
  UpdateResult,
} from './service-admin.js';
import { applyRulesTransform, recordMappingFailure } from './service-public.js';
import { officialPluginExample } from './official.js';
import type { PluginDetail, PluginInput, PluginOfficialExample, PluginSummary } from './types.js';

export interface CreatePluginsServiceOptions {
  db: PlatformDatabase;
  clock?: () => number;
  logger?: unknown;
  auditWriter?: PluginAuditWriterLike | null;
  spawnImpl?: unknown;
  tmpRoot?: string;
}

export interface PluginsService {
  list(): PluginSummary[];
  get(id: string): PluginDetail;
  officialExample(): PluginOfficialExample;
  install(body: unknown): InstallResult;
  update(id: string, body: unknown): UpdateResult;
  setBindings(id: string, body: unknown): BindingsResult;
  enable(id: string, body: unknown): EnableResult;
  disable(id: string, body: unknown): EnableResult;
  uninstall(id: string): UninstallResult;
  dryRun(id: string, body: unknown): Promise<DryRunServiceResult>;
  applyRulesTransform(aggregateId: number, input: PluginInput): Promise<string | null>;
  recordMappingFailure(aggregateId: number): null;
  dispose(): Promise<void>;
}

export function createPluginsService(options: CreatePluginsServiceOptions): PluginsService {
  const db = options.db;
  if (!db) throw new Error('createPluginsService 需要 db');
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const state = createPluginRuntimeState({ clock });
  const runner = createPluginRunner({
    state,
    spawnImpl: options.spawnImpl,
    tmpRoot: options.tmpRoot,
  });
  const ctx: PluginServiceContext = {
    db,
    clock,
    state,
    runner,
    logger: moduleLogger('plugins', options.logger),
    auditWriter: options.auditWriter ?? null,
  };
  return {
    list: () => listPluginRows(db).map(summaryOfRow),
    get: (id: string) => detailOf(ctx, id),
    officialExample: () => officialPluginExample(),
    install: (body: unknown) => installPlugin(ctx, body),
    update: (id: string, body: unknown) => updatePlugin(ctx, id, body),
    setBindings: (id: string, body: unknown) => setPluginBindings(ctx, id, body),
    enable: (id: string, body: unknown) => enablePlugin(ctx, id, body),
    disable: (id: string, body: unknown) => disablePlugin(ctx, id, body),
    uninstall: (id: string) => uninstallPlugin(ctx, id),
    dryRun: (id: string, body: unknown) => dryRunPlugin(ctx, id, body),
    applyRulesTransform: (aggregateId: number, input: PluginInput) =>
      applyRulesTransform(ctx, aggregateId, input),
    recordMappingFailure: (aggregateId: number) => recordMappingFailure(ctx, aggregateId),
    dispose: () => runner.dispose(),
  };
}
