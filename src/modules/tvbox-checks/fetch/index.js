/* S4-22 C2：fetch 域组合（deps 由根门面注入，私有目录不反向 import 根、不引用 run/）。 */
import { judgeJsonTarget, judgeLiveTarget } from './judge.js';
import { parseM3u, parseTxt, parseTvboxLiveList } from './live-parse.js';
import { previewTvboxTemplatesWithDeps } from './preview.js';
import { probeTvboxTargetWithDeps } from './probe.js';
import { MAX_REDIRECTS, reserveHostSlot, safeHost, sleep } from './redirects.js';

export function createTvboxFetchDomain(deps) {
  const domain = {
    ...deps,
    parseTvboxLiveList: (text) => parseTvboxLiveList(text, deps),
  };
  function probeTvboxTarget(target, options = {}) {
    return probeTvboxTargetWithDeps(domain, target, options);
  }
  domain.probeTvboxTarget = probeTvboxTarget;
  return {
    MAX_REDIRECTS,
    safeHost,
    sleep,
    reserveHostSlot,
    parseTvboxLiveList: domain.parseTvboxLiveList,
    parseM3u: (text) => parseM3u(text, deps),
    parseTxt: (text) => parseTxt(text, deps),
    judgeJsonTarget,
    judgeLiveTarget: (text) => judgeLiveTarget(text, domain),
    probeTvboxTarget,
    previewTvboxTemplates: previewTvboxTemplatesWithDeps.bind(null, domain),
  };
}
