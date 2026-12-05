/*
 * 旧 HTTP 模型视图门面：绑定旧资源查找与旧密钥查询；
 * 3.0 使用 models-view.js 注入 3.0 lookup/hasEnabledKey。
 */
import { findResourceById } from '../../db.js';
import { hasEnabledKey } from './upstream-keys.js';
import {
  gatewayModelList as gatewayModelListCore,
  listAiAggregateModels as listAiAggregateModelsCore,
  resolvedAggregateTargets as resolvedAggregateTargetsCore,
  sendGatewayInfo as sendGatewayInfoCore,
  sendModel as sendModelCore,
  sendModels as sendModelsCore,
} from './models-view.js';

export { isPlainObject } from './models-view.js';

export function resolvedAggregateTargets(aggregate) {
  return resolvedAggregateTargetsCore(aggregate, findResourceById);
}

export function listAiAggregateModels(aggregate) {
  return listAiAggregateModelsCore(aggregate, findResourceById, hasEnabledKey);
}

export function gatewayModelList(aggregate) {
  return gatewayModelListCore(aggregate, findResourceById, hasEnabledKey);
}

export function sendModels(res, aggregate) {
  return sendModelsCore(res, aggregate, findResourceById, hasEnabledKey);
}

export function sendModel(res, aggregate, rawModelId) {
  return sendModelCore(res, aggregate, rawModelId, findResourceById, hasEnabledKey);
}

export function sendGatewayInfo(res, aggregate) {
  return sendGatewayInfoCore(res, aggregate, findResourceById);
}
