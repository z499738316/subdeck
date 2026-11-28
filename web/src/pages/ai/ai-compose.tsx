import { useEffect, type KeyboardEvent, type RefObject } from 'react';
import { Send, Settings2, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect, Textarea } from '@/components/ui/input';
import { DESIRED_KIND_OPTIONS, type AiTask } from './ai-model';

export interface AiComposeProps {
  value: string;
  onChange: (value: string) => void;
  configured: boolean;
  busy: boolean;
  task: AiTask;
  desiredKind: string;
  onDesiredKindChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

function AiTargetKindSelect({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="ai-desired-kind" className="text-label font-medium text-text-soft">
        目标类型
      </label>
      <NativeSelect
        id="ai-desired-kind"
        data-testid="ai-desired-kind"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 max-w-[260px]"
      >
        {DESIRED_KIND_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

function AiComposeFooter({
  configured,
  busy,
  canSend,
  onSend,
  onStop,
  onOpenSettings,
}: {
  configured: boolean;
  busy: boolean;
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
}) {
  const hint = !configured
    ? 'AI 尚未配置，请先在 AI 设置中填写接口地址、模型与 API Key。'
    : busy
      ? '正在生成，可点击停止。'
      : 'Enter 发送 · Shift+Enter 换行 · AI 提案确认后才会写入';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p id="ai-compose-hint" className="min-w-0 flex-1 text-meta text-muted">
        {hint}{' '}
        {!configured ? (
          <Button variant="link" size="sm" onClick={onOpenSettings} className="h-auto">
            <Settings2 aria-hidden className="size-3.5" />
            前往 AI 设置
          </Button>
        ) : null}
      </p>
      {busy ? (
        <Button
          variant="danger"
          size="lg"
          className="h-11"
          onClick={onStop}
          data-testid="action-stop-ai"
        >
          <Square aria-hidden className="size-4" />
          停止
        </Button>
      ) : (
        <Button
          variant="primary"
          size="lg"
          className="h-11"
          onClick={onSend}
          disabled={!configured || !canSend}
          data-testid="action-send-ai"
          title={!configured ? '先在 AI 设置中完成配置' : !canSend ? '请输入要发送的内容' : '发送'}
        >
          <Send aria-hidden className="size-4" />
          发送
        </Button>
      )}
    </div>
  );
}

function handleComposeKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  busy: boolean,
  configured: boolean,
  onSend: () => void,
) {
  if (event.key !== 'Enter' || event.shiftKey) return;
  if (event.nativeEvent.isComposing) return;
  event.preventDefault();
  if (busy || !configured) return;
  onSend();
}

export function AiCompose({
  value,
  onChange,
  configured,
  busy,
  task,
  desiredKind,
  onDesiredKindChange,
  onSend,
  onStop,
  onOpenSettings,
  textareaRef,
}: AiComposeProps) {
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [value, textareaRef]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    handleComposeKeyDown(event, busy, configured, onSend);
  }

  return (
    <div className="sticky bottom-[calc(var(--layout-bottomnav)+var(--layout-footer-mobile)+env(safe-area-inset-bottom))] z-[var(--z-sticky)] mt-3 flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-3 shadow-panel lg:bottom-[calc(var(--layout-footer)+env(safe-area-inset-bottom))] xl:static xl:shadow-none">
      {task === 'generate_source' ? (
        <AiTargetKindSelect value={desiredKind} disabled={busy} onChange={onDesiredKindChange} />
      ) : null}
      <label htmlFor="ai-input" className="sr-only">
        给 AI 发送消息
      </label>
      <Textarea
        id="ai-input"
        ref={textareaRef}
        rows={2}
        value={value}
        disabled={!configured}
        placeholder={
          configured ? '描述你需要的配置，或粘贴视频网站 / 采集接口…' : '先配置 AI 接口后再开始对话'
        }
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        className="min-h-12 max-h-[160px] resize-none"
        aria-describedby="ai-compose-hint"
      />
      <AiComposeFooter
        configured={configured}
        busy={busy}
        canSend={Boolean(value.trim())}
        onSend={onSend}
        onStop={onStop}
        onOpenSettings={onOpenSettings}
      />
    </div>
  );
}
