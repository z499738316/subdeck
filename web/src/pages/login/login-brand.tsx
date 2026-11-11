export function AuthMark() {
  return (
    <span
      aria-hidden
      className="grid size-11 shrink-0 grid-cols-3 items-end gap-[3px] rounded-sm border border-accent/40 bg-accent/10 p-2 sm:size-12 sm:gap-1 sm:p-3"
    >
      <span className="h-2.5 w-full bg-accent sm:h-5" />
      <span className="h-5 w-full bg-accent sm:h-9" />
      <span className="h-3.5 w-full bg-accent sm:h-6" />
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
    <footer className="relative z-10 flex min-h-[var(--layout-footer)] flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-[11px] leading-4 text-dim">
      <span>© 2026 Sub-Deck</span>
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
      <div className="sd-auth-card relative w-full max-w-[420px] overflow-hidden rounded-md border border-danger/40 bg-surface-raised p-5 shadow-pop">
        <h1 className="text-title font-semibold text-text">无法连接工作台</h1>
        <p className="mt-2 text-body text-muted">会话检查失败，请确认服务已启动后重试。</p>
        <button
          type="button"
          className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-sm border border-accent bg-accent px-3 text-label font-medium text-on-accent hover:bg-accent-strong"
          onClick={onRetry}
        >
          重试
        </button>
      </div>
    </div>
  );
}
