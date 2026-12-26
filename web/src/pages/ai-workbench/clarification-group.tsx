/**
 * 澄清候选组（批次 4，02-ui §6.5 + 取舍 3）：点选不直接发送模型生成的名称全文——
 * 名称按纯文本插入输入框（可编辑、用户为发送者），展示转义防 UI 欺骗（助理裁决 2）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Check } from 'lucide-react';

export interface ClarificationCandidate {
  id: string;
  name: string;
  detail: string;
  selectable: boolean;
}

export interface ClarificationGroupProps {
  question: string;
  candidates: ClarificationCandidate[];
  /** 已选候选 id（刷新后从元数据恢复）。 */
  chosenId: string | null;
  onPick(candidate: ClarificationCandidate): void;
}

export function ClarificationGroup({
  question,
  candidates,
  chosenId,
  onPick,
}: ClarificationGroupProps): React.ReactElement {
  const questionId = React.useId();
  const selectable = candidates.filter((candidate) => candidate.selectable);
  const hint =
    candidates.length <= 5
      ? '也可以直接输入名称'
      : `还有 ${candidates.length - selectable.length} 个未列出，换个说法缩小范围`;
  return (
    <section className="mb-3" data-testid="clarification-group">
      <p id={questionId} className="mb-2 text-body">
        {question}
      </p>
      <div role="group" aria-labelledby={questionId} className="flex flex-col items-start gap-2">
        {candidates.map((candidate) => {
          const chosen = chosenId === candidate.id;
          const disabled = chosen || !candidate.selectable;
          return (
            <Button
              key={candidate.id}
              variant={chosen ? 'secondary' : 'outline'}
              size="sm"
              disabled={disabled}
              aria-disabled={disabled}
              onClick={() => onPick(candidate)}
              title={candidate.name}
              className="max-w-full justify-start"
              data-testid="clarification-candidate"
            >
              {chosen ? <Check aria-hidden className="mr-1 size-4" /> : null}
              <span className="truncate">{candidate.name}</span>
              {candidate.detail !== '' ? (
                <span className="ml-1 truncate text-muted">{candidate.detail}</span>
              ) : null}
            </Button>
          );
        })}
      </div>
      <p className="mt-1 text-meta text-muted">{hint}</p>
    </section>
  );
}
