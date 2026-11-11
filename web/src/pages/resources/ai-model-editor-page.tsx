import { FormProvider } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import { PageHeader } from '@/components/common/page-header';
import { SectionNav } from '@/components/common/section-nav';
import { StatusLamp } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import {
  BILLING_MODES,
  SECTION_KEYS,
  SECTION_LABELS,
  modelTypeInfo,
  type SectionKey,
} from './ai-model/constants';
import { EditorHeaderActions } from './ai-model/editor-header-actions';
import { SaveBar } from './ai-model/save-bar';
import { BillingSection } from './ai-model/sections/billing-section';
import { BudgetKeysSection } from './ai-model/sections/budget-keys-section';
import { ModelSection } from './ai-model/sections/model-section';
import { PublishSection } from './ai-model/sections/publish-section';
import { UpstreamSection } from './ai-model/sections/upstream-section';
import { useAiModelEditor, type AiModelEditor } from './ai-model/use-ai-model-editor';
import type { ResourceEditorPageProps } from './types';

function sectionDescription(key: SectionKey, editor: AiModelEditor): string {
  if (key === 'model') return `${editor.values.capabilities.length} 项能力`;
  if (key === 'upstream') return `${editor.values.endpoints.length} 个端点`;
  if (key === 'publish') return editor.values.enabled ? '已启用' : '已停用';
  if (key === 'billing') {
    return BILLING_MODES.find((mode) => mode.value === editor.values.pricingMode)?.label ?? '计费';
  }
  return `${editor.keys.data?.count ?? 0} 个上游密钥`;
}

function EditorPageHeader({
  editor,
  reload,
}: {
  editor: AiModelEditor;
  reload: () => Promise<unknown>;
}) {
  const info = modelTypeInfo(editor.values.modelType);
  return (
    <PageHeader
      index="01"
      eyebrow="AI 模型编辑器"
      title={editor.values.name || '未命名 AI 模型'}
      back={{ to: '/ai-models', label: '返回 AI 模型' }}
      description={
        <span className="flex flex-wrap items-center gap-2">
          <TypeBadge code="ai_model" />
          <TypeBadge label={info?.label ?? editor.values.modelType} mono={false} />
          <StatusLamp
            status={editor.values.enabled ? 'ok' : 'idle'}
            label={editor.values.enabled ? '已启用' : '已停用'}
          />
          <span className="font-mono text-meta text-muted">{editor.resource.publicPath}</span>
        </span>
      }
      actions={<EditorHeaderActions editor={editor} reload={reload} />}
    />
  );
}

function ZeroSaveDialog({ editor }: { editor: AiModelEditor }) {
  return (
    <ConfirmDialog
      open={Boolean(editor.zero)}
      onOpenChange={(open) => (!open ? editor.cancelZero() : undefined)}
      title="将额度改为 0？"
      description={
        editor.zero
          ? `以下字段将从非 0 变为 0，可能导致请求被拒绝或仅告警：${editor.zero.fields.join('、')}`
          : ''
      }
      confirmLabel="确认保存"
      tone="danger"
      loading={editor.saving}
      onConfirm={() => void editor.confirmZeroSave()}
    />
  );
}

export default function AiModelEditorPage({ resource, reload }: ResourceEditorPageProps) {
  const editor = useAiModelEditor(resource, reload);
  const items = SECTION_KEYS.map((key) => ({
    key,
    label: SECTION_LABELS[key],
    description: sectionDescription(key, editor),
  }));

  return (
    <div data-testid="page-ai-editor" className="mx-auto w-full max-w-[1120px]">
      <EditorPageHeader editor={editor} reload={reload} />
      <FormProvider {...editor.form}>
        <div className="flex min-w-0 flex-col gap-4 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start">
          <div className="min-w-0 lg:sticky lg:top-[var(--layout-appbar)]">
            <SectionNav
              items={items}
              value={editor.section}
              onChange={(key) => editor.setSection(key as SectionKey)}
              ariaLabel="AI 模型编辑分区"
            />
            {editor.dirty ? (
              <p className="mt-2 hidden text-meta text-warn lg:block">有未保存的修改</p>
            ) : null}
          </div>
          <div className="flex min-w-0 max-w-[880px] flex-col gap-4">
            <FormErrorSummary
              errors={editor.summaryErrors}
              onNavigate={editor.goToField}
              focusOnMount={editor.submitAttempted}
            />
            <fieldset disabled={editor.saving} className="min-w-0 border-0 p-0">
              {editor.section === 'model' ? <ModelSection editor={editor} /> : null}
              {editor.section === 'upstream' ? <UpstreamSection editor={editor} /> : null}
              {editor.section === 'publish' ? <PublishSection editor={editor} /> : null}
              {editor.section === 'billing' ? <BillingSection editor={editor} /> : null}
              {editor.section === 'budget' ? <BudgetKeysSection editor={editor} /> : null}
            </fieldset>
            <SaveBar editor={editor} />
          </div>
        </div>
      </FormProvider>
      <DirtyGuardDialog
        open={editor.guard.open}
        onStay={editor.guard.stay}
        onDiscard={() => {
          editor.resetAll();
          editor.guard.discard();
        }}
      />
      <ZeroSaveDialog editor={editor} />
    </div>
  );
}
