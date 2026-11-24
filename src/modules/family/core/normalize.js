/*
 * family 输入归一化接线（S6-6b-3）：FAMILY_* 上限常量与 host 判定由本文件经冻结
 * deps 注入 ../normalize/，工厂只在导入期调用一次；公共签名保持 (input, existing = null)。
 */
import {
  FAMILY_GROUP_MAX,
  FAMILY_INTERVAL_DEFAULT,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_MIN,
  FAMILY_NAME_MAX,
  FAMILY_URL_MAX,
} from './constants.js';
import { createFamilyNormalize } from './shared-deps.js';
import { isMetadataHost, normalizedHostname } from './url-safety.js';

const FAMILY_NORMALIZE_DEPS = Object.freeze({
  FAMILY_NAME_MAX,
  FAMILY_GROUP_MAX,
  FAMILY_URL_MAX,
  FAMILY_INTERVAL_MIN,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_DEFAULT,
  normalizedHostname,
  isMetadataHost,
});
const { normalizeFamilyServiceInput: normalizeFamilyServiceInputImpl } =
  createFamilyNormalize(FAMILY_NORMALIZE_DEPS);

export function normalizeFamilyServiceInput(input, existing = null) {
  return normalizeFamilyServiceInputImpl(input, existing);
}
