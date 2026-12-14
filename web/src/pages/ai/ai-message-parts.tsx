import { Globe } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  budgetView,
  numberValue,
  stepBadges,
  stepText,
  stepsMeta,
  type AiBudgetInfo,
} from './ai-budget-model';

export function AiSteps({ steps }: { steps: Record<string, unknown>[] }) {
  if (!steps.length) return null;
  const meta = stepsMeta(steps);
  return (
    <details
      open={meta.failed > 0 || meta.truncated > 0}
      className="rounded-sm border border-border-soft bg-surface-sunken text-meta"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-muted hover:text-text">
        <Globe aria-hidden className="size-3.5" />
        <span>{meta.label}</span>
        <span className="ml-auto text-dim">展开步骤</span>
      </summary>
      <div className="flex flex-col gap-1 border-t border-border-soft px-2.5 py-2">
        {steps.map((step, index) => {
          const badges = stepBadges(step);
          const label =
            stepText(step, 'label') || stepText(step, 'title') || stepText(step, 'name');
          return (
            <div
              key={`${index}-${label}`}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
            >
              <span
                aria-hidden
                className={
                  step.ok === false
                    ? 'inline-block size-1.5 rounded-[1px] bg-danger'
                    : 'inline-block size-1.5 rounded-[1px] bg-success'
                }
              />
              <span className="font-mono text-text-soft" title={stepText(step, 'name')}>
                {label || stepText(step, 'name') || `步骤 ${index + 1}`}
              </span>
              {badges.map((badge) => (
                <span
                  key={badge}
                  className={
                    badge === '失败' || badge === '超时'
                      ? 'rounded-xs border border-danger/40 bg-danger-soft px-1 text-danger'
                      : 'rounded-xs border border-warn/40 bg-warn-soft px-1 text-warn'
                  }
                >
                  {badge}
                </span>
              ))}
              <span className="min-w-0 break-words text-muted">
                {stepText(step, 'detail') || stepText(step, 'summary')}
              </span>
              <span className="ml-auto font-mono text-dim">{numberValue(step.durationMs)}ms</span>
            </div>
          );
        })}
      </div>
    </details>
  );
}

export function AiBudgetBlock({
  budget,
  onContinue,
  onDiagnose,
}: {
  budget: AiBudgetInfo | null | undefined;
  onContinue: () => void;
  onDiagnose: () => void;
}) {
  const view = budgetView(budget);
  if (!view) return null;
  const groups = [
    { title: '已完成', items: view.completed },
    { title: '未完成', items: view.unfinished },
    { title: '建议下一步', items: view.nextSteps },
  ];
  return (
    <div
      role="status"
      data-testid="ai-budget"
      className="flex flex-col gap-2 rounded-sm border border-warn/40 bg-warn-soft p-2.5 text-meta"
    >
      <p className="font-semibold text-warn">{view.title}</p>
      {groups.map((group) => (
        <div key={group.title}>
          <p className="text-text-soft">{group.title}</p>
          <ul className="list-disc pl-4 text-muted">
            {group.items.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
      <div className="flex flex-wrap gap-1.5">
        <Button variant="secondary" size="sm" onClick={onContinue}>
          继续对话
        </Button>
        <Button variant="ghost" size="sm" disabled={!view.canDiagnose} onClick={onDiagnose}>
          改用诊断
        </Button>
      </div>
    </div>
  );
}
