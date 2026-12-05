/*
 * 旧 HTTP 网关 runtime 绑定：把旧 db/crypto/settings/通知/预算实现注入 getway core。
 * 只被旧 dispatch / service 门面使用；3.0-B5a 使用 b5a 自己的 runtime。
 */
import { findResourceById } from '../../db.js';
import {
  readAiThinkingMinMaxTokens,
  readAiThinkingMode,
  readAiThinkingOverride,
} from '../../settings.js';
import { recordAiGatewayFailure } from './alerts.js';
import { signVideoId, verifyVideoId } from './providers/video.js';
import { legacyGatewayState } from './state.js';
import {
  hasEnabledKey,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  selectUpstreamKeys,
} from './upstream-keys.js';
import {
  assertNonChatAggregateBudget,
  budgetHttpError,
  checkBudgetScope,
  recordAiUsage,
} from './usage/index.js';

function readThinking() {
  return {
    override: readAiThinkingOverride(),
    mode: readAiThinkingMode(),
    minMaxTokens: readAiThinkingMinMaxTokens(),
  };
}

export function createLegacyGatewayRuntime(overrides = {}) {
  return {
    db: null,
    // 旧测试会替换 globalThis.fetch；运行时动态取，避免模块加载时捕获旧函数。
    fetchImpl: (url, options) => globalThis.fetch(url, options),
    now: Date.now,
    state: legacyGatewayState,
    lookupResource: findResourceById,
    hasEnabledKey,
    selectUpstreamKeys,
    markUpstreamKeyFailure,
    markUpstreamKeySuccess,
    firstEnabledKey: (resourceOrId) => selectUpstreamKeys(resourceOrId)[0] || null,
    checkBudgetScope,
    budgetHttpError,
    assertAggregateBudget: assertNonChatAggregateBudget,
    recordAiUsage,
    recordGatewayFailure: recordAiGatewayFailure,
    readThinking,
    signVideoId: (resourceId, upstreamId, issuedAt, rowIndex, mapping) =>
      signVideoId(resourceId, upstreamId, issuedAt, rowIndex, mapping),
    verifyVideoId: (token, aggregate) => verifyVideoId(token, aggregate),
    ...overrides,
  };
}
