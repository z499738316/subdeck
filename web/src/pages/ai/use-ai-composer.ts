import { useRef, useState } from 'react';
import type { AiTask } from './ai-model';
import type { AiChatController } from './use-ai-chat';

interface UseAiComposerOptions {
  task: AiTask;
  desiredKind: string;
  chat: AiChatController;
  setTask: (task: AiTask) => void;
}

export function useAiComposer({ task, desiredKind, chat, setTask }: UseAiComposerOptions) {
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function focusInput() {
    inputRef.current?.focus();
  }

  function handleSend() {
    const kind = task === 'generate_source' ? desiredKind : '';
    if (!chat.send(input, { task, desiredKind: kind })) return;
    setInput('');
    focusInput();
  }

  function handleSuggestion(suggestion: string) {
    setInput(suggestion);
    focusInput();
  }

  function handleContinue() {
    setInput('基于上面的未完成项继续：');
    focusInput();
  }

  function handleDiagnose() {
    if (!chat.busy) setTask('diagnose');
    focusInput();
  }

  return {
    input,
    setInput,
    inputRef,
    handleSend,
    handleSuggestion,
    handleContinue,
    handleDiagnose,
  };
}
