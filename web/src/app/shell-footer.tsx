export function ShellFooter({
  icpNumber,
  policeNumber,
}: {
  icpNumber: string;
  policeNumber: string;
}) {
  return (
    <footer className="mt-auto flex min-h-[var(--layout-footer)] flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-[var(--layout-gutter-sm)] py-2 text-meta text-dim md:px-[var(--layout-gutter-md)] xl:px-[var(--layout-gutter)]">
      <span className="font-mono">SUB-DECK · SIGNAL DECK</span>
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
