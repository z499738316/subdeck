/* B3b resources 管理服务装配：只建 ctx 与绑定操作，业务在 operations/。 */
import { BEHAVIORS, FORMATS, KINDS } from './constants.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from './intervals.js';
import { normalizeAiModelConfig as normalizeAiModelConfigBase } from './ai-config/model-config.js';
import { buildNormalizeDeps } from './normalize.js';
import { createVersionStore } from './versions.js';
import { createKeyTestRunner } from './ai.js';
import {
  availability,
  budget,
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

/** 3.0 管理端只做表达式可求值校验，不读取 holidays 库；缺省走内置样例日历。 */
function normalizeAiModelConfig(input, existing, options) {
  return normalizeAiModelConfigBase(input, existing, options, {
    loadHolidayCalendar: () => undefined,
  });
}

function buildContext({ db, crypto, fetchImpl, clock, aiTestTimeoutMs }) {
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
} = {}) {
  const ctx = buildContext({ db, crypto, fetchImpl, clock, aiTestTimeoutMs });
  return {
    db,
    list: (query) => list(ctx, query),
    validation: (query) => validation(ctx, query),
    get: (id) => get(ctx, id),
    create: (input) => create(ctx, input),
    update: (id, input, revision) => update(ctx, id, input, revision),
    remove: (id, revision) => remove(ctx, id, revision),
    duplicate: (id) => duplicate(ctx, id),
    availability: (id, query) => availability(ctx, id, query),
    sync: (id, revision) => sync(ctx, id, revision),
    import: (body) => importOnce(ctx, body),
    previewRuleFormat: (query) => ruleFormat(ctx, query),
    listVersions: (id, query) => versionsList(ctx, id, query),
    diffVersions: (id, from, to) => versionsDiff(ctx, id, from, to),
    restoreVersion: (id, versionId, revision) => versionsRestore(ctx, id, versionId, revision),
    revealKey: (id) => reveal(ctx, id),
    budget: (id) => budget(ctx, id),
    listKeys: (id) => keys(ctx, id),
    createKey: (id, input) => keyCreate(ctx, id, input),
    updateKey: (id, keyId, input) => keyUpdate(ctx, id, keyId, input),
    deleteKey: (id, keyId) => keyDelete(ctx, id, keyId),
    orderKeys: (id, ids) => keyOrder(ctx, id, ids),
    testKey: (id, keyId, input) => keyTest(ctx, id, keyId, input),
    updateTvboxTemplates: (id, body, revision) => tvboxUpdate(ctx, id, body, revision),
    previewTvboxTemplates: (id, body) => tvboxPreview(ctx, id, body),
    dispose() {},
  };
}
