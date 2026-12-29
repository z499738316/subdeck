/**
 * 产出正文呈现（Phase 3 批 3，02-ui §4.4.1）：经 timeline-messages 再导出的 ModelText
 * 渲染（同一 SafeMarkdown 实现 / 唯一调用点）；渲染前做两个廉价预检——总长 > 20,000 或
 * 任一行 > 4,000（与渲染器同单位 UTF-16 码元）——命中则整段纯文本（保留换行、不截断）
 * 并给提示行；渲染器因节点数超限降级时由 ModelText 的 degradedHint 显示同一提示行。
 */
import * as React from 'react';
import { MAX_INPUT_CHARS, MAX_LINE_CHARS, ModelText } from './timeline-messages';

export interface OutputContentTextProps {
  content: string;
}

function needsPlainFallback(content: string): boolean {
  if (content.length > MAX_INPUT_CHARS) return true;
  return content.split('\n').some((line) => line.length > MAX_LINE_CHARS);
}

export function OutputContentText({ content }: OutputContentTextProps): React.ReactElement {
  if (needsPlainFallback(content)) {
    return (
      <div>
        <p className="mb-1 text-hint text-dim" data-testid="output-text-degraded">
          内容较长，以纯文本显示
        </p>
        <p
          className="whitespace-pre-wrap break-words text-body text-text"
          data-testid="output-text-plain"
        >
          {content}
        </p>
      </div>
    );
  }
  return <ModelText content={content} degradedHint />;
}
