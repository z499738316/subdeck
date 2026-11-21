/*
 * family 归一化域入口（S4-19，owner=src/family.js，prep §0.2）。
 *
 * 根门面定义并 Object.freeze deps 后调用本工厂一次，取回
 * normalizeFamilyServiceInput 实现并以同名薄包装保持公共签名
 * (input, existing = null)。deps 键：FAMILY_NAME_MAX、FAMILY_GROUP_MAX、
 * FAMILY_URL_MAX、FAMILY_INTERVAL_MIN、FAMILY_INTERVAL_MAX、
 * FAMILY_INTERVAL_DEFAULT、normalizedHostname、isMetadataHost——均为根单主
 * 共享项。本目录不反向 import src/family.js，不引用 probe/ 或 render/。
 */
import { normalizeFamilyServiceInput } from './input.js';

export function createFamilyNormalize(deps) {
  return {
    normalizeFamilyServiceInput: (input, existing) =>
      normalizeFamilyServiceInput(deps, input, existing),
  };
}
