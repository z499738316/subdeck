export function AuthMark({ className = 'size-8 p-1.5' }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 grid-cols-3 items-end gap-[2px] rounded-xs border border-accent/40 bg-accent/10 ${className}`}
    >
      <span className="h-1.5 w-full bg-accent" />
      <span className="h-3 w-full bg-accent" />
      <span className="h-2 w-full bg-accent" />
    </span>
  );
}

export function AuthFooter({
  icpNumber,
  policeNumber,
  version,
}: {
  icpNumber: string;
  policeNumber: string;
  version: string;
}) {
  return (
    <footer className="relative z-10 flex min-h-[var(--layout-footer-mobile)] flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-hint leading-4 text-dim lg:min-h-[var(--layout-footer)]">
      <span>© 2026 订阅控制台</span>
      {icpNumber ? (
        <>
          <span aria-hidden className="text-border-strong">
            ·
          </span>
          <a
            className="hover:text-accent"
            href="https://beian.miit.gov.cn/"
            target="_blank"
            rel="noreferrer noopener"
          >
            ICP备案 {icpNumber}
          </a>
        </>
      ) : null}
      {policeNumber ? (
        <>
          <span aria-hidden className="text-border-strong">
            ·
          </span>
          <a
            className="hover:text-accent"
            href="https://beian.mps.gov.cn/"
            target="_blank"
            rel="noreferrer noopener"
          >
            公安备案 {policeNumber}
          </a>
        </>
      ) : null}
      <span aria-hidden className="text-border-strong">
        ·
      </span>
      <span className="font-mono">v{version || '—'}</span>
    </footer>
  );
}

export function AuthUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-4">
      <div aria-hidden className="sd-auth-grid pointer-events-none absolute inset-0 opacity-70" />
      <div className="sd-auth-card relative w-full max-w-[480px] overflow-hidden rounded-xl border border-danger/40 bg-surface p-6 shadow-modal">
        <h1 className="text-title-lg font-semibold text-text">无法连接订阅控制台</h1>
        <p className="mt-2 text-body text-muted">请确认订阅控制台已启动，然后重试。</p>
        <button
          type="button"
          className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-sm border border-accent bg-accent px-3 text-label font-medium text-on-accent hover:bg-accent-strong"
          onClick={onRetry}
        >
          重试
        </button>
      </div>
    </div>
  );
}
