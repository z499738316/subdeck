/* B3b resources 管理服务装配：只建 ctx 与绑定操作，业务在 operations/。 */
import { BEHAVIORS, FORMATS, KINDS } from './constants.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from './intervals.js';
import { normalizeAiModelConfig as normalizeAiModelConfigBase } from './ai-config/model-config.js';
import type { AiConfigExisting, AiConfigInput, AiConfigOptions } from './ai-config/model-config.js';
import { buildNormalizeDeps } from './normalize.js';
import { createVersionStore } from './versions.js';
export { cleanupLegacyTtsResources, cleanupLegacyAiFields } from './operations.js';
export { cleanupLegacyVersionPayloads } from './versions.js';
import { createKeyTestRunner } from './ai.js';
import {
  availability,
  create,
  duplicate,
  get,
  importOnce,
  keyCreate,
  keyDelete,
  keyOrder,
  keyTest,
  keyUpdate,
  keys,
  list,
  remove,
  reveal,
  ruleFormat,
  sync,
  tvboxPreview,
  tvboxUpdate,
  update,
  versionsDiff,
  versionsList,
  versionsRestore,
} from './operations.js';
import { validation } from './validation.js';
import { rulesAuditForTool } from './rules-audit.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { B3bCrypto } from '../crypto.js';
import type { NormalizeDeps } from './normalize.js';
import type { VersionStore } from './versions.js';
import type { KeyTestRunner, AiKeyInput, AiKeyTestInput } from './ai.js';
import type { ResourceCreateInput, ResourceListInput, PaginationQuery } from './operations.js';
import type { ValidationQuery } from './validation.js';
import type { AvailabilityOptions } from './availability.js';
import type { ImportPreviewInput, PreviewQuery } from './import-preview.js';
import type { TvboxTemplatesInput } from './tvbox.js';

/** 出站 fetch seam（默认 infra/outbound-http 的 outboundFetch）。 */
export type FetchLike = (
  input: unknown,
  init?: Parameters<typeof outboundFetch>[1],
) => Promise<unknown>;

export interface ResourcesContext {
  db: PlatformDatabase;
  crypto: B3bCrypto;
  fetchImpl: FetchLike;
  clock: () => number;
  normalizeDeps: NormalizeDeps;
  versions: VersionStore;
  keyTests: KeyTestRunner;
}

export interface ResourcesServiceOptions {
  db?: PlatformDatabase;
  crypto?: B3bCrypto;
  fetchImpl?: FetchLike;
  clock?: () => number;
  aiTestTimeoutMs?: number;
}

