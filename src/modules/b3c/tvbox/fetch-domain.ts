/* TVBox fetch 域接线：把注入的 fetch/SSRF seam 组装成重定向探测与直播解析。 */
import { fetchTvboxWithRedirects } from './fetch.js';
import { judgeTvboxBody } from './judge.js';
import { parseTvboxLiveList } from './live-parse.js';
import type { TvboxFetchDeps, TvboxFetchOptions, TvboxFetchOutcome } from './fetch.js';
import type { TvboxParsedLive } from './live-parse.js';
import type { TvboxTarget } from './targets.js';
import type { TvboxTiming } from './constants.js';

/** 接线输入：组合根注入的 fetch/SSRF/timing seam（额外字段原样透传）。 */
export interface TvboxFetchDomainInput {
  fetchImpl: TvboxFetchDeps['fetchImpl'];
  assertSafeUrl: TvboxFetchDeps['assertSafeUrl'];
  safeHost(value: unknown): string;
  getTiming(): TvboxTiming;
  clampText(value: unknown, max?: number): string;
  [key: string]: unknown;
}

export interface TvboxFetchDomain {
  fetchWithRedirects(target: TvboxTarget, options?: TvboxFetchOptions): Promise<TvboxFetchOutcome>;
  parseTvboxLiveList(text: unknown): TvboxParsedLive;
}

export function createTvboxFetchDomain(deps: TvboxFetchDomainInput): TvboxFetchDomain {
  const fetchDeps = {
    ...deps,
    judgeTvboxBody,
    parseTvboxLiveList: (text: unknown) => parseTvboxLiveList(text, deps),
  };
  return {
    fetchWithRedirects: (target, options) => fetchTvboxWithRedirects(target, options, fetchDeps),
    parseTvboxLiveList: fetchDeps.parseTvboxLiveList,
  };
}
