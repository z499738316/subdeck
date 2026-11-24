import { moduleLogger } from '../../../infra/logger.js';
import {
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_HISTORY_LIMIT,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_CHECK_RETENTION_DAYS,
  TVBOX_CHANNEL_STORE_LIMIT,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
import { clampText, isoFrom, nowIso, rowToChannel } from './helpers.js';
import { tvboxReasonLabel } from './labels.js';
import { getResourceChannels } from './queries.js';
import { createTvboxFetchDomain, createTvboxRunDomain } from './shared-deps.js';
import { getTiming } from './timing.js';

/*
 * TVBox 体检 fetch/run 域接线（S6-6b-2 自 src/tvbox-checks.js 移出）。
 * S4-22 的冻结 deps 模式：fetch/run 私有目录不互引、不反向 import 根门面；
 * timing 单例与 LOG_MODULE/checkLogger 经 RUN_DEPS/FETCH_DEPS 注入（活引用）。
 */

const fetchDeps = { probeTvboxTarget: null, reserveHostSlot: null, MAX_REDIRECTS: null };
const LOG_MODULE = 'tvbox-check';
const checkLogger = moduleLogger(LOG_MODULE);
const RUN_DEPS = Object.freeze({
  getTiming,
  clampText,
  nowIso,
  isoFrom,
  tvboxReasonLabel,
  LOG_MODULE,
  checkLogger,
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_CHECK_HISTORY_LIMIT,
  TVBOX_CHECK_RETENTION_DAYS,
  TVBOX_SAMPLE_PER_LIST,
  TVBOX_SAMPLE_MAX,
  TVBOX_CHANNEL_STORE_LIMIT,
});
const {
  buildTvboxUniverse,
  extractTvboxTargets,
  analyzeTvboxTargetUrl,
  publicRun,
  getActiveRunState,
  activeRuns,
  latestRunRow,
  latestCheckRows,
  startTvboxCheckRun,
  getTvboxCheckRun,
  cancelTvboxCheckRun,
  listTvboxCheckRuns,
  probeChannel,
  shouldNotifyTvboxRun,
  buildTvboxNotification,
  notifyCompletedRun,
  purgeTvboxCheckData,
  markInterruptedTvboxRuns,
  stopTvboxChecks,
  startTvboxChecks,
} = createTvboxRunDomain(RUN_DEPS, fetchDeps);

const FETCH_DEPS = Object.freeze({
  getTiming,
  clampText,
  DEFAULT_TVBOX_UA,
  tvboxReasonLabel,
  extractTvboxTargets,
  getResourceChannels,
  rowToChannel,
});
const {
  probeTvboxTarget,
  reserveHostSlot,
  MAX_REDIRECTS,
  parseTvboxLiveList,
  parseM3u,
  parseTxt,
  judgeJsonTarget,
  judgeLiveTarget,
  previewTvboxTemplates,
} = createTvboxFetchDomain(FETCH_DEPS);
// fetch 工厂产出后回填共享引用；同一事实源，无第二实现。
Object.assign(fetchDeps, { probeTvboxTarget, reserveHostSlot, MAX_REDIRECTS });

export {
  analyzeTvboxTargetUrl,
  buildTvboxNotification,
  buildTvboxUniverse,
  cancelTvboxCheckRun,
  extractTvboxTargets,
  getTvboxCheckRun,
  listTvboxCheckRuns,
  markInterruptedTvboxRuns,
  parseTvboxLiveList,
  previewTvboxTemplates,
  probeTvboxTarget,
  purgeTvboxCheckData,
  startTvboxCheckRun,
  startTvboxChecks,
  stopTvboxChecks,
};

export { activeRuns, getActiveRunState, latestCheckRows, latestRunRow, publicRun };

export const __test = {
  analyzeTvboxTargetUrl,
  extractTvboxTargets,
  parseM3u,
  parseTxt,
  judgeJsonTarget,
  judgeLiveTarget,
  shouldNotifyTvboxRun,
  probeChannel,
  getResourceChannels,
  notifyCompletedRun,
};
