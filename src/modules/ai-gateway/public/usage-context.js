/*
 * 旧 HTTP 访问日志上下文门面：绑定旧 alerts/usage 计数；
 * 3.0 使用 usage-context-core.js 注入 3.0 计数与通知 seam。
 */
import { recordAiGatewayFailure } from '../alerts.js';
import { recordAiUsage } from '../usage/index.js';
import {
  createAiGatewayFailureReporter as createAiGatewayFailureReporterCore,
  recordGatewayUsage as recordGatewayUsageCore,
} from './usage-context-core.js';

export {
  applyAiUsage,
  gatewayFailureFields,
  recordGatewayCandidate,
  recordGatewayError,
  recordGatewayRequestBody,
  recordGatewayUpstreamKey,
  setUpstreamContext,
} from './usage-context-core.js';

export function recordGatewayUsage(options) {
  return recordGatewayUsageCore({ ...options, recordUsage: recordAiUsage });
}

export function createAiGatewayFailureReporter(options) {
  return createAiGatewayFailureReporterCore({
    ...options,
    notifyFailure: recordAiGatewayFailure,
  });
}
