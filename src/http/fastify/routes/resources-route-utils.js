/* B3b resources 路由公共 helper（响应/ETag/审计/Location）。 */
import { preconditionFailed } from '../../../modules/b3b/etag.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';

export { adminUsername, sendCreated, sendData, sendList, sendNoContent, writeAudit };

export function setEtag(reply, revision) {
  reply.header('ETag', `"rev-${Number(revision) || 1}"`);
}

export function conflictOrThrow(reply, result) {
  if (result?.conflict) {
    throw preconditionFailed(reply, Number(result.currentRevision) || 1);
  }
  return result;
}

export function paramsId(request) {
  return Number(request.params.id);
}

export function paramsKeyId(request) {
  return Number(request.params.keyId);
}

export function requestMeta(request) {
  return {
    request,
    username: '',
  };
}
