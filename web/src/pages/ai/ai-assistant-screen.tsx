import { Settings2, Trash2 } from 'lucide-react';
import { PageHeader } from '@/components/common/page-header';
import { StatusChip, type StatusChipTone } from '@/components/common/status-chip';
import type { LampStatus } from '@/components/common/status-lamp';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import { SectionPanel } from '@/components/common/section-panel';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { AiChatWorkspace } from './ai-chat-workspace';
import { AiSettingsDialog } from './ai-settings-dialog';
import { useAiAssistant } from './use-ai-assistant';

const STATUS_TONE: Record<LampStatus, StatusChipTone> = {
  ok: 'success',
  warn: 'warn',
  error: 'danger',
  busy: 'info',
  idle: 'neutral',
};

function AiHeaderActions({
  status,
  configured,
  hasHistory,
  settingsLoaded,
  onClear,
  onOpenSettings,
}: {
  status: { status: LampStatus; label: string; detail?: string };
  configured: boolean;
  hasHistory: boolean;
  settingsLoaded: boolean;
  onClear: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <>
      <StatusChip tone={STATUS_TONE[status.status]} testId="ai-status-chip" title={status.detail}>
        {status.label}
      </StatusChip>
      <Button
        variant="ghost"
        size="lg"
        onClick={onClear}
        disabled={!hasHistory}
        aria-label="清空对话"
        title={hasHistory ? '清空当前对话' : '还没有对话记录'}
        data-testid="action-ai-clear"
      >
        <Trash2 aria-hidden className="size-4" />
        <span className="max-md:sr-only">清空对话</span>
      </Button>
      <Button
        variant={configured ? 'secondary' : 'primary'}
        size="lg"
        onClick={onOpenSettings}
        disabled={!settingsLoaded}
        aria-label="AI 设置"
        title={settingsLoaded ? '打开 AI 设置' : 'AI 配置加载中'}
        data-testid="action-ai-settings"
      >
        <Settings2 aria-hidden className="size-4" />
        <span className="max-md:sr-only">AI 设置</span>
      </Button>
    </>
  );
}

export function AiAssistantScreen() {
  const ai = useAiAssistant();
  const settingsQuery = ai.settingsQuery;

  return (
    <div className="flex flex-col gap-1" data-testid="page-ai">
      <PageHeader
        title="AI 助手"
        description="问答、诊断与生成资源；提案确认后才会写入。历史仅保存在当前页面内存。"
        actions={
          <AiHeaderActions
            status={ai.status}
            configured={ai.configured}
            hasHistory={ai.chat.messages.length > 0}
            settingsLoaded={Boolean(ai.settings)}
            onClear={() => ai.setClearOpen(true)}
            onOpenSettings={() => ai.setSettingsOpen(true)}
          />
        }
      />

      {settingsQuery.isPending ? (
        <SectionPanel title="AI 配置" dense>
          <LoadingState variant="form" rows={4} label="正在加载 AI 配置" />
        </SectionPanel>
      ) : settingsQuery.isError ? (
        <ErrorState
          title="AI 配置加载失败"
          error={settingsQuery.error}
          onRetry={() => void settingsQuery.refetch()}
        />
      ) : (
        <AiChatWorkspace ai={ai} />
      )}

      <ConfirmDialog
        open={ai.clearOpen}
        onOpenChange={ai.setClearOpen}
        title="清空对话"
        description="清空后 AI 将无法看到之前的讨论记录，但不会影响已保存的配置。历史仅存在于当前页面内存。"
        confirmLabel="清空"
        tone="danger"
        onConfirm={() => {
          ai.setClearOpen(false);
          ai.chat.clear();
        }}
      />
      <AiSettingsDialog
        open={ai.settingsOpen}
        onOpenChange={ai.setSettingsOpen}
        settings={ai.settings}
        onSaved={ai.handleSaved}
      />
    </div>
  );
}
