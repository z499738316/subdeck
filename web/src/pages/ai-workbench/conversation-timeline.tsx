/**
 * 对话记录滚动容器（批次 4，02-ui §6.3）：跟随/回到最新、空态、加载骨架、失败；
 * 容器 role=log、关闭自动播报（播报走专用区域）、可聚焦可翻阅。
 * 状态态拆分在 timeline-states.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Composer } from './composer';
import type { ComposerProps } from './composer';
import { TimelineEmptyState, TimelineFailedState, TimelineLoadingState } from './timeline-states';

const FOLLOW_THRESHOLD_PX = 48;

/** 跟随滚动与「回到最新」（接近底部才跟随；滚动时给出回底按钮）。 */
function useTimelineFollow(): {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll(): void;
  showBack: boolean;
  scrollToBottom(): void;
} {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [following, setFollowing] = React.useState(true);
  const [showBack, setShowBack] = React.useState(false);
  const onScroll = React.useCallback(() => {
    const node = scrollRef.current;
    if (node === null) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < FOLLOW_THRESHOLD_PX;
    setFollowing(nearBottom);
    setShowBack(!nearBottom);
  }, []);
  React.useEffect(() => {
    const node = scrollRef.current;
    if (node !== null && following) node.scrollTop = node.scrollHeight;
  });
  const scrollToBottom = (): void => {
    const node = scrollRef.current;
    if (node !== null) node.scrollTop = node.scrollHeight;
    setShowBack(false);
    setFollowing(true);
  };
  return { scrollRef, onScroll, showBack, scrollToBottom };
}

export interface ConversationTimelineProps {
  children: React.ReactNode;
  loading: boolean;
  failed: boolean;
  isEmpty: boolean;
  errorMessage: string;
  composerProps: ComposerProps;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** 对话读取失败的重试：重取会话/运行/提案（不是事件流重连）。 */
  onReload(): void;
  onExample(text: string): void;
}

export function ConversationTimeline({
  children,
  loading,
  failed,
  isEmpty,
  errorMessage,
  composerProps,
  inputRef,
  onReload,
  onExample,
}: ConversationTimelineProps): React.ReactElement {
  const { scrollRef, onScroll, showBack, scrollToBottom } = useTimelineFollow();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="conversation-timeline">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        role="log"
        aria-label="对话记录"
        aria-live="off"
        // 对话记录容器可聚焦可翻阅（02-ui §6.3 / §10.5-3）。
        /* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 对话记录容器可聚焦翻阅（02-ui §6.3/§10.5-3） */
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-focus-ring"
        data-testid="conversation-log"
      >
        {loading ? (
          <TimelineLoadingState />
        ) : failed ? (
          <TimelineFailedState message={errorMessage} onRetry={onReload} />
        ) : isEmpty ? (
          <TimelineEmptyState onExample={onExample} />
        ) : (
          children
        )}
      </div>
      {showBack ? (
        <div className="flex justify-center py-1">
          <Button
            variant="secondary"
            size="sm"
            onClick={scrollToBottom}
            data-testid="jump-to-latest"
          >
            回到最新
          </Button>
        </div>
      ) : null}
      <Composer {...composerProps} inputRef={inputRef} />
    </section>
  );
}
