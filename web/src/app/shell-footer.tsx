import { useMe } from '@/hooks/use-data';

function footerBrand({ version }: { version: string }) {
  return (
    <div className="flex min-w-0 items-center gap-x-2 lg:contents">
      <span className="shrink-0 text-label font-medium text-text-soft">订阅控制台</span>
      <span className="shrink-0 font-mono text-[10px] text-dim">Sub-Deck</span>
      <span className="shrink-0 font-mono text-meta text-dim" data-testid="shell-footer-version">
        v{version}
      </span>
      {/* <900 两行：说明与品牌同行靠右；≥900 单行靠右，超长备案号只压缩链接。 */}
      <span className="min-w-0 truncate max-lg:ml-auto lg:order-last lg:ml-auto lg:shrink-0">
        本地部署 · 数据仅在服务器留存
      </span>
    </div>
  );
}

/**
 * 固定页脚（01 AC-F1/F2/F5/F7 · 02-ui §1）：fixed 于视口底部。
 * - ≥900 贴底单行 40px；<900 位于底部导航上方两行 56px；高度固定，不随备案号长度变化。
 * - 常规备案号完整显示；超长值每条链接单行省略，title/aria-label 保留全文。
 * 内容避让由 AppShell 的 shell-content padding 与 main 间距承担；层级低于导航/侧栏/顶栏/浮层。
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
      className="fixed inset-x-0 bottom-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] z-[var(--z-footer)] h-[var(--layout-footer-mobile)] border-t border-border-soft bg-surface/95 backdrop-blur lg:bottom-0 lg:left-[var(--layout-rail)] lg:h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))] lg:pb-[env(safe-area-inset-bottom)] xl:left-[var(--layout-sidebar)]"
    >
      <div className="mx-auto flex h-full max-w-[var(--layout-content-max)] flex-col justify-center gap-y-0.5 px-[var(--layout-gutter-sm)] text-meta leading-4 text-dim md:px-[var(--layout-gutter-md)] lg:flex-row lg:items-center lg:gap-x-4 lg:px-[var(--layout-gutter)]">
        {footerBrand({ version })}
        {icpNumber || policeNumber ? (
          <div className="flex min-w-0 items-center gap-x-3 lg:contents">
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
        ) : null}
      </div>
    </footer>
  );
}
