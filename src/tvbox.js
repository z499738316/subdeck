/*
 * TVBox 配置解析/校验/远程拉取/构建（S6-6b-2 门面化）。
 * 实现整迁 src/modules/tvbox/core/：json（明文/2423/Base64/宽松 JSON）、validate
 * （结构校验/多仓归一化）、fetch（fetchRemoteText 安全链/assertSafeUrl）、build
 * （构建编排与冻结 deps）。本文件只做 re-export，公共导出名称/typeof/arity 不变；
 * modules/tvbox/{config,normalize,merge}/ 的 owner 移交 core/shared-deps.js，
 * modules/tvbox-aggregates/index/（原 modules/tvbox/index/）仍反向引用本门面。
 */
export { isBlockedHostname, isPrivateIp } from './modules/tvbox/core/index.js';
export {
  TVBOX_DEFAULT_OPTIONS,
  TVBOX_MAX_SOURCES,
  TVBOX_SPEC_VERSION,
  collectTvboxWarnings,
  normalizeTvboxSpec,
  resolveRelativeTvboxUrls,
  TVBOX_MAX_BYTES,
  TVBOX_FETCH_TIMEOUT_MS,
  TVBOX_MAX_EXPANDED_SOURCES,
  decodeTvboxPayload,
  parseJsonDocument,
  parseTvboxJson,
  parseTvboxSpecContent,
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  validateTvboxConfig,
  buildTvboxConfig,
  assertSafeUrl,
  fetchRemoteText,
} from './modules/tvbox/core/index.js';
