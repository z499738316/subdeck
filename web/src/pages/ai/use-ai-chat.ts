import { useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import {
  assistantMessage,
  failedMessage,
  isAbortError,
  lastUserIndex,
  toApiMessages,
  userMessage,
  type AiTask,
  type ChatMessage,
} from './ai-model';

interface SendOptions {
  task: AiTask;
  desiredKind: string;
}

export interface AiChatController {
  messages: ChatMessage[];
  busy: boolean;
  send: (text: string, options: SendOptions) => boolean;
  stop: () => void;
  retry: () => void;
  clear: () => void;
  updateMessage: (id: string, updater: (message: ChatMessage) => ChatMessage) => void;
}

interface ChatRuntime {
  configured: boolean;
  messagesRef: RefObject<ChatMessage[]>;
  busyRef: RefObject<boolean>;
  abortRef: RefObject<AbortController | null>;
  mountedRef: RefObject<boolean>;
  lastRequestRef: RefObject<SendOptions>;
  commit: (next: ChatMessage[]) => void;
  setBusy: (value: boolean) => void;
}

async function runRequest(runtime: ChatRuntime, options: SendOptions) {
  runtime.busyRef.current = true;
  runtime.setBusy(true);
  const controller = new AbortController();
  runtime.abortRef.current = controller;
  try {
    const result = await api.aiChat(
      {
        messages: toApiMessages(runtime.messagesRef.current),
        task: options.task,
        desiredKind: options.desiredKind || undefined,
      },
      controller.signal,
    );
    if (!runtime.mountedRef.current) return;
    runtime.commit([...runtime.messagesRef.current, assistantMessage(result, options.task)]);
  } catch (error) {
    if (!runtime.mountedRef.current) return;
    if (isAbortError(error)) {
      toast.info('已停止生成');
    } else {
      runtime.commit([...runtime.messagesRef.current, failedMessage(error, options.task)]);
    }
  } finally {
    runtime.busyRef.current = false;
    if (runtime.abortRef.current === controller) runtime.abortRef.current = null;
    if (runtime.mountedRef.current) runtime.setBusy(false);
  }
}

function sendChat(runtime: ChatRuntime, text: string, options: SendOptions): boolean {
  const content = text.trim();
  if (!content || runtime.busyRef.current || !runtime.configured) return false;
  runtime.commit([...runtime.messagesRef.current, userMessage(content)]);
  runtime.lastRequestRef.current = options;
  void runRequest(runtime, options);
  return true;
}

function retryChat(runtime: ChatRuntime) {
  if (runtime.busyRef.current) return;
  const index = lastUserIndex(runtime.messagesRef.current);
  if (index < 0) return;
  runtime.commit(runtime.messagesRef.current.slice(0, index + 1));
  void runRequest(runtime, runtime.lastRequestRef.current);
}

function clearChat(runtime: ChatRuntime) {
  runtime.abortRef.current?.abort();
  runtime.commit([]);
  runtime.lastRequestRef.current = { task: 'chat', desiredKind: '' };
  toast.success('对话已清空');
}

/** 对话历史只存在组件内存里：不写 localStorage / sessionStorage / Query。 */
export function useAiChat(configured: boolean): AiChatController {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const lastRequestRef = useRef<SendOptions>({ task: 'chat', desiredKind: '' });

  useEffect(() => {
    mountedRef.current = true;
    const abort = abortRef;
    return () => {
      mountedRef.current = false;
      abort.current?.abort();
    };
  }, []);

  function commit(next: ChatMessage[]) {
    messagesRef.current = next;
    setMessages(next);
  }

  const runtime: ChatRuntime = {
    configured,
    messagesRef,
    busyRef,
    abortRef,
    mountedRef,
    lastRequestRef,
    commit,
    setBusy,
  };
  return {
    messages,
    busy,
    send: (text, options) => sendChat(runtime, text, options),
    stop: () => abortRef.current?.abort(),
    retry: () => retryChat(runtime),
    clear: () => clearChat(runtime),
    updateMessage: (id, updater) =>
      commit(
        messagesRef.current.map((message) => (message.id === id ? updater(message) : message)),
      ),
  };
}
