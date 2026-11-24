import { useState } from 'react';
import { Copy, History, Save, TestTube2, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { ResourceVersionsDialog } from '../resource-versions-dialog';
import { DeleteModelDialog, DuplicateModelDialog } from './editor-dialogs';
import type { AiModelEditor } from './use-ai-model-editor';

function headerSubmitButtons({
  editor,
  onDelete,
}: {
  editor: AiModelEditor;
  onDelete: () => void;
}) {
  return (
    <>
      <Button
        variant="primary"
        size="sm"
        loading={editor.saving}
        disabled={!editor.dirty || editor.saving}
        onClick={editor.submit}
        data-testid="action-save-model"
      >
        <Save aria-hidden className="size-3.5" />
        保存
      </Button>
      <Button
        variant="danger-outline"
        size="sm"
        disabled={editor.saving}
        onClick={onDelete}
        data-testid="action-delete-model"
      >
        <Trash2 aria-hidden className="size-3.5" />
        删除
      </Button>
    </>
  );
}

function HeaderButtons({
  editor,
  video,
  onHistory,
  onDuplicate,
  onDelete,
}: {
  editor: AiModelEditor;
  video: boolean;
  onHistory: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        loading={editor.testing}
        disabled={editor.testing || editor.saving || video}
        title={video ? '视频类型暂不支持连接测试' : undefined}
        onClick={() => void editor.test()}
        data-testid="action-test-model"
      >
        <TestTube2 aria-hidden className="size-3.5" />
        测试连接
      </Button>
      <Button variant="secondary" size="sm" onClick={onHistory} data-testid="action-history-model">
        <History aria-hidden className="size-3.5" />
        历史
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={editor.saving}
        onClick={onDuplicate}
        data-testid="action-duplicate-model"
      >
        <Copy aria-hidden className="size-3.5" />
        副本
      </Button>
      {headerSubmitButtons({ editor, onDelete })}
    </>
  );
}

export function EditorHeaderActions({
  editor,
  reload,
}: {
  editor: AiModelEditor;
  reload: () => Promise<unknown>;
}) {
  const navigate = useNavigate();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const video = editor.values.modelType === 'video';

  return (
    <>
      <HeaderButtons
        editor={editor}
        video={video}
        onHistory={() => setHistoryOpen(true)}
        onDuplicate={() => setDuplicateOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />
      <ResourceVersionsDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        resourceId={editor.resource.id}
        onRestored={() => {
          setHistoryOpen(false);
          editor.resetAll();
          void reload();
        }}
      />
      <DuplicateModelDialog
        editor={editor}
        open={duplicateOpen}
        onOpenChange={setDuplicateOpen}
        onDuplicated={(id) => {
          editor.resetAll();
          window.setTimeout(() => navigate(`/r/${id}`), 0);
        }}
      />
      <DeleteModelDialog
        editor={editor}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={() => {
          editor.resetAll();
          window.setTimeout(() => navigate('/ai-models'), 0);
        }}
      />
    </>
  );
}
