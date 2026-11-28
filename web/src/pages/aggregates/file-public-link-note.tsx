import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { aggregateUrl, withToken, type AggregateFormState } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { InlineNote } from './ui-bits';

/** 编辑态公开链接行：复制入口与 pending/停用提示；新建态不渲染。 */
export function FilePublicLinkNote({
  existing,
  form,
}: {
  existing: Aggregate;
  form: AggregateFormState;
}) {
  const vaultKey = aggregateSecretKey(existing.id);
  const tokenPending = form.tokenKind === 'set' || form.tokenKind === 'clear';
  const disabledReason = tokenPending
    ? '保存后可用'
    : existing.publicPath
      ? undefined
      : '暂无公开路径';
  const copy = useProtectedCopy({
    objectKey: vaultKey,
    getToken: () => secretVault.get(vaultKey),
    refresh: async () => {
      await api.aggregate(existing.id);
    },
    buildUrl: (token) => withToken(aggregateUrl(existing.publicPath), token),
    hasToken: aggregateHasStoredToken(existing),
    disabledReason,
  });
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
      {existing.enabled ? null : <p className="text-meta text-warn">当前已停用，链接返回 404。</p>}
      <InlineNote>创建后固定，重命名和成员调整不会改变。</InlineNote>
    </div>
  );
}
