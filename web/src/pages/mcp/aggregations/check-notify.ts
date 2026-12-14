import { toast } from '@/lib/toast';
import type { CheckOutcome } from '@/components/mcp/check-model';
import type { McpAggregationCheckResponse, McpCheckResponse } from '@/components/mcp/types';
import {
  aggregationCheckToast,
  checkResultToast,
  normalizeAggregationCheckOutcomes,
  normalizeMemberCheckOutcome,
  type AggregationMember,
} from './aggregation-model';

function showToast(summary: ReturnType<typeof checkResultToast>): void {
  if (summary.kind === 'success') toast.success(summary.title, summary.description);
  else if (summary.kind === 'warn') toast.warn(summary.title, summary.description);
  else toast.error(summary.title, summary.description);
}

function aggregationBody(payload: unknown): McpAggregationCheckResponse | undefined {
  return (payload as { data?: McpAggregationCheckResponse } | undefined)?.data;
}

function checkBody(payload: unknown): McpCheckResponse | undefined {
  return (payload as { data?: McpCheckResponse } | undefined)?.data;
}

/** toast 与弹窗/成员反馈共用一次响应；不改调用方的 toast 方式。 */
export function notifyAggregationCheck(
  payload: unknown,
  previous: AggregationMember[] = [],
): CheckOutcome[] {
  const body = aggregationBody(payload);
  showToast(aggregationCheckToast(body ?? {}));
  return normalizeAggregationCheckOutcomes(body, previous);
}

export function notifyMemberCheck(payload: unknown, member: AggregationMember): CheckOutcome {
  const body = checkBody(payload);
  showToast(checkResultToast(body?.result));
  return normalizeMemberCheckOutcome(body, member);
}
