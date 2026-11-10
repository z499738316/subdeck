import { toast } from '@/lib/toast';
import { aggregationCheckToast, checkResultToast, type CheckResult } from './aggregation-model';

export function notifyAggregationCheck(payload: unknown): void {
  const summary = aggregationCheckToast(payload as { results?: { result?: CheckResult }[] });
  if (summary.kind === 'success') toast.success(summary.title, summary.description);
  else if (summary.kind === 'warn') toast.warn(summary.title, summary.description);
  else toast.error(summary.title, summary.description);
}

export function notifyMemberCheck(payload: unknown): void {
  const result = (payload as { result?: CheckResult })?.result;
  const summary = checkResultToast(result);
  if (summary.kind === 'success') toast.success(summary.title, summary.description);
  else if (summary.kind === 'warn') toast.warn(summary.title, summary.description);
  else toast.error(summary.title, summary.description);
}
