import { AiCompose } from './ai-compose';
import { AiContextPanel, AiMobileContext } from './ai-context-panel';
import { AiMessageList } from './ai-message-list';
import type { AiAssistantController } from './use-ai-assistant';

export function AiChatWorkspace({ ai }: { ai: AiAssistantController }) {
  const openSettings = () => ai.setSettingsOpen(true);
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[280px_minmax(0,1fr)]">
      <div className="hidden xl:block">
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
      <div className="mx-auto flex min-h-[60vh] w-full min-w-0 max-w-[760px] flex-col">
        <AiMobileContext
          task={ai.task}
          onTaskChange={ai.setTask}
          busy={ai.chat.busy}
          suggestions={ai.suggestions}
          onSuggestion={ai.composer.handleSuggestion}
        />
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
