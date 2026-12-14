import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MonitorItem } from '../monitor-types';
import { assertionSummaryRows, failureReasonLabel } from './service-assertion-model';

function failureText(monitor: MonitorItem): string {
  if (monitor.lastErrorType === 'content_mismatch') {
    const reason = failureReasonLabel(monitor.lastFailureReason);
    return reason ? `最近失败：响应内容不符合断言 · ${reason}` : '最近失败：响应内容不符合断言';
  }
  if (monitor.lastErrorType === 'slow') {
    const actual =
      monitor.lastResponseMs === null || monitor.lastResponseMs === undefined
        ? '—'
        : `${Math.round(monitor.lastResponseMs)} ms`;
    const limit = monitor.assertions?.maxResponseMs;
    return limit
      ? `最近失败：响应时间超过阈值 · ${actual}（阈值 ${limit} ms）`
      : `最近失败：响应时间超过阈值 · ${actual}`;
  }
  return '';
}

export function MonitorAssertionSummary({ monitor }: { monitor: MonitorItem }) {
  const assertions = monitor.assertions;
  const [expanded, setExpanded] = useState(false);
  if (monitor.assertionCount <= 0 || !assertions) return null;
  const rows = assertionSummaryRows(assertions);
  const failure = failureText(monitor);
  return (
    <section
      className="msv-detail-section"
      aria-label="响应断言"
      data-testid="monitor-assertions-detail"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-label font-semibold text-text">响应断言</h4>
          <p className="text-hint text-dim">{monitor.assertionCount} 项</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls="monitor-assertions-detail-body"
          onClick={() => setExpanded((previous) => !previous)}
          data-testid="action-toggle-assertions-detail"
        >
          {expanded ? '收起配置' : '查看配置'}
          <ChevronDown
            aria-hidden
            className={cn('size-4 transition-transform', expanded && 'rotate-180')}
          />
        </Button>
      </div>
      {failure ? <p className="mt-2 text-meta text-danger">{failure}</p> : null}
      {expanded ? (
        <dl
          id="monitor-assertions-detail-body"
          className="mt-2 flex max-h-40 flex-col gap-1 overflow-auto text-meta"
        >
          {rows.map((row) => (
            <div key={row.label} className="flex flex-wrap gap-x-2">
              <dt className="text-dim">{row.label}</dt>
              <dd className="min-w-0 break-all font-mono text-text">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

export function MonitorMaintenanceNote({ monitor }: { monitor: MonitorItem }) {
  if (!monitor.maintenance || monitor.status === 'paused' || monitor.status === 'unsupported') {
    return null;
  }
  return (
    <p className="msv-detail-section text-meta text-warn" role="status">
      维护中：<strong>{monitor.maintenance.title}</strong> · 结束 {monitor.maintenance.endsAt}
      <span className="ml-2 text-dim">探测继续，不发送离线/恢复/证书通知。</span>
    </p>
  );
}
