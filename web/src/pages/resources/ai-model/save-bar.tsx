import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusLamp } from '@/components/common/status-lamp';
import type { AiModelEditor } from './use-ai-model-editor';

export function SaveBar({ editor }: { editor: AiModelEditor }) {
  const conflict = Boolean(editor.saveError?.includes('重新加载'));
  return (
    <div className="sticky bottom-[calc(var(--layout-bottomnav)+var(--layout-footer-mobile)+env(safe-area-inset-bottom))] z-[var(--z-sticky)] mt-5 rounded-t-md border border-border-soft bg-surface-raised px-3 py-2.5 shadow-panel lg:bottom-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <StatusLamp
            status={editor.saving ? 'busy' : editor.dirty ? 'warn' : 'ok'}
            label={editor.saving ? '正在保存' : editor.dirty ? '有未保存修改' : '已保存'}
            detail={editor.saving ? undefined : editor.dirty ? '离开前请保存' : undefined}
          />
          <div data-testid="editor-dirty" className="sr-only">
            {editor.dirty ? 'dirty' : 'clean'}
          </div>
          {editor.saveError ? (
            <p
              role="alert"
              data-testid={conflict ? 'editor-conflict' : undefined}
              className="text-meta text-danger"
            >
              {editor.saveError}
            </p>
          ) : null}
        </div>
        <Button
          variant="primary"
          size="lg"
          loading={editor.saving}
          disabled={!editor.dirty || editor.saving}
          onClick={editor.submit}
          data-testid="editor-save"
        >
          <Save aria-hidden className="size-4" />
          保存 AI 模型
        </Button>
      </div>
    </div>
  );
}
