/**
 * 对话记录状态态（批次 4 收尾拆分，02-ui §6.3）：加载骨架与空态示例。
 * 拆分自 conversation-timeline.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/common/inline-error';

const EXAMPLES = [
  '昨晚起部分客户端请求返回 403，帮我查原因',
  '订阅到期提醒在哪里配置',
  '上周 AI 费用是多少',
];

/** 加载骨架（aria-busy）。 */
export function TimelineLoadingState(): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载对话"
      className="space-y-3 py-4"
      data-testid="timeline-loading"
    >
      <div className="sd-skeleton h-10 w-2/3" />
      <div className="sd-skeleton h-24 w-full" />
      <div className="sd-skeleton h-4 w-full" />
      <div className="sd-skeleton h-4 w-5/6" />
      <div className="sd-skeleton h-4 w-4/6" />
    </div>
  );
}

/** 失败态：读取失败与重试（重试走连接重连）。 */
export function TimelineFailedState({
  message,
  onRetry,
}: {
  message: string;
  onRetry(): void;
}): React.ReactElement {
  return (
    <div className="py-3">
      <InlineError
        message={message === '' ? '对话读取失败' : message}
        onRetry={onRetry}
        testId="timeline-error"
      />
    </div>
  );
}

/** 空态：标题与示例问题（点击回填输入框）。 */
export function TimelineEmptyState({
  onExample,
}: {
  onExample(text: string): void;
}): React.ReactElement {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 py-8"
      data-testid="timeline-empty"
    >
      <h2 className="text-lg font-semibold">描述你想完成的事</h2>
      <div className="flex flex-col items-center gap-2">
        {EXAMPLES.map((example) => (
          <Button
            key={example}
            variant="outline"
            size="sm"
            onClick={() => onExample(example)}
            data-testid="timeline-example"
          >
            {example}
          </Button>
        ))}
      </div>
    </div>
  );
}
