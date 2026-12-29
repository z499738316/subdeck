/**
 * 发送消息 hook（批次 4 收尾拆分，02-ui §6.2 / §4.5）：新建会话、发送消息、引用组装；
 * 403 走无权视图，其余错误映射为固定文案（不展示堆栈/地址/内部路径）。
 * 拆分自 ai-workbench-page.tsx（只挪结构，不改行为与文案）。
 */
import * as React from 'react';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { useComposerDraft } from './use-composer-draft';

/** 输入区错误映射（01 §4.5：固定文案，不展示堆栈/地址/内部路径）。 */
function composerErrorOf(
  error: unknown,
): { message: string; action?: 'settings' | 'clear-reference' } | null {
  if (!(error instanceof ApiError)) return null;
  const table: Record<string, string> = {
    role_not_found: '没有这个角色，换一种说法再试',
    invalid_reference: '引用的对象不存在，请重新选择',
    run_concurrency_limit: error.message,
    conversation_busy: '这个对话里有运行还在进行',
    rate_limited: '发送太频繁，稍后再试',
    service_converging: '服务正在恢复，稍后再试',
  };
  const message = table[error.code ?? ''] ?? (error.status >= 400 ? error.message : null);
  if (message === null) return null;
  return { message, action: error.code === 'invalid_reference' ? 'clear-reference' : undefined };
}

export interface SendMessageOptions {
  conversationId: number | null;
  composer: ReturnType<typeof useComposerDraft>;
  /** 发送成功后刷新会话数据。 */
  reload(): void;
  /** 写地址参数（selectConversation）。 */
  selectConversation(id: number | null): void;
}

export interface WorkbenchSendMessage {
  /** 403（无权访问）：整页换无权视图。 */
  forbidden: boolean;
  sending: boolean;
  submitError: { message: string; action?: 'settings' | 'clear-reference' } | null;
  /** 切换会话并清掉提交错误（原 openConversation 回调）。 */
  openConversation(id: number | null): void;
  send(): Promise<void>;
}

export function useWorkbenchSendMessage(options: SendMessageOptions): WorkbenchSendMessage {
  const { conversationId, composer, reload, selectConversation } = options;
  const [forbidden, setForbidden] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<{
    message: string;
    action?: 'settings' | 'clear-reference';
  } | null>(null);
  const [sending, setSending] = React.useState(false);
  const openConversation = React.useCallback(
    (id: number | null) => {
      selectConversation(id);
      setSubmitError(null);
    },
    [selectConversation],
  );
  const send = React.useCallback(async () => {
    const content = composer.draft.trim();
    if (content === '' || sending) return;
    setSending(true);
    setSubmitError(null);
    try {
      let targetId = conversationId;
      if (targetId === null) {
        const created = await aiWorkbenchApi.conversationCreate({});
        targetId = created.data.id;
        openConversation(targetId);
      }
      const references =
        composer.reference !== null
          ? [{ type: composer.reference.type, id: composer.reference.id }]
          : undefined;
      await aiWorkbenchApi.messageCreate(targetId, { content, references });
      composer.clear();
      reload();
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setForbidden(true);
      } else {
        const mapped = composerErrorOf(error) ?? { message: '发送没有完成，稍后再试' };
        // 引用对象不存在（invalid_reference）：固定文案 + 清除引用（02-ui §4.1.5 / AC-02-7）。
        if (mapped.action === 'clear-reference') composer.setReference(null);
        setSubmitError(mapped);
      }
    } finally {
      setSending(false);
    }
  }, [composer, conversationId, openConversation, reload, sending]);
  return { forbidden, sending, submitError, openConversation, send };
}