/** 管理服务对外方法（路由层为 JS，返回值按运行时形状透传）。 */
export interface ResourcesServices {
  db: PlatformDatabase;
  list(query: ResourceListInput): unknown;
  validation(query: ValidationQuery): unknown;
  rulesAudit(id: unknown): unknown;
  get(id: unknown): unknown;
  create(input: ResourceCreateInput): unknown;
  update(id: unknown, input: ResourceCreateInput, revision: unknown): unknown;
  remove(id: unknown, revision: unknown): unknown;
  duplicate(id: unknown): unknown;
  availability(id: unknown, query: AvailabilityOptions): unknown;
  sync(id: unknown, revision: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
  import(body: ImportPreviewInput): Promise<unknown>;
  previewRuleFormat(query: PreviewQuery): unknown;
  listVersions(id: unknown, query: PaginationQuery): unknown;
  diffVersions(id: unknown, from: unknown, to: unknown): unknown;
  restoreVersion(
    id: unknown,
    versionId: unknown,
    revision: unknown,
    options?: {
      onConsistency?: (evidence: {
        contentCacheCleared: number;
        affectedAggregates: number;
        cacheCleanupFailed: boolean;
      }) => void;
    },
  ): unknown;
  revealKey(id: unknown): unknown;
  listKeys(id: unknown): unknown;
  createKey(id: unknown, input: AiKeyInput): unknown;
  updateKey(id: unknown, keyId: unknown, input: AiKeyInput): unknown;
  deleteKey(id: unknown, keyId: unknown): unknown;
  orderKeys(id: unknown, ids: unknown): unknown;
  testKey(id: unknown, keyId: unknown, input: AiKeyTestInput): Promise<unknown>;
  updateTvboxTemplates(id: unknown, body: TvboxTemplatesInput, revision: unknown): unknown;
  previewTvboxTemplates(id: unknown, body: TvboxTemplatesInput): Promise<unknown>;
  dispose(): void;
}

/** 3.0 管理端只做表达式可求值校验，不读取 holidays 库；缺省走内置样例日历。 */
function normalizeAiModelConfig(
  input: AiConfigInput,
  existing: AiConfigExisting | null,
  options: AiConfigOptions,
) {
  return normalizeAiModelConfigBase(input, existing, options, {
    loadHolidayCalendar: (): undefined => undefined,
  });
}

type ResourcesContextInput = {
  db: PlatformDatabase;
  crypto: B3bCrypto;
  fetchImpl: FetchLike;
  clock: () => number;
  aiTestTimeoutMs: number;
};

function buildContext({
  db,
  crypto,
  fetchImpl,
  clock,
  aiTestTimeoutMs,
}: ResourcesContextInput): ResourcesContext {
  return {
    db,
    crypto,
    fetchImpl,
    clock,
    normalizeDeps: buildNormalizeDeps({
      db,
      normalizeAiModelConfig,
      constants: {
        KINDS,
        BEHAVIORS,
        FORMATS,
        normalizeInterval,
        normalizeSourceInterval,
        SOURCE_SYNC_DEFAULT_INTERVAL,
      },
    }),
    versions: createVersionStore({ db, crypto, clock }),
    keyTests: createKeyTestRunner({ timeoutMs: aiTestTimeoutMs, fetchImpl }),
  };
}

export function createResourcesServices({
  db,
  crypto,
  fetchImpl = outboundFetch,
  clock = Date.now,
  aiTestTimeoutMs = 30_000,
}: ResourcesServiceOptions = {}): ResourcesServices {
  if (!db) throw new Error('createResourcesServices 需要 db');
  if (!crypto) throw new Error('createResourcesServices 需要 crypto');
  const ctx = buildContext({ db, crypto, fetchImpl, clock, aiTestTimeoutMs });
  return {
    db,
    list: (query: ResourceListInput) => list(ctx, query),
    validation: (query: ValidationQuery) => validation(ctx, query),
    rulesAudit: (id: unknown) => rulesAuditForTool(ctx.db, id),
    get: (id: unknown) => get(ctx, id),
    create: (input: ResourceCreateInput) => create(ctx, input),
    update: (id: unknown, input: ResourceCreateInput, revision: unknown) =>
      update(ctx, id, input, revision),
    remove: (id: unknown, revision: unknown) => remove(ctx, id, revision),
    duplicate: (id: unknown) => duplicate(ctx, id),
    availability: (id: unknown, query: AvailabilityOptions) => availability(ctx, id, query),
    sync: (id: unknown, revision: unknown, options?: { signal?: AbortSignal }) =>
      sync(ctx, id, revision, options),
    import: (body: ImportPreviewInput) => importOnce(ctx, body),
    previewRuleFormat: (query: PreviewQuery) => ruleFormat(ctx, query),
    listVersions: (id: unknown, query: PaginationQuery) => versionsList(ctx, id, query),
    diffVersions: (id: unknown, from: unknown, to: unknown) => versionsDiff(ctx, id, from, to),
    restoreVersion: (id: unknown, versionId: unknown, revision: unknown, options) =>
      versionsRestore(ctx, id, versionId, revision, options),
    revealKey: (id: unknown) => reveal(ctx, id),
    listKeys: (id: unknown) => keys(ctx, id),
    createKey: (id: unknown, input: AiKeyInput) => keyCreate(ctx, id, input),
    updateKey: (id: unknown, keyId: unknown, input: AiKeyInput) => keyUpdate(ctx, id, keyId, input),
    deleteKey: (id: unknown, keyId: unknown) => keyDelete(ctx, id, keyId),
    orderKeys: (id: unknown, ids: unknown) => keyOrder(ctx, id, ids),
    testKey: (id: unknown, keyId: unknown, input: AiKeyTestInput) => keyTest(ctx, id, keyId, input),
    updateTvboxTemplates: (id: unknown, body: TvboxTemplatesInput, revision: unknown) =>
      tvboxUpdate(ctx, id, body, revision),
    previewTvboxTemplates: (id: unknown, body: TvboxTemplatesInput) => tvboxPreview(ctx, id, body),
    dispose() {},
  };
}
