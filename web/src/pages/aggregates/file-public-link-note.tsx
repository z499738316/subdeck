import type { Aggregate } from './aggregate-types';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';
import type { AggregateFormState } from './aggregate-model';
import { InlineNote } from './ui-bits';

/** 编辑态公开链接行：复制入口与 pending/停用提示；新建态不渲染。 */
export function FilePublicLinkNote({
  existing,
  form,
}: {
  existing: Aggregate;
  form: AggregateFormState;
}) {
  const tokenPending = form.tokenKind === 'set' || form.tokenKind === 'clear';
  const disabledReason = tokenPending
    ? '保存后可用'
    : existing.publicPath
      ? undefined
      : '暂无公开路径';
  const copy = useAggregateLinkCopy(existing, { disabledReason });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label text-text-soft">公开链接</span>
        <code className="min-w-0 break-all font-mono text-meta text-text-soft">
          {existing.publicPath || '暂无公开路径'}
        </code>
        <ProtectedCopyButton
          copy={copy}
          protectedLabel="复制受保护链接"
          publicLabel="复制链接"
          objectLabel={existing.name}
          size="sm"
        />
      </div>
      {existing.enabled ? null : <p className="text-meta text-warn">当前停用，链接返回 404。</p>}
      <InlineNote>创建后固定，不可修改；重命名和成员调整不会改变。</InlineNote>
    </div>
  );
}
