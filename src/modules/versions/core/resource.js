import { findResourceById } from '../../../db.js';
import { parsePositiveInt, versionError } from '../shared.js';

/* 版本域资源读取（S6-6b-2 自 src/versions.js 原样移出）。 */

export function requireResource(resourceId) {
  const id = parsePositiveInt(resourceId);
  if (id === null) throw versionError(400, 'invalid_parameter', '请求参数无效');
  const resource = findResourceById(id);
  if (!resource) throw versionError(404, 'resource_not_found', '资源不存在或已删除');
  return resource;
}
