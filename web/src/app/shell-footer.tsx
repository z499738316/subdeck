import { useMe } from '@/hooks/use-data';

/**
 * 固定页脚（02-ui §2）：fixed 于视口底部，≥900 贴底单行 40px、<900 位于底部导航上方两行 56px。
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
      className="fixed inset-x-0 bottom-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] z-[var(--z-footer)] border-t border-border-soft bg-surface/95 backdrop-blur lg:bottom-0 lg:left-[var(--layout-rail)] lg:min-h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))] lg:pb-[env(safe-area-inset-bottom)] xl:left-[var(--layout-sidebar)]"
    >
      <div className="mx-auto flex min-h-[calc(var(--layout-footer-mobile)-1px)] max-w-[var(--layout-content-max)] flex-wrap items-center gap-x-2 gap-y-0.5 px-[var(--layout-gutter-sm)] py-1 text-meta leading-4 text-dim md:gap-x-4 md:px-[var(--layout-gutter-md)] lg:min-h-[calc(var(--layout-footer)-1px)] lg:flex-nowrap xl:px-[var(--layout-gutter)]">
        <span className="text-label font-medium text-text-soft">订阅控制台</span>
        <span className="font-mono text-[10px] text-dim">Sub-Deck</span>
        <span className="font-mono text-meta text-dim" data-testid="shell-footer-version">
          v{version}
        </span>
        {/* 移动端两行：第一行品牌/版本/本地部署说明，第二行两条备案链接；桌面端说明靠右。 */}
        <span className="lg:order-last lg:ml-auto">本地部署 · 数据仅在服务器留存</span>
        {icpNumber || policeNumber ? (
          <span className="flex basis-full items-center gap-x-3 gap-y-0.5 lg:basis-auto lg:gap-x-4">
            {icpNumber ? (
              <a
                className="hover:text-text"
                href="https://beian.miit.gov.cn/"
                target="_blank"
                rel="noreferrer noopener"
                data-testid="shell-footer-icp"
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
                data-testid="shell-footer-police"
              >
                {policeNumber}
              </a>
            ) : null}
          </span>
        ) : null}
      </div>
    </footer>
  );
}
