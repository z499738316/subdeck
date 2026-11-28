import { AiCompose } from './ai-compose';
import { AiContextPanel, AiMobileContext } from './ai-context-panel';
import { AiMessageList } from './ai-message-list';
import type { AiAssistantController } from './use-ai-assistant';

export function AiChatWorkspace({ ai }: { ai: AiAssistantController }) {
  const openSettings = () => ai.setSettingsOpen(true);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)] xl:gap-6">
      <div className="hidden lg:block">
        <AiContextPanel
          task={ai.task}
          onTaskChange={ai.setTask}
          configured={ai.configured}
          busy={ai.chat.busy}
          suggestions={ai.suggestions}
          onSuggestion={ai.composer.handleSuggestion}
          onOpenSettings={openSettings}
        />
      </div>
      <div className="mx-auto flex min-h-[60vh] w-full min-w-0 max-w-[900px] flex-col">
        <details className="mb-3 rounded-md border border-border-soft bg-surface px-4 py-2 lg:hidden">
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-label font-medium text-text-soft">
            任务与建议
            <span className="ml-auto font-mono text-meta text-dim">{ai.task}</span>
          </summary>
          <div className="pt-2">
            <AiMobileContext
              task={ai.task}
              onTaskChange={ai.setTask}
              busy={ai.chat.busy}
              suggestions={ai.suggestions}
              onSuggestion={ai.composer.handleSuggestion}
            />
          </div>
        </details>
        <AiMessageList
          messages={ai.chat.messages}
          busy={ai.chat.busy}
          configured={ai.configured}
          actions={ai.actions}
          onOpenSettings={openSettings}
          onRetry={ai.chat.retry}
          onContinue={ai.composer.handleContinue}
          onDiagnose={ai.composer.handleDiagnose}
        />
        <AiCompose
          value={ai.composer.input}
          onChange={ai.composer.setInput}
          configured={ai.configured}
          busy={ai.chat.busy}
          task={ai.task}
          desiredKind={ai.desiredKind}
          onDesiredKindChange={ai.setDesiredKind}
          onSend={ai.composer.handleSend}
          onStop={ai.chat.stop}
          onOpenSettings={openSettings}
          textareaRef={ai.composer.inputRef}
        />
      </div>
    </div>
  );
}
