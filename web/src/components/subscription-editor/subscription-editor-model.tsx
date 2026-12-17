import { useEffect, useRef } from 'react';
import { ResourceEditorLoading } from '@/pages/resources/shell/resource-editor-state';
import type { ResourceEditorSaveState } from '@/pages/resources/shell/resource-editor-header';
import type { ResourceEditorSection } from '@/pages/resources/shell/resource-editor-shell';
import type { SubscriptionEditorState } from './use-subscription-editor';
import {
  SubscriptionAdvancedFields,
  SubscriptionBasicFields,
  SubscriptionSourceFields,
} from '@/pages/aggregates/subscription-editor-form';
import {
  firstSubscriptionFieldError,
  focusSubscriptionField,
  subscriptionFieldSection,
} from '@/pages/aggregates/subscription-editor-state';
import { Button } from '@/components/ui/button';
import { Alert } from '@/pages/aggregates/ui-bits';

function renderErrorList(errors: string[]) {
  if (!errors.length) return null;
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="list-disc pl-4">
        {errors.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Alert>
  );
}

export function processCount(process: string): number {
  try {
    const parsed: unknown = JSON.parse(process || '[]');
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function subscriptionSaveState(
  saving: boolean,
  dirty: boolean,
  isNew: boolean,
): ResourceEditorSaveState {
  if (saving) return { status: 'busy', label: '正在保存' };
  if (dirty) return { status: 'warn', label: '有未保存修改' };
  if (isNew) return { status: 'idle', label: '未保存' };
  return { status: 'ok', label: '已保存' };
}

export function subscriptionEditorSummary(editor: SubscriptionEditorState): string {
  const { form } = editor.state;
  const title = form.displayName.trim() || '未命名';
  return `${title} · ${processCount(form.process)} 个流程`;
}

export function subscriptionMessages(editor: SubscriptionEditorState) {
  const unavailable = editor.state.engineUnavailable;
  return (
    <>
      {unavailable ? (
        <Alert
          tone="danger"
          title={
            unavailable === 'edit' ? '订阅引擎不可达，修改未保存' : '订阅引擎不可达，创建未保存'
          }
          actions={
            <Button
              variant="secondary"
              size="sm"
              loading={editor.saving}
              onClick={editor.save}
              className="max-md:w-full"
              data-testid="action-retry-save-subscription"
            >
              重试保存
            </Button>
          }
        >
          请检查订阅引擎或稍后重新保存；当前表单内容保留。
        </Alert>
      ) : null}
      {renderErrorList(editor.state.errors)}
    </>
  );
}

export function subscriptionSections(
  editor: SubscriptionEditorState,
  variant: 'page' | 'sheet',
): ResourceEditorSection[] {
  if (editor.loading) {
    return [
      {
        id: 'basic',
        label: '基本',
        render: () => <ResourceEditorLoading label="正在加载代理订阅" variant={variant} />,
      },
    ];
  }
  const { form, patch, fieldErrors } = editor.state;
  return [
    {
      id: 'basic',
      label: '基本',
      render: () => (
        <SubscriptionBasicFields
          form={form}
          patch={patch}
          hasStored={editor.hasStored}
          fieldErrors={fieldErrors}
        />
      ),
    },
    {
      id: 'source',
      label: '来源',
      render: () => (
        <SubscriptionSourceFields
          form={form}
          patch={patch}
          preview={editor.state.preview}
          previewing={editor.state.previewing}
          onPreview={editor.doPreview}
          fieldErrors={fieldErrors}
        />
      ),
    },
    {
      id: 'advanced',
      label: '高级',
      render: () => (
        <SubscriptionAdvancedFields form={form} patch={patch} fieldErrors={fieldErrors} />
      ),
    },
  ];
}

/** 校验失败后切到首个错误字段所在分区并把焦点移过去（页面与 Sheet 共用）。 */
export function useSubscriptionErrorFocus(
  editor: SubscriptionEditorState,
  activeSection: string,
  onSectionChange: (id: string) => void,
) {
  const { fieldErrors } = editor.state;
  const activeRef = useRef(activeSection);
  activeRef.current = activeSection;
  const changeRef = useRef(onSectionChange);
  changeRef.current = onSectionChange;
  useEffect(() => {
    const firstField = firstSubscriptionFieldError(fieldErrors);
    if (!firstField) return;
    const section = subscriptionFieldSection(firstField);
    if (section && section !== activeRef.current) changeRef.current(section);
    let attempts = 0;
    let timer = window.setTimeout(function attempt() {
      const ready = !section || activeRef.current === section;
      if (ready && focusSubscriptionField(fieldErrors)) return;
      if (attempts >= 10) return;
      attempts += 1;
      timer = window.setTimeout(attempt, 20);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fieldErrors]);
}
