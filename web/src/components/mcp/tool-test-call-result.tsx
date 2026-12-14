import { Badge } from '@/components/ui/badge';
import { LoadingState } from '@/components/common/loading-state';
import type { TestCallOutcome } from './test-call-outcome';

const TONE: Record<TestCallOutcome['kind'], 'success' | 'warn' | 'danger' | 'info'> = {
  success: 'success',
  empty: 'info',
  truncated: 'warn',
  timeout: 'warn',
  error: 'danger',
};

const BORDER: Record<TestCallOutcome['kind'], string> = {
  success: 'border-success/40 bg-success-soft',
  empty: 'border-border-soft bg-surface-sunken',
  truncated: 'border-warn/40 bg-warn-soft',
  timeout: 'border-warn/40 bg-warn-soft',
  error: 'border-danger/40 bg-danger-soft',
};

export function TestCallResult({
  result,
  loading,
}: {
  result: TestCallOutcome | null;
  loading: boolean;
}) {
  if (loading) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col gap-2">
        <p className="text-label font-medium text-text">正在调用上游工具…</p>
        <LoadingState variant="line" label="正在调用上游工具" />
      </div>
    );
  }
  if (!result) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="test-call-result"
      className={`flex flex-col gap-2 rounded-sm border px-2.5 py-2 ${BORDER[result.kind]}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={TONE[result.kind]}>{result.title}</Badge>
        {typeof result.durationMs === 'number' ? (
          <span className="font-mono text-meta text-muted">耗时 {result.durationMs} ms</span>
        ) : null}
        {result.kind === 'truncated' && typeof result.resultChars === 'number' ? (
          <span className="font-mono text-meta text-warn">原结果 {result.resultChars} 字符</span>
        ) : null}
      </div>
      {result.detail ? <p className="text-meta text-text-soft">{result.detail}</p> : null}
      {result.resultText ? (
        <pre
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 可滚动的只读调用结果区域：键盘用户必须能聚焦后滚动查看（WCAG 2.1.1）；无点击语义。
          tabIndex={0}
          aria-label="调用结果"
          className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta text-code-text"
        >
          {result.resultText}
        </pre>
      ) : null}
    </div>
  );
}
