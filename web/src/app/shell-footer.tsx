import { useMe } from '@/hooks/use-data';

function footerBrand({ version }: { version: string }) {
  return (
    <div className="flex min-w-0 items-center gap-x-2">
      <span className="shrink-0 text-label font-medium text-text-soft">订阅控制台</span>
      <span className="shrink-0 font-mono text-hint text-dim">SUB-DECK</span>
      <span className="shrink-0 font-mono text-meta text-dim" data-testid="shell-footer-version">
        v{version}
      </span>
      <span className="min-w-0 truncate text-dim">本地部署 · 数据仅在服务器留存</span>
    </div>
  );
}

function filingLinks({ icpNumber, policeNumber }: { icpNumber: string; policeNumber: string }) {
  if (!icpNumber && !policeNumber) return null;
  return (
    <div className="flex min-w-0 items-center gap-x-3">
      {icpNumber ? (
        <a
          className="min-w-0 truncate hover:text-text"
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noreferrer noopener"
          title={icpNumber}
          aria-label={icpNumber}
          data-testid="shell-footer-icp"
        >
          {icpNumber}
        </a>
      ) : null}
      {policeNumber ? (
        <a
          className="min-w-0 truncate hover:text-text"
          href="https://beian.mps.gov.cn/"
          target="_blank"
          rel="noreferrer noopener"
          title={policeNumber}
          aria-label={policeNumber}
          data-testid="shell-footer-police"
        >
          {policeNumber}
        </a>
      ) : null}
    </div>
  );
}

/**
 * 页脚（02-ui §15.3）：≥900 固定 48px 单行、从内容左缘开始（--layout-shell），玻璃底；
 * <900 为内容末尾静态块（不固定），随内容滚动、位于底栏上方。版本/备案保留，超长截断并保留 title。
 */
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
    <footer
      role="contentinfo"
      data-testid="shell-footer"
      className="sd-chrome z-[var(--z-footer)] mt-auto border-t border-border-soft max-lg:static max-lg:min-h-[var(--layout-footer-mobile)] lg:fixed lg:inset-x-0 lg:bottom-0 lg:left-[var(--layout-shell)] lg:h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))] lg:pb-[env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto flex h-full max-w-[var(--layout-content-max)] flex-col justify-center gap-y-0.5 px-4 py-2 text-meta leading-5 text-dim lg:flex-row lg:items-center lg:justify-between lg:gap-x-4 lg:py-0">
        {footerBrand({ version })}
        {filingLinks({ icpNumber, policeNumber })}
      </div>
    </footer>
  );
}
