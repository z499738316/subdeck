/*
 * family 探测接线（S6-6b-3）：FAMILY_CHECK_* 上限与 assertFamilyUrl 由本文件经冻结
 * deps 注入 ../probe/，工厂只在导入期调用一次；公共签名保持
 * (url, { allowPrivate = false } = {})。只读 GET/每跳重验等语义在 probe 域内不变。
 */
import {
  FAMILY_CHECK_MAX_BYTES,
  FAMILY_CHECK_MAX_REDIRECTS,
  FAMILY_CHECK_TIMEOUT_MS,
} from './constants.js';
import { createFamilyProbe } from './shared-deps.js';
import { assertFamilyUrl } from './url-safety.js';

const FAMILY_PROBE_DEPS = Object.freeze({
  FAMILY_CHECK_TIMEOUT_MS,
  FAMILY_CHECK_MAX_BYTES,
  FAMILY_CHECK_MAX_REDIRECTS,
  assertFamilyUrl,
});
const { probeFamilyUrl: probeFamilyUrlImpl } = createFamilyProbe(FAMILY_PROBE_DEPS);

export async function probeFamilyUrl(url, { allowPrivate = false } = {}) {
  return probeFamilyUrlImpl(url, { allowPrivate });
}
