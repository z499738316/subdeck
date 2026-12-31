/**
 * 助手回答反馈状态与请求（Phase 4 批 5，02-ui §3.4 / §5.7）：
 * 无乐观更新；成功回填本地状态并同步会话详情缓存；404 整体隐藏且不显示错误。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { FEEDBACK_REASONS } from '@/lib/ai-workbench-labels';
import type {
  AiWorkbenchConversationDetailResponse,
  AiWorkbenchFeedbackResponse,
  AiWorkbenchMessageFeedbackSetRequest,
  AiWorkbenchMessageView,
} from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { WORKBENCH_KEY_ROOT } from './use-conversation';

export interface MessageFeedbackState {
  rating: 'up' | 'down';
  reasons: string[];
  note: string;
}

const REASON_VALUES = new Set<string>(FEEDBACK_REASONS.map((reason) => reason.value));

/** 防御性读取 message.meta.feedback。 */
export function readMessageFeedback(
  meta: Record<string, unknown> | null,
): MessageFeedbackState | null {
  if (meta === null || typeof meta !== 'object') return null;
  const raw = meta.feedback;
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.rating !== 'up' && record.rating !== 'down') return null;
  const reasons = Array.isArray(record.reasons)
    ? [
        ...new Set(
          record.reasons.filter(
            (item): item is string => typeof item === 'string' && REASON_VALUES.has(item),
          ),
        ),
      ]
    : [];
  const note = typeof record.note === 'string' ? record.note : '';
  return { rating: record.rating, reasons, note };
}

function feedbackFromResponse(item: AiWorkbenchFeedbackResponse['data']): MessageFeedbackState {
  return {
    rating: item.rating,
    reasons: [...new Set(item.reasons.filter((reason) => REASON_VALUES.has(reason)))],
    note: item.note,
  };
}

export function feedbackErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 422) return error.message || '反馈没有提交，稍后再试';
    if (error.status === 429) return '操作太频繁，稍后再试';
  }
  return '反馈没有提交，稍后再试';
}

function mergeFeedbackInDetail(
  detail: AiWorkbenchConversationDetailResponse | undefined,
  messageId: number,
  feedback: MessageFeedbackState | null,
): AiWorkbenchConversationDetailResponse | undefined {
  if (detail === undefined) return detail;
  let found = false;
  const messages = detail.data.messages.map((message) => {
    if (message.id !== messageId) return message;
    found = true;
    const meta: Record<string, unknown> = { ...(message.meta ?? {}) };
    if (feedback === null) delete meta.feedback;
    else meta.feedback = { ...feedback };
    return { ...message, meta };
  });
  if (!found) return detail;
  return { ...detail, data: { ...detail.data, messages } };
}

function hideOnNotFound(
  groupRef: React.RefObject<HTMLDivElement | null>,
  setHidden: (hidden: boolean) => void,
): void {
  const active = document.activeElement;
  if (active !== null && groupRef.current?.contains(active) === true) {
    const log = document.querySelector('[role="log"]') as HTMLElement | null;
    log?.focus();
  }
  setHidden(true);
}

function buildPayload(reasons: string[], note: string): AiWorkbenchMessageFeedbackSetRequest {
  const picked = FEEDBACK_REASONS.map((reason) => reason.value).filter((value) =>
    reasons.includes(value),
  );
  const trimmed = note.trim();
  const body: AiWorkbenchMessageFeedbackSetRequest = { rating: 'down' };
  if (picked.length > 0) body.reasons = picked;
  if (trimmed !== '') body.note = trimmed;
  return body;
}

interface ActionContext {
  messageId: number;
  feedback: MessageFeedbackState | null;
  draftReasons: string[];
  draftNote: string;
  apply(next: MessageFeedbackState | null): void;
  setOpen(open: boolean): void;
  setDraftReasons(next: string[]): void;
  setDraftNote(next: string): void;
  setError(next: string | null): void;
  run(action: () => Promise<void>): void;
}

function upAction(ctx: ActionContext): void {
  ctx.run(async () => {
    if (ctx.feedback?.rating === 'up') {
      await aiWorkbenchApi.messageFeedbackClear(ctx.messageId);
      ctx.apply(null);
      ctx.setOpen(false);
      return;
    }
    const result = await aiWorkbenchApi.messageFeedbackSet(ctx.messageId, { rating: 'up' });
    ctx.apply(feedbackFromResponse(result.data));
    ctx.setOpen(false);
    ctx.setDraftReasons([]);
    ctx.setDraftNote('');
  });
}

