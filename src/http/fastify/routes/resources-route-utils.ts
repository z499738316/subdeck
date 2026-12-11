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

/** Fastify reply seam：本文件只使用这些响应成员（运行期由 Fastify 注入）。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

/** 并发冲突 seam：服务层返回 conflict/currentRevision 时转 412。 */
interface ConflictResult {
  conflict?: unknown;
  currentRevision?: unknown;
}

export function setEtag(reply: RouteReply, revision: unknown) {
  reply.header('ETag', `"rev-${Number(revision) || 1}"`);
}

export function conflictOrThrow<T extends ConflictResult>(reply: RouteReply, result: T): T {
  if (result?.conflict) {
    throw preconditionFailed(reply, Number(result.currentRevision) || 1);
  }
  return result;
}

export function paramsId(request: { params?: Record<string, string> }) {
  return Number(request.params.id);
}

export function paramsKeyId(request: { params?: Record<string, string> }) {
  return Number(request.params.keyId);
}

export function requestMeta(request: unknown) {
  return {
    request,
    username: '',
  };
}
