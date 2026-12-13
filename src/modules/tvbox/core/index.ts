/*
 * TVBox 域私有入口（S6-6b-2）：公共导出 21 项与 base src/tvbox.js 名称/typeof/arity
 * 完全一致；根门面只做本文件 re-export。常量来自 normalize/spec.js 与 core/constants.js，
 * 解析/校验/构建/远程拉取分别位于 core/{json,validate,build,fetch}.ts。
 */
export { isBlockedHostname, isPrivateIp } from '../../../shared/net-guard.js';
export {
  TVBOX_DEFAULT_OPTIONS,
  TVBOX_MAX_SOURCES,
  TVBOX_SPEC_VERSION,
  collectTvboxWarnings,
  normalizeTvboxSpec,
  resolveRelativeTvboxUrls,
} from './shared-deps.js';
export {
  TVBOX_MAX_BYTES,
  TVBOX_FETCH_TIMEOUT_MS,
  TVBOX_MAX_EXPANDED_SOURCES,
} from './constants.js';
export {
  decodeTvboxPayload,
  parseJsonDocument,
  parseTvboxJson,
  parseTvboxSpecContent,
} from './json.js';
export { isTvboxMultiRepo, normalizeTvboxMultiRepoUrls, validateTvboxConfig } from './validate.js';
export { buildTvboxConfig } from './build.js';
export { assertSafeUrl, fetchRemoteText } from './fetch.js';
