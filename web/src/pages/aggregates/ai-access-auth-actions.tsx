/*
 * AI 聚合接入弹窗的鉴权行操作：复制完整链接（含访问密钥由服务端生成）。
 * 3.0 不再向前端下发访问密钥明文，链接统一由 `aggregateLink` 生成。
 */
import { ProtectedCopyButton } from '@/components/common/copy-button';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';

export function AuthActions({ copy }: { copy: ProtectedCopyController }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制完整链接"
        publicLabel="复制链接"
        variant="secondary"
        size="sm"
      />
    </div>
  );
}
