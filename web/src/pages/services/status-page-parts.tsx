export function EmptyStateNotice({ enabled, hasToken }: { enabled: boolean; hasToken: boolean }) {
  if (enabled && hasToken) return null;
  return (
    <p data-testid="state-disabled" className="text-meta text-warn">
      {enabled
        ? '尚未生成访问密钥，请先轮换 token 后再复制链接或预览。'
        : '启用并生成访问密钥后可复制链接或预览；未启用时公开地址返回 404。'}
    </p>
  );
}