function downAction(ctx: ActionContext): void {
  ctx.run(async () => {
    if (ctx.feedback?.rating === 'down') {
      await aiWorkbenchApi.messageFeedbackClear(ctx.messageId);
      ctx.apply(null);
      ctx.setOpen(false);
      return;
    }
    const result = await aiWorkbenchApi.messageFeedbackSet(ctx.messageId, { rating: 'down' });
    ctx.apply(feedbackFromResponse(result.data));
    ctx.setDraftReasons([]);
    ctx.setDraftNote('');
    ctx.setOpen(true);
  });
}

function submitAction(ctx: ActionContext): void {
  const body = buildPayload(ctx.draftReasons, ctx.draftNote);
  ctx.run(async () => {
    const result = await aiWorkbenchApi.messageFeedbackSet(ctx.messageId, body);
    ctx.apply(feedbackFromResponse(result.data));
    ctx.setOpen(false);
  });
}

function openReasonsAction(ctx: ActionContext): void {
  ctx.setError(null);
  ctx.setDraftReasons(ctx.feedback?.reasons ?? []);
  ctx.setDraftNote(ctx.feedback?.note ?? '');
  ctx.setOpen(true);
}

export interface FeedbackActions {
  toggleReason(value: string, checked: boolean): void;
  openReasons(): void;
  cancel(): void;
  submit(): void;
  chooseUp(): void;
  chooseDown(): void;
}

function createActions(ctx: ActionContext): FeedbackActions {
  return {
    toggleReason: (value, checked) =>
      ctx.setDraftReasons(
        checked
          ? ctx.draftReasons.includes(value)
            ? ctx.draftReasons
            : [...ctx.draftReasons, value]
          : ctx.draftReasons.filter((item) => item !== value),
      ),
    openReasons: () => openReasonsAction(ctx),
    cancel: () => {
      ctx.setError(null);
      ctx.setOpen(false);
    },
    submit: () => submitAction(ctx),
    chooseUp: () => upAction(ctx),
    chooseDown: () => downAction(ctx),
  };
}

export interface UseMessageFeedbackResult {
  groupRef: React.RefObject<HTMLDivElement | null>;
  feedback: MessageFeedbackState | null;
  open: boolean;
  hidden: boolean;
  saving: boolean;
  error: string | null;
  draftReasons: string[];
  draftNote: string;
  setDraftNote(value: string): void;
  toggleReason(value: string, checked: boolean): void;
  openReasons(): void;
  cancel(): void;
  submit(): void;
  chooseUp(): void;
  chooseDown(): void;
}

function useFeedbackRun(
  savingRef: React.RefObject<boolean>,
  setSaving: (saving: boolean) => void,
  setError: (error: string | null) => void,
  groupRef: React.RefObject<HTMLDivElement | null>,
  setHidden: (hidden: boolean) => void,
): (action: () => Promise<void>) => void {
  return React.useCallback(
    (action: () => Promise<void>): void => {
      if (savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      setError(null);
      void action()
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) hideOnNotFound(groupRef, setHidden);
          else setError(feedbackErrorMessage(err));
        })
        .finally(() => {
          savingRef.current = false;
          setSaving(false);
        });
    },
    [groupRef, savingRef, setError, setHidden, setSaving],
  );
}

export function useMessageFeedback(message: AiWorkbenchMessageView): UseMessageFeedbackResult {
  const queryClient = useQueryClient();
  const groupRef = React.useRef<HTMLDivElement | null>(null);
  const [feedback, setFeedback] = React.useState<MessageFeedbackState | null>(() =>
    readMessageFeedback(message.meta),
  );
  const [open, setOpen] = React.useState(false);
  const [hidden, setHidden] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [draftReasons, setDraftReasons] = React.useState<string[]>([]);
  const [draftNote, setDraftNote] = React.useState('');
  const savingRef = React.useRef(false);
  const apply = React.useCallback(
    (next: MessageFeedbackState | null): void => {
      setFeedback(next);
      queryClient.setQueriesData<AiWorkbenchConversationDetailResponse>(
        { queryKey: [WORKBENCH_KEY_ROOT, 'conversation'] },
        (old) => mergeFeedbackInDetail(old, message.id, next),
      );
    },
    [message.id, queryClient],
  );
  const run = useFeedbackRun(savingRef, setSaving, setError, groupRef, setHidden);
  const ctx: ActionContext = {
    messageId: message.id,
    feedback,
    draftReasons,
    draftNote,
    apply,
    setOpen,
    setDraftReasons,
    setDraftNote,
    setError,
    run,
  };
  return {
    groupRef,
    feedback,
    open,
    hidden,
    saving,
    error,
    draftReasons,
    draftNote,
    setDraftNote,
    ...createActions(ctx),
  };
}
