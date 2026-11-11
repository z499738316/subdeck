import { FormField } from '@/components/common/form-field';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { publicAbsoluteUrl, protectedAbsoluteUrl } from './editor-utils';

/** 只读公开地址：复制入口只在这里；密钥区只负责轮换/清除（02 §2.3.2）。 */
export function PublicAddressField({
  resource,
  hasStoredToken,
}: {
  resource: ResourceDetail;
  hasStoredToken: boolean;
}) {
  const publicUrl = publicAbsoluteUrl(resource.publicPath);
  const vaultKey = resourceSecretKey(resource.id);
  const copy = useProtectedCopy({
    objectKey: `resource-settings:${resource.id}`,
    getToken: () => secretVault.get(vaultKey),
    // 只刷新 vault，不替换路由查询状态，避免打开弹窗时覆盖未保存的表单编辑。
    refresh: async () => {
      await api.resource(String(resource.id));
    },
    buildUrl: (token) => protectedAbsoluteUrl(resource.publicPath, token),
    hasToken: hasStoredToken,
  });
  return (
    <FormField label="公开地址" hint="链接标识由系统随机生成，创建后固定，改名不改链接。">
      <div className="flex flex-wrap items-center gap-1.5">
        <code
          className="min-w-0 flex-1 break-all rounded-sm border border-border bg-surface-sunken px-2.5 py-2 text-meta text-text-soft"
          data-testid="field-public-address"
        >
          {publicUrl}
        </code>
        <ProtectedCopyButton
          copy={copy}
          protectedLabel="复制受保护链接"
          publicLabel="复制公开地址"
          variant="secondary"
          data-testid="action-copy-public-address"
        />
      </div>
      <p className="mt-1 text-meta text-muted">
        {hasStoredToken
          ? '公开地址不含访问密钥；复制受保护链接时才会拼接密钥，请勿公开分享。'
          : '公开地址不含访问密钥。'}
      </p>
    </FormField>
  );
}
