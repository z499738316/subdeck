import { OneTimeSecret } from '@/components/common/one-time-secret';
import { StatusLamp, statusFromString } from '@/components/common/status-lamp';
import { TypeBadge } from '@/components/common/type-badge';
import { ResourceEditorLoading } from '@/pages/resources/shell/resource-editor-state';
import type { ResourceEditorSaveState } from '@/pages/resources/shell/resource-editor-header';
import type { ResourceEditorSection } from '@/pages/resources/shell/resource-editor-shell';
import type { SubscriptionEditorState } from './use-subscription-editor';
import {
  SubscriptionAdvancedFields,
  SubscriptionBasicFields,
  SubscriptionSourceFields,
} from '@/pages/aggregates/subscription-editor-form';
import { Alert } from '@/pages/aggregates/ui-bits';

function ErrorList({ errors }: { errors: string[] }) {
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

export function SubscriptionEditorBadges({ source }: { source: 'remote' | 'local' }) {
  return (
    <TypeBadge
      code={source}
      label={source === 'remote' ? '远程' : '本地'}
      mono={false}
      className="shrink-0 overflow-hidden"
    />
  );
}

export function SubscriptionEditorStatus({ enabled }: { enabled: boolean }) {
  return (
    <StatusLamp
      status={statusFromString(enabled ? 'enabled' : 'disabled')}
      label={enabled ? '已启用' : '已停用'}
    />
  );
}

export function subscriptionEditorSummary(editor: SubscriptionEditorState): string {
  const { form } = editor.state;
  const title = form.displayName.trim() || '未命名';
  return `${title} · ${processCount(form.process)} 个流程`;
}

export function subscriptionMessages(editor: SubscriptionEditorState) {
  const { errors } = editor.state;
  if (!errors.length && !editor.oneTimeLink) return undefined;
  return (
    <>
      <ErrorList errors={errors} />
      {editor.oneTimeLink ? (
        <OneTimeSecret
          title="一次性订阅链接"
          items={[
            { label: '订阅链接', value: editor.oneTimeLink, masked: true, copyLabel: '复制链接' },
          ]}
          description="包含访问密钥，关闭后不再显示；请立即复制。"
          onCopied={() => editor.setOneTimeCopied(true)}
          onClose={editor.finishOneTime}
        />
      ) : null}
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
  const { form, patch } = editor.state;
  return [
    {
      id: 'basic',
      label: '基本',
      render: () => (
        <SubscriptionBasicFields form={form} patch={patch} hasStored={editor.hasStored} />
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
        />
      ),
    },
    {
      id: 'advanced',
      label: '高级',
      render: () => <SubscriptionAdvancedFields form={form} patch={patch} />,
    },
  ];
}
