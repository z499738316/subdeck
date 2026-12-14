import { useEffect, useRef } from 'react';
import { MessageSquare, Settings2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconPod } from '@/components/common/icon-pod';
import { AiMessageItem } from './ai-message-item';
import type { ChatMessage } from './ai-model';
import type { AiActionsState } from './use-ai-actions';

export interface AiMessageListProps {
  messages: ChatMessage[];
  busy: boolean;
  configured: boolean;
  actions: AiActionsState;
  onOpenSettings: () => void;
  onRetry: () => void;
  onContinue: () => void;
  onDiagnose: () => void;
}

export function AiMessageList({
  messages,
  busy,
  configured,
  actions,
  onOpenSettings,
  onRetry,
  onContinue,
  onDiagnose,
}: AiMessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, busy]);

  return (
    <div
      role="log"
      aria-live="polite"
      aria-label="AI 对话记录"
      data-testid="ai-message-list"
      className="flex min-h-[320px] flex-1 flex-col gap-6 overflow-y-auto px-1 py-2"
    >
      {!messages.length ? (
        <AiEmptyState configured={configured} onOpenSettings={onOpenSettings} />
      ) : (
        messages.map((message) => (
          <AiMessageItem
            key={message.id}
            message={message}
            actions={actions}
            busy={busy}
            onRetry={onRetry}
            onContinue={onContinue}
            onDiagnose={onDiagnose}
          />
        ))
      )}
      {busy ? <AiTyping /> : null}
      <div ref={endRef} aria-hidden />
    </div>
  );
}

function AiEmptyState({
  configured,
  onOpenSettings,
}: {
  configured: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col items-center justify-center gap-3 rounded-lg border border-border-soft bg-surface px-6 py-10 text-center">
      <IconPod
        kind="ai"
        size={56}
        icon={configured ? MessageSquare : Settings2}
        tone="var(--color-accent)"
      />
      <h2 className="text-[20px] font-semibold leading-tight text-text">
        {configured ? '描述你需要的配置' : 'AI 尚未配置'}
      </h2>
      <p className="max-w-[440px] text-body text-muted">
        {configured
          ? '可以查资源、聚合或日志；提案确认后才会写入。'
          : '先在 AI 设置中填写接口地址、模型与 API Key，然后就可以开始对话。'}
      </p>
      {configured ? null : (
        <Button variant="primary" size="lg" onClick={onOpenSettings}>
          AI 设置
        </Button>
      )}
    </div>
  );
}

function AiTyping() {
  return (
    <div
      className="flex items-center gap-2 text-meta text-muted"
      role="status"
      aria-label="AI 正在回复"
    >
      <span
        aria-hidden
        className="inline-flex size-8 items-center justify-center rounded-md border border-border-soft bg-surface-sunken text-accent"
      >
        <Sparkles className="size-4" />
      </span>
      <span className="inline-flex items-center gap-1 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
        <span className="size-1.5 animate-pulse rounded-full bg-dim" />
        <span className="size-1.5 animate-pulse rounded-full bg-dim [animation-delay:150ms]" />
        <span className="size-1.5 animate-pulse rounded-full bg-dim [animation-delay:300ms]" />
      </span>
      <span>正在思考…</span>
    </div>
  );
}
