/**
 * 回答反馈列表项与列表（Phase 4 批 5，02-ui §3.1.3 / §4.3）：纯文本渲染（标题 / 备注 /
 * 问答摘录均不经 Markdown 或 HTML 注入）；赞踩标记、原因顿号分隔、打开对话深链。
 */
import * as React from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { InlineError } from '@/components/common/inline-error';
import { Button } from '@/components/ui/button';
import { FEEDBACK_REASON_LABELS, formatDateTimeShort } from '@/lib/ai-workbench-labels';
import type { AiWorkbenchFeedbackListResponse } from '@/lib/contracts/generated';

export type FeedbackItem = AiWorkbenchFeedbackListResponse['data'][number];

function FeedbackTitle({ item }: { item: FeedbackItem }): React.ReactElement {
  const title =
    item.conversationTitle.trim() === ''
      ? `对话 #${item.conversationId}`
      : `对话 #${item.conversationId} · ${item.conversationTitle}`;
  return (
    <p className="truncate text-sm font-medium text-text" title={title}>
      {title}
    </p>
  );
}

function FeedbackMeta({ item }: { item: FeedbackItem }): React.ReactElement {
  const roleName = item.agent.name.trim() === '' ? '未知角色' : item.agent.name;
  const model = item.model.trim() === '' ? '—' : item.model;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1 text-meta text-muted">
      <time>{formatDateTimeShort(item.createdAt)}</time>
      <span aria-hidden>·</span>
      <span>{roleName}</span>
      <span aria-hidden>·</span>
      <span className="font-mono">{model}</span>
      <span aria-hidden>·</span>
      {item.rating === 'down' ? (
        <span className="inline-flex items-center gap-1 text-danger">
          <ThumbsDown aria-hidden className="size-3.5" />踩
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-success">
          <ThumbsUp aria-hidden className="size-3.5" />赞
        </span>
      )}
    </p>
  );
}

function FeedbackItemView({ item }: { item: FeedbackItem }): React.ReactElement {
  const reasons = item.reasons.map((code) => FEEDBACK_REASON_LABELS[code] ?? code).join('、');
  return (
    <li data-testid="feedback-item" className="rounded-sm border border-border-soft p-3">
      <FeedbackTitle item={item} />
      <FeedbackMeta item={item} />
      {reasons !== '' ? (
        <p className="mt-1 text-meta text-muted" data-testid="feedback-reasons">
          原因：{reasons}
        </p>
      ) : null}
      {item.note !== '' ? (
        <p
          className="mt-1 whitespace-pre-wrap break-words text-sm text-text"
          data-testid="feedback-note"
        >
          {item.note}
        </p>
      ) : null}
      <div className="mt-2 rounded-sm border border-border-soft bg-surface-sunken p-2 text-meta">
        <p className="line-clamp-2" data-testid="feedback-question">
          问：{item.questionExcerpt}
        </p>
        <p className="mt-1 line-clamp-3" data-testid="feedback-answer">
          答：{item.answerExcerpt}
        </p>
      </div>
      <div className="mt-2 flex justify-end">
        <Button variant="secondary" size="sm" asChild data-testid="feedback-open-conversation">
          <a href={`#/ai?conversation=${item.conversationId}`}>打开对话</a>
        </Button>
      </div>
    </li>
  );
}

export function FeedbackSkeleton(): React.ReactElement {
  return (
    <div role="status" aria-busy="true" className="mt-3 space-y-2">
      <div className="sd-skeleton h-24 w-full" />
      <div className="sd-skeleton h-24 w-full" />
    </div>
  );
}

export function FeedbackItems({
  items,
  nextCursor,
  loadMoreLoading,
  loadMoreError,
  onLoadMore,
  onRetry,
}: {
  items: FeedbackItem[];
  nextCursor: number | null;
  loadMoreLoading: boolean;
  loadMoreError: boolean;
  onLoadMore(): void;
  onRetry(): void;
}): React.ReactElement {
  return (
    <>
      <ul className="mt-3 space-y-2" data-testid="feedback-list">
        {items.map((item) => (
          <FeedbackItemView key={item.messageId} item={item} />
        ))}
      </ul>
      {nextCursor !== null ? (
        <div className="mt-3 flex justify-center">
          <Button
            variant="secondary"
            size="sm"
            loading={loadMoreLoading}
            data-testid="feedback-load-more"
            onClick={onLoadMore}
          >
            加载更多
          </Button>
        </div>
      ) : null}
      {loadMoreError ? (
        <div className="mt-2">
          <InlineError message="反馈读取失败" onRetry={onRetry} testId="feedback-load-more-error" />
        </div>
      ) : null}
    </>
  );
}
