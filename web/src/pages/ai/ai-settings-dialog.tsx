import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { SettingsView } from '@/lib/contracts/generated';
import { AiSettingsFields } from './ai-settings-fields';
import { useAiSettingsForm, type AiSettingsNote } from './use-ai-settings-form';

export interface AiSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: SettingsView | null;
  onSaved: (settings: SettingsView) => void;
}

const noteClass: Record<AiSettingsNote['tone'], string> = {
  info: 'border-info/40 bg-info-soft text-info',
  success: 'border-success/40 bg-success-soft text-success',
  error: 'border-danger/40 bg-danger-soft text-danger',
};

function AiSettingsFooter({
  saving,
  onClose,
  onSaveTest,
  onSave,
}: {
  saving: boolean;
  onClose: () => void;
  onSaveTest: () => void;
  onSave: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="ghost" disabled={saving} onClick={onSaveTest} className="sm:mr-auto">
        保存并测试
      </Button>
      <Button variant="secondary" disabled={saving} onClick={onClose}>
        取消
      </Button>
      <Button variant="primary" loading={saving} loadingLabel="保存中…" onClick={onSave}>
        保存
      </Button>
    </DialogFooter>
  );
}

function AiSettingsBody({
  editor,
  onClearKey,
}: {
  editor: ReturnType<typeof useAiSettingsForm>;
  onClearKey: () => void;
}) {
  return (
    <DialogBody>
      <AiSettingsFields
        form={editor.form}
        hasKey={editor.hasKey}
        keyValue={editor.keyValue}
        disabled={editor.saving}
        onField={editor.setField}
        onKeyChange={editor.setKey}
        onClearKey={onClearKey}
      />
      {editor.note ? (
        <p
          role={editor.note.tone === 'error' ? 'alert' : 'status'}
          className={`mt-4 rounded-sm border px-2.5 py-2 text-body ${noteClass[editor.note.tone]}`}
        >
          {editor.note.text}
        </p>
      ) : null}
    </DialogBody>
  );
}

interface AiSettingsConfirmsProps {
  discardOpen: boolean;
  setDiscardOpen: (open: boolean) => void;
  clearOpen: boolean;
  setClearOpen: (open: boolean) => void;
  clearError: string | null;
  setClearError: (message: string | null) => void;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onClearKey: () => void;
}

function AiSettingsConfirms({
  discardOpen,
  setDiscardOpen,
  clearOpen,
  setClearOpen,
  clearError,
  setClearError,
  saving,
  onOpenChange,
  onClearKey,
}: AiSettingsConfirmsProps) {
  return (
    <>
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后本次修改不会保存。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        tone="danger"
        onConfirm={() => {
          setDiscardOpen(false);
          onOpenChange(false);
        }}
      />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(next) => {
          setClearOpen(next);
          if (next) setClearError(null);
        }}
        title="清除 API Key"
        description="清除后 AI 助手将无法使用，直到重新填写密钥。"
        confirmLabel="清除密钥"
        tone="danger"
        requireCheckbox="我确认上游不需要鉴权，且清除后 AI 助手将停止工作"
        loading={saving}
        error={clearError}
        onConfirm={onClearKey}
      />
    </>
  );
}

function aiSettingsDialogFrame({
  open,
  onOpenChange,
  editor,
  onClose,
  onSaveTest,
  onSave,
  onClearKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editor: ReturnType<typeof useAiSettingsForm>;
  onClose: () => void;
  onSaveTest: () => void;
  onSave: () => void;
  onClearKey: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-ai-settings">
        <DialogHeader>
          <DialogTitle>AI 设置</DialogTitle>
          <DialogDescription>
            兼容 OpenAI Chat Completions 协议：DeepSeek、OpenAI、Moonshot、各类中转站均可。
          </DialogDescription>
        </DialogHeader>
        <AiSettingsBody editor={editor} onClearKey={onClearKey} />
        <AiSettingsFooter
          saving={editor.saving}
          onClose={onClose}
          onSaveTest={onSaveTest}
          onSave={onSave}
        />
      </DialogContent>
    </Dialog>
  );
}

export function AiSettingsDialog({ open, onOpenChange, settings, onSaved }: AiSettingsDialogProps) {
  const editor = useAiSettingsForm({ open, settings, onSaved });
  const [discardOpen, setDiscardOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  function requestClose() {
    if (editor.dirty) setDiscardOpen(true);
    else onOpenChange(false);
  }

  function handleOpenChange(next: boolean) {
    if (next) onOpenChange(true);
    else requestClose();
  }

  async function handleSave(test: boolean) {
    const shouldClose = await editor.persist(test);
    if (shouldClose) onOpenChange(false);
  }

  async function handleClearKey() {
    setClearError(null);
    const cleared = await editor.clearKey();
    if (cleared) setClearOpen(false);
    else setClearError('清除失败，请稍后重试');
  }

  return (
    <>
      {aiSettingsDialogFrame({
        open,
        onOpenChange: handleOpenChange,
        editor,
        onClose: requestClose,
        onSaveTest: () => void handleSave(true),
        onSave: () => void handleSave(false),
        onClearKey: () => {
          setClearError(null);
          setClearOpen(true);
        },
      })}
      <AiSettingsConfirms
        discardOpen={discardOpen}
        setDiscardOpen={setDiscardOpen}
        clearOpen={clearOpen}
        setClearOpen={setClearOpen}
        clearError={clearError}
        setClearError={setClearError}
        saving={editor.saving}
        onOpenChange={onOpenChange}
        onClearKey={() => void handleClearKey()}
      />
    </>
  );
}
