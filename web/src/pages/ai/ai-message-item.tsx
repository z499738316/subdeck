import { RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AiActionCard } from './ai-action-card';
import { AiNewResourceCard } from './ai-new-resource-card';
import { AiProposalCard } from './ai-proposal-card';
import { AiBudgetBlock, AiSteps } from './ai-message-parts';
import { taskLabel, type ChatMessage } from './ai-model';
import type { AiActionsState } from './use-ai-actions';

export interface AiMessageItemProps {
  message: ChatMessage;
  actions: AiActionsState;
  busy: boolean;
  onRetry: () => void;
  onContinue: () => void;
  onDiagnose: () => void;
}

function AiUserBubble({ content }: { content: string }) {
  return (
    <div className="flex justify-end" data-testid="ai-message-user">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[16px] border border-accent-border bg-accent-soft px-5 py-4 text-body text-text">
        {content}
      </div>
    </div>
  );
}

function AiMessageMeta({ message }: { message: ChatMessage }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
      <span className="rounded-xs border border-border-soft bg-surface-sunken px-2 py-0.5 text-meta text-text-soft">
        {taskLabel(message.task)}
      </span>
      {message.model ? <span className="font-mono text-dim">{message.model}</span> : null}
      {message.failed ? <span className="text-danger">请求失败</span> : null}
    </div>
  );
}

function aiMessageContent({
  message,
  busy,
  onRetry,
}: {
  message: ChatMessage;
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <>
      <div
        className={
          message.failed
            ? 'whitespace-pre-wrap break-words rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger'
            : 'whitespace-pre-wrap break-words text-body text-text'
        }
      >
        {message.content}
      </div>
      {message.failed ? (
        <div>
          <Button variant="secondary" size="sm" disabled={busy} onClick={onRetry}>
            <RefreshCw aria-hidden className="size-3.5" />
            重试
          </Button>
        </div>
      ) : null}
    </>
  );
}

function AiAssistantDetails({
  message,
  actions,
  busy,
  onRetry,
  onContinue,
  onDiagnose,
}: AiMessageItemProps) {
  const proposal = message.proposal;
  const newResource = message.newResource;
  const hideProposal = Boolean(
    proposal &&
    message.actions.some(
      (action) => action.type === 'update' && action.content === proposal.content,
    ),
  );
  const hideNewResource = Boolean(
    newResource &&
    message.actions.some(
      (action) => action.type === 'create' && action.content === newResource.content,
    ),
  );
  return (
    <>
      <AiBudgetBlock budget={message.budget} onContinue={onContinue} onDiagnose={onDiagnose} />
      <AiSteps steps={message.steps} />
      {aiMessageContent({ message, busy, onRetry })}
      {message.actions.map((action) => (
        <AiActionCard
          key={action.id}
          messageId={message.id}
          message={message}
          action={action}
          actions={actions}
        />
      ))}
      {proposal && !hideProposal ? <AiProposalCard proposal={proposal} /> : null}
      {newResource && !hideNewResource ? (
        <AiNewResourceCard
          messageId={message.id}
          message={message}
          resource={newResource}
          actions={actions}
        />
      ) : null}
    </>
  );
}

export function AiMessageItem(props: AiMessageItemProps) {
  const { message } = props;
  if (message.role === 'user') return <AiUserBubble content={message.content} />;
  return (
    <article className="flex gap-3" data-testid="ai-message-assistant">
      <div
        aria-hidden
        className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border-soft bg-surface-sunken text-accent"
      >
        <Sparkles className="size-4" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <AiMessageMeta message={message} />
        <div className="flex flex-col gap-3 rounded-[16px] border border-border-soft bg-surface px-4 py-4 md:px-5">
          <AiAssistantDetails {...props} />
        </div>
      </div>
    </article>
  );
}
