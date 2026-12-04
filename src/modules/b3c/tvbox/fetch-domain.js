/* TVBox fetch 域接线：把注入的 fetch/SSRF seam 组装成重定向探测与直播解析。 */
import { fetchTvboxWithRedirects } from './fetch.js';
import { judgeTvboxBody } from './judge.js';
import { parseTvboxLiveList } from './live-parse.js';

export function createTvboxFetchDomain(deps) {
  const fetchDeps = {
    ...deps,
    judgeTvboxBody,
    parseTvboxLiveList: (text) => parseTvboxLiveList(text, deps),
  };
  return {
    fetchWithRedirects: (target, options) => fetchTvboxWithRedirects(target, options, fetchDeps),
    parseTvboxLiveList: fetchDeps.parseTvboxLiveList,
  };
}
