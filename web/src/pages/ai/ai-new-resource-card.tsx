import { useState } from 'react';
import { Copy, Eye, EyeOff, FilePlus2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TypeBadge } from '@/components/common/type-badge';
import type { AiActionsState } from './use-ai-actions';
import { actionKey } from './use-ai-actions';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { AiCardShell, AiErrorLine, AiPreviewPanel } from './ai-card-shell';
import { contentSize, kindLabel, type AiNewResource, type ChatMessage } from './ai-model';

export interface AiNewResourceCardProps {
  messageId: string;
  message: ChatMessage;
  resource: AiNewResource;
  actions: AiActionsState;
}

function aiNewResourceActions({
  previewOpen,
  copying,
  creating,
  created,
  onTogglePreview,
  onCopy,
  onCreate,
}: {
  previewOpen: boolean;
  copying: boolean;
  creating: boolean;
  created: boolean;
  onTogglePreview: () => void;
  onCopy: () => void;
  onCreate: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button variant="ghost" size="sm" aria-expanded={previewOpen} onClick={onTogglePreview}>
        {previewOpen ? (
          <EyeOff aria-hidden className="size-3.5" />
        ) : (
          <Eye aria-hidden className="size-3.5" />
        )}
        {previewOpen ? '收起预览' : '预览内容'}
      </Button>
      <Button variant="ghost" size="sm" loading={copying} onClick={onCopy}>
        <Copy aria-hidden className="size-3.5" />
        复制内容
      </Button>
      <Button
        variant="primary"
        size="sm"
        loading={creating}
        loadingLabel="创建中…"
        disabled={created}
        onClick={onCreate}
      >
        {created ? '已创建' : '创建资源'}
      </Button>
    </div>
  );
}

export function AiNewResourceCard({
  messageId,
  message,
  resource,
  actions,
}: AiNewResourceCardProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [copying, setCopying] = useState(false);
  const key = actionKey(messageId, 'new-resource');
  const pending = actions.pending[key];
  const error = actions.errors[key];
  const created = Boolean(message.created);

  async function handleCopy() {
    setCopying(true);
    const result = await copyText(resource.content ?? '');
    setCopying(false);
    if (result.ok) toast.success('内容已复制');
    else toast.error('复制失败', result.reason);
  }

  return (
    <AiCardShell
      title="新配置建议"
      icon={<FilePlus2 className="size-3.5" />}
      meta={<span>{contentSize(resource.content)}</span>}
      testId="card-ai-new-resource"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-all text-body font-semibold text-text">
          {resource.name || '未命名资源'}
        </span>
        <TypeBadge code={resource.kind} label={kindLabel(resource.kind, resource.ruleType)} />
      </div>
      {aiNewResourceActions({
        previewOpen,
        copying,
        creating: pending === 'create',
        created,
        onTogglePreview: () => setPreviewOpen((current) => !current),
        onCopy: () => void handleCopy(),
        onCreate: () => void actions.createNewResource(messageId, resource),
      })}
      {error ? <AiErrorLine message={error} /> : null}
      <AiPreviewPanel open={previewOpen} content={resource.content} />
    </AiCardShell>
  );
}
