import { toast } from '@/lib/toast';
import type { CheckOutcome } from '@/components/mcp/check-model';
import {
  aggregationCheckToast,
  checkResultToast,
  normalizeAggregationCheckOutcomes,
  normalizeMemberCheckOutcome,
  type AggregationMember,
  type CheckResult,
} from './aggregation-model';

function showToast(summary: ReturnType<typeof checkResultToast>): void {
  if (summary.kind === 'success') toast.success(summary.title, summary.description);
  else if (summary.kind === 'warn') toast.warn(summary.title, summary.description);
  else toast.error(summary.title, summary.description);
}

/** toast 与弹窗/成员反馈共用一次响应；不改调用方的 toast 方式。 */
export function notifyAggregationCheck(
  payload: unknown,
  previous: AggregationMember[] = [],
): CheckOutcome[] {
  showToast(aggregationCheckToast(payload as { results?: { result?: CheckResult }[] }));
  return normalizeAggregationCheckOutcomes(
    payload as Parameters<typeof normalizeAggregationCheckOutcomes>[0],
    previous,
  );
}

export function notifyMemberCheck(payload: unknown, member: AggregationMember): CheckOutcome {
  const result = (payload as { result?: CheckResult })?.result;
  showToast(checkResultToast(result));
  return normalizeMemberCheckOutcome(
    payload as Parameters<typeof normalizeMemberCheckOutcome>[0],
    member,
  );
}
