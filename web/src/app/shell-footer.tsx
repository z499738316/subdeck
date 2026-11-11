import { useMe } from '@/hooks/use-data';

export function ShellFooter({
  icpNumber,
  policeNumber,
}: {
  icpNumber: string;
  policeNumber: string;
}) {
  const me = useMe();
  const version = typeof me.data?.version === 'string' && me.data.version ? me.data.version : '—';
  return (
    <footer className="mt-auto flex min-h-[var(--layout-footer)] flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-soft px-[var(--layout-gutter-sm)] py-2 text-meta text-dim md:px-[var(--layout-gutter-md)] xl:px-[var(--layout-gutter)]">
      <span className="text-label font-medium text-text-soft">订阅控制台</span>
      <span className="font-mono text-[10px] text-dim">Sub-Deck</span>
      <span className="font-mono text-meta text-dim">v{version}</span>
      {icpNumber ? (
        <a
          className="hover:text-text"
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noreferrer noopener"
        >
          {icpNumber}
        </a>
      ) : null}
      {policeNumber ? (
        <a
          className="hover:text-text"
          href="https://beian.mps.gov.cn/"
          target="_blank"
          rel="noreferrer noopener"
        >
          {policeNumber}
        </a>
      ) : null}
      <span className="ml-auto">本地部署 · 数据仅在服务器留存</span>
    </footer>
  );
}
