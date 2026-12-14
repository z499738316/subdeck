/*
 * TVBox 归一化/合并/构建私有目录桥（S6-6b-2）：把既有 config/、normalize/、merge/
 * 私有目录符号集中转出，供 core/ 内其他文件引用。本文件只做 import/re-export，
 * 不含领域逻辑；它同时是这三个私有目录的唯一 owner（PRIVATE_DIRS）。
 */
export { buildConfigFromSpec } from '../config/build.js';
export {
  TVBOX_DEFAULT_OPTIONS,
  TVBOX_MAX_SOURCES,
  TVBOX_SPEC_VERSION,
  normalizeTvboxSpec,
} from '../normalize/spec.js';
export { collectTvboxWarnings } from '../normalize/warnings.js';
export { normalizeMultiRepoChildren } from '../normalize/multi-repo.js';
export { resolveRelativeTvboxUrls } from '../normalize/urls.js';
export { mergeSites, prepareSource } from '../merge/sites.js';
export { mergeTopLevel } from '../merge/top-level.js';
