import { Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SectionPanel } from '@/components/common/section-panel';
import { AI_TASKS, taskHint, type AiTask } from './ai-model';
import { cn } from '@/lib/utils';

export interface AiContextProps {
  task: AiTask;
  onTaskChange: (task: AiTask) => void;
  configured: boolean;
  busy: boolean;
  suggestions: readonly string[];
  onSuggestion: (suggestion: string) => void;
  onOpenSettings: () => void;
}

function TaskButton({
  task,
  active,
  busy,
  onSelect,
}: {
  task: (typeof AI_TASKS)[number];
  active: boolean;
  busy: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={`ai-task-${task.value}`}
      aria-pressed={active}
      disabled={busy}
      onClick={onSelect}
      className={cn(
        'flex min-h-11 w-full flex-col justify-center gap-0.5 rounded-sm border px-3 py-2 text-left transition-colors',
        active
          ? 'border-accent bg-accent-soft'
          : 'border-border bg-surface hover:border-border-control-hover hover:bg-surface-hover',
        busy && 'cursor-not-allowed opacity-60',
      )}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-label font-semibold text-text">{task.label}</span>
        <span className="font-mono text-meta text-muted">{task.hint}</span>
      </span>
      <span className="text-meta text-muted">{task.detail}</span>
    </button>
  );
}

export function AiContextPanel({
  task,
  onTaskChange,
  configured,
  busy,
  suggestions,
  onSuggestion,
  onOpenSettings,
}: AiContextProps) {
  return (
    <aside className="flex flex-col gap-3" aria-label="AI 上下文">
      <SectionPanel title="任务" meta="选择工作方式" dense>
        <div className="flex flex-col gap-1.5">
          {AI_TASKS.map((item) => (
            <TaskButton
              key={item.value}
              task={item}
              active={item.value === task}
              busy={busy}
              onSelect={() => onTaskChange(item.value)}
            />
          ))}
        </div>
        <p className="mt-2 text-meta text-muted">当前预算：{taskHint(task)}</p>
      </SectionPanel>
      {suggestions.length ? (
        <SectionPanel title="建议" meta="点击填入，不自动发送" dense>
          <div className="flex flex-col gap-1">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => onSuggestion(suggestion)}
                className="min-h-11 rounded-sm border border-border bg-surface-sunken px-3 py-2 text-left text-meta text-text-soft hover:border-border-control-hover hover:bg-surface-hover hover:text-text"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </SectionPanel>
      ) : null}
      <SectionPanel title="对话记录" dense>
        <div className="flex flex-col gap-1.5 text-meta text-muted">
          <p>历史仅保存在当前页面内存，刷新或关闭即清空，不会写入浏览器存储。</p>
          <p>预算用尽时，消息里会列出已完成、未完成和下一步建议。</p>
        </div>
      </SectionPanel>
      <Button
        variant={configured ? 'secondary' : 'primary'}
        onClick={onOpenSettings}
        size="lg"
        className="w-full"
      >
        <Settings2 aria-hidden className="size-4" />
        AI 设置
      </Button>
    </aside>
  );
}

export function AiMobileContext({
  task,
  onTaskChange,
  busy,
  suggestions,
  onSuggestion,
}: Omit<AiContextProps, 'configured' | 'onOpenSettings'>) {
  return (
    <div className="flex flex-col gap-2 xl:hidden">
      <div
        className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1"
        role="group"
        aria-label="AI 任务"
      >
        {AI_TASKS.map((item) => (
          <Button
            key={item.value}
            variant={item.value === task ? 'primary' : 'outline'}
            size="sm"
            aria-pressed={item.value === task}
            disabled={busy}
            onClick={() => onTaskChange(item.value)}
            className="shrink-0"
          >
            {item.label}
          </Button>
        ))}
      </div>
      {suggestions.length ? (
        <div
          className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1"
          role="group"
          aria-label="建议问题"
        >
          {suggestions.map((suggestion) => (
            <Button
              key={suggestion}
              variant="ghost"
              size="sm"
              onClick={() => onSuggestion(suggestion)}
              className="shrink-0"
            >
              {suggestion}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
