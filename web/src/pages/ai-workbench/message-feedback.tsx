/**
 * 助手回答反馈控件（Phase 4 批 5，02-ui §3.4 / §4.6 / §5.7）：
 * 👍 / 👎 切换 + 点踩原因多选与备注；状态与请求在 use-message-feedback.ts。
 */
import * as React from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/common/form-field';
import { Textarea } from '@/components/ui/input';
import { FEEDBACK_REASONS } from '@/lib/ai-workbench-labels';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { useMessageFeedback, type UseMessageFeedbackResult } from './use-message-feedback';

const PRESSED_CLASS =
  'aria-pressed:bg-accent-soft aria-pressed:text-accent aria-pressed:border-accent-border';

export interface MessageFeedbackProps {
  message: AiWorkbenchMessageView;
}

function FeedbackIconButtons({
  state,
  regionId,
  downRef,
}: {
  state: UseMessageFeedbackResult;
  regionId: string;
  downRef: React.RefObject<HTMLButtonElement | null>;
}): React.ReactElement {
  const rating = state.feedback?.rating ?? null;
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={rating === 'up'}
        aria-label="赞这条回答"
        disabled={state.saving}
        className={PRESSED_CLASS}
        onClick={state.chooseUp}
        data-testid="message-feedback-up"
      >
        <ThumbsUp aria-hidden className="size-4" />
      </Button>
      <Button
        ref={downRef}
        variant="ghost"
        size="icon-sm"
        aria-pressed={rating === 'down'}
        aria-expanded={state.open}
        aria-controls={regionId}
        aria-label="踩这条回答"
        disabled={state.saving}
        className={PRESSED_CLASS}
        onClick={state.chooseDown}
        data-testid="message-feedback-down"
      >
        <ThumbsDown aria-hidden className="size-4" />
      </Button>
      {rating === 'down' && !state.open ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={false}
          aria-controls={regionId}
          disabled={state.saving}
          onClick={state.openReasons}
          data-testid="message-feedback-more"
        >
          补充原因
        </Button>
      ) : null}
    </>
  );
}

function FeedbackReasonFieldset({
  state,
}: {
  state: UseMessageFeedbackResult;
}): React.ReactElement {
  return (
    <fieldset>
      <legend className="text-sm font-medium">原因（可多选）</legend>
      <div className="grid gap-1 sm:grid-cols-2">
        {FEEDBACK_REASONS.map((reason) => (
          <label key={reason.value} className="flex min-h-10 items-center gap-2 text-sm">
            <Checkbox
              checked={state.draftReasons.includes(reason.value)}
              onCheckedChange={(checked) => state.toggleReason(reason.value, checked === true)}
              data-testid={`message-feedback-reason-${reason.value}`}
            />
            {reason.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function FeedbackDetail({
  state,
  regionId,
  detailRef,
}: {
  state: UseMessageFeedbackResult;
  regionId: string;
  detailRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  return (
    <div
      ref={detailRef}
      id={regionId}
      className="mt-2 w-full rounded-sm border border-border-soft bg-surface-sunken p-3"
      data-testid="message-feedback-detail"
    >
      <FeedbackReasonFieldset state={state} />
      <FormField label="备注" counter={`${state.draftNote.length}/500`} className="mt-3">
        <Textarea
          rows={3}
          maxLength={500}
          placeholder="可选"
          value={state.draftNote}
          onChange={(event) => state.setDraftNote(event.target.value)}
          data-testid="message-feedback-note"
        />
      </FormField>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          loading={state.saving}
          loadingLabel="提交中"
          disabled={state.saving}
          onClick={state.submit}
          data-testid="message-feedback-submit"
        >
          提交
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={state.saving}
          onClick={state.cancel}
          data-testid="message-feedback-cancel"
        >
          取消
        </Button>
      </div>
    </div>
  );
}

export function MessageFeedback({ message }: MessageFeedbackProps): React.ReactElement | null {
  const state = useMessageFeedback(message);
  const regionId = React.useId();
  const downRef = React.useRef<HTMLButtonElement | null>(null);
  const detailRef = React.useRef<HTMLDivElement | null>(null);
  const focusInDetailRef = React.useRef(false);
  const wasOpenRef = React.useRef(state.open);
  React.useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = state.open;
    if (!wasOpen || state.open) return;
    const active = document.activeElement;
    const lostFromDetail =
      focusInDetailRef.current && (active === null || active === document.body);
    focusInDetailRef.current = false;
    if (lostFromDetail) downRef.current?.focus();
  }, [state.open]);
  if (state.hidden) return null;
  return (
    <div
      ref={state.groupRef}
      role="group"
      aria-label="回答反馈"
      aria-busy={state.saving || undefined}
      className="mt-1 flex flex-wrap items-center gap-1"
      data-testid="message-feedback"
      onFocusCapture={(event) => {
        if (detailRef.current?.contains(event.target as Node) === true) {
          focusInDetailRef.current = true;
        }
      }}
    >
      <FeedbackIconButtons state={state} regionId={regionId} downRef={downRef} />
      {state.open ? (
        <FeedbackDetail state={state} regionId={regionId} detailRef={detailRef} />
      ) : null}
      {state.error !== null ? (
        <p
          role="alert"
          className="mt-2 w-full text-meta text-danger"
          data-testid="message-feedback-error"
        >
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
