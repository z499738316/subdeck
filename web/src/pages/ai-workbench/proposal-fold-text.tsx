/**
 * 提案内容区可折叠纯文本块（Phase 3 批 3，02-ui §4.7）：多行或超 200 码点的字符串值
 * 只经文本节点、保留换行，默认前 200 码点 +「…」+「展开全文」/「收起全文」；不解析 Markdown。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';

const PREVIEW_CHARS = 200;

export interface ProposalFoldTextProps {
  text: string;
}

export function ProposalFoldText({ text }: ProposalFoldTextProps): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false);
  const textId = React.useId();
  const chars = Array.from(text);
  const overLimit = chars.length > PREVIEW_CHARS;
  const needsFold = overLimit || text.includes('\n');
  if (!needsFold) {
    return <span className="break-all">{text}</span>;
  }
  const head = chars.slice(0, PREVIEW_CHARS).join('');
  const shown = expanded || !overLimit ? text : `${head}…`;
  return (
    <div className="mt-0.5">
      <div id={textId} className="whitespace-pre-wrap break-words" data-testid="proposal-fold-text">
        {shown}
      </div>
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        aria-controls={textId}
        data-testid="proposal-fold-toggle"
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? '收起全文' : '展开全文'}
      </Button>
    </div>
  );
}
