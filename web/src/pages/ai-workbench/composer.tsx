/**
 * 输入区（批次 4，02-ui §6.2）：只有输入框与发送（U1）；运行中变停止（L6）；
 * 预填、引用标记、错误映射行。软键盘：未实现 visualViewport 布局内缩逻辑（依赖
 * index.html 的 interactive-widget=resizes-content 浏览器行为），真机项登记测试阶段。
 * 内部件拆分在 composer-parts.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import type { ConnectionPhase } from '@/lib/api/event-stream';
import { ConnectionStatus } from './connection-status';
import { ComposerFooter, ReferenceChip, SendOrStopButton } from './composer-parts';
import type { ComposerError } from './composer-parts';

export interface ComposerProps {
  draft: string;
  onDraftChange(value: string): void;
  reference: { type: string; id: string; label: string } | null;
  onReferenceRemove(): void;
  running: boolean;
  modelConfigured: boolean;
  submitting: boolean;
  error: ComposerError | null;
  phase: ConnectionPhase;
  resumed: boolean;
  onReconnect(): void;
  onSend(): void;
  onStop(): void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

const MAX_INPUT_CHARS = 8_000;

/** Enter 发送（Shift 换行、输入法组字与运行中不发送：L6）。 */
function handleEnterKey(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  deps: { composing: boolean; running: boolean; sendDisabled: boolean; onSend(): void },
): void {
  if (event.key !== 'Enter' || event.shiftKey || deps.composing) return;
  // 运行中 Enter 按换行处理（L6）。
  if (deps.running) return;
  event.preventDefault();
  if (!deps.sendDisabled) deps.onSend();
}

export function Composer({
  draft,
  onDraftChange,
  reference,
  onReferenceRemove,
  running,
  modelConfigured,
  submitting,
  error,
  phase,
  resumed,
  onReconnect,
  onSend,
  onStop,
  inputRef,
}: ComposerProps): React.ReactElement {
  const [composing, setComposing] = React.useState(false);
  const remaining = MAX_INPUT_CHARS - draft.length;
  const sendDisabled = draft.trim() === '' || !modelConfigured || submitting;
  return (
    <div className="border-t border-border-soft pt-2" data-testid="composer">
      <ConnectionStatus
        phase={phase}
        resumed={resumed}
        live={phase === 'open'}
        onReconnect={onReconnect}
      />
      {reference !== null ? (
        <ReferenceChip label={reference.label} id={reference.id} onRemove={onReferenceRemove} />
      ) : null}
      <div className="flex items-end gap-2">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => handleEnterKey(event, { composing, running, sendDisabled, onSend })}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          rows={1}
          maxLength={MAX_INPUT_CHARS}
          placeholder="描述你想完成的事"
          className="min-h-[44px] max-h-[120px] flex-1 resize-none rounded-md border border-border bg-surface px-3 py-2 text-base text-text placeholder:text-muted focus-visible:outline-2 focus-visible:outline-focus-ring max-lg:min-h-[44px]"
          data-testid="composer-input"
        />
        <SendOrStopButton
          running={running}
          sendDisabled={sendDisabled}
          onSend={onSend}
          onStop={onStop}
        />
      </div>
      <ComposerFooter error={error} remaining={remaining} />
    </div>
  );
}
