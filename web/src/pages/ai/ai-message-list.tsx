import { useEffect, useRef } from 'react';
import { MessageSquare, Settings2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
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
      className="flex min-h-[280px] flex-1 flex-col gap-4 overflow-y-auto px-1 py-2"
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
  if (!configured) {
    return (
      <EmptyState
        icon={<Settings2 aria-hidden className="size-6" />}
        title="AI 尚未配置"
        description="先在 AI 设置中填写接口地址、模型与 API Key，然后就可以开始对话。"
        primary={
          <Button variant="primary" onClick={onOpenSettings}>
            AI 设置
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={<MessageSquare aria-hidden className="size-6" />}
      title="描述你需要的配置"
      description="可以问配置问题、诊断资源，或让 AI 生成新的规则、TVBox 源与书源合集。提案确认后才会写入。"
    />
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
        className="inline-flex size-6 items-center justify-center rounded-sm border border-border-soft bg-surface-sunken text-accent"
      >
        <Sparkles className="size-3.5" />
      </span>
      <span className="inline-flex items-center gap-1 rounded-md border border-border-soft bg-surface px-2.5 py-2">
        <span className="size-1.5 animate-pulse rounded-full bg-dim" />
        <span className="size-1.5 animate-pulse rounded-full bg-dim [animation-delay:150ms]" />
        <span className="size-1.5 animate-pulse rounded-full bg-dim [animation-delay:300ms]" />
      </span>
      <span>正在思考…</span>
    </div>
  );
}
