/**
 * 用户消息、助手正文、中断标记与输出中块（批次 4，02-ui §6.4）。
 * 用户消息一律纯文本（T17-05）；助手正文走 SafeMarkdown 唯一调用点（T17-01）。
 */
import * as React from 'react';
import { SafeMarkdown } from '@/components/common/safe-markdown';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { interruptedCopy, type RunStatusValue } from './workbench-model';

export interface TimelineMessagesProps {
  message: AiWorkbenchMessageView;
  /** 该消息所属运行的终态（中断标记文案取运行状态，02-ui §6.4）。 */
  runStatus: RunStatusValue | null;
}

export function TimelineMessages({
  message,
  runStatus,
}: TimelineMessagesProps): React.ReactElement | null {
  if (message.role === 'user') {
    return (
      <div className="mb-3 flex justify-end" data-testid="message-user">
        <div className="max-w-[80%] rounded-md border border-accent-border bg-accent-soft px-3 py-2 text-body max-md:max-w-full">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
          <time className="mt-1 block text-right text-hint text-dim">
            {formatTime(message.createdAt)}
          </time>
        </div>
      </div>
    );
  }
  if (message.role === 'assistant') {
    return (
      <div className="mb-3" data-testid="message-assistant">
        <SafeMarkdown content={message.content} />
        {message.interrupted && runStatus !== null ? (
          <p
            className="mt-1 flex items-center gap-1 text-meta text-warn"
            data-testid="message-interrupted"
          >
            <span aria-hidden>⏸</span>
            {interruptedCopy(runStatus)}
          </p>
        ) : null}
      </div>
    );
  }
  return null;
}

/** 流式正文渲染节流间隔（M-R7 返工：每 100ms 合并增量，避免每个 delta 整段重解析）。 */
export const STREAM_RENDER_THROTTLE_MS = 100;

/** 节流显示值：首值立即用；快速连续更新合并到下一个窗口取最新（尾沿），卸载清定时器。 */
export function useThrottledText(text: string, delayMs = STREAM_RENDER_THROTTLE_MS): string {
  const [shown, setShown] = React.useState(text);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAtRef = React.useRef(0);
  const textRef = React.useRef(text);
  textRef.current = text;
  React.useEffect(() => {
    const now = Date.now();
    const elapsed = now - lastAtRef.current;
    if (elapsed >= delayMs) {
      lastAtRef.current = now;
      setShown(text);
    } else if (timerRef.current === null) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        lastAtRef.current = Date.now();
        setShown(textRef.current);
      }, delayMs - elapsed);
    }
  }, [text, delayMs]);
  React.useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );
  return shown;
}

/** 输出中块：进行中运行的正文字块（与落库正文同一组件同一规则，T17-01；渲染节流 M-R7）。 */
export function StreamingBlock({ text }: { text: string }): React.ReactElement {
  const shown = useThrottledText(text);
  return (
    <div className="mb-3" data-testid="streaming-block">
      <SafeMarkdown content={shown} />
      <p className="text-meta text-muted" role="status">
        输出中…
      </p>
    </div>
  );
}

export function formatTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}
