export function AuthBrandPanel({ version }: { version: string }) {
  return (
    <section className="sd-grid-bg relative flex min-h-[96px] items-center overflow-hidden border-b border-border bg-brand-bg px-6 py-5 text-brand-text lg:min-h-0 lg:w-[58%] lg:flex-col lg:items-start lg:justify-center lg:border-b-0 lg:px-14 lg:py-0">
      <div className="relative z-10 flex items-center gap-3 lg:flex-col lg:items-start lg:gap-6">
        <span
          aria-hidden
          className="grid size-10 shrink-0 grid-cols-3 items-end gap-[3px] rounded-sm border border-brand-accent/40 bg-brand-accent/10 p-2 lg:size-14 lg:gap-1 lg:p-3"
        >
          <span className="h-2.5 w-full bg-brand-accent lg:h-5" />
          <span className="h-5 w-full bg-brand-accent lg:h-9" />
          <span className="h-3.5 w-full bg-brand-accent lg:h-6" />
        </span>
        <div>
          <div className="font-mono text-label font-semibold tracking-label text-brand-accent">
            SUB-DECK
          </div>
          <div className="mt-0.5 font-mono text-[10px] tracking-label text-brand-text/60">
            SIGNAL DECK / CONFIG CONSOLE
          </div>
          <h1 className="mt-1 text-title font-bold text-brand-text lg:mt-5 lg:text-display lg:leading-[1.05]">
            信号台
          </h1>
          <p className="hidden max-w-[420px] text-body text-brand-text/65 lg:mt-4 lg:block">
            代理订阅、规则、书源与 AI 网关的统一工作台。所有配置在本机完成，公开链接按需发布。
          </p>
        </div>
      </div>
      <div className="absolute bottom-6 left-14 hidden font-mono text-meta tracking-label text-brand-text/40 lg:block">
        LOCAL CONTROL PLANE · v{version || '—'}
      </div>
    </section>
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
    <footer className="flex min-h-[var(--layout-footer)] flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-meta text-dim">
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
      <span className="ml-auto">v{version || '—'}</span>
    </footer>
  );
}

export function AuthUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="sd-grid-bg flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg px-4">
      <div className="w-full max-w-[420px] rounded-md border border-danger/40 bg-surface p-5">
        <div className="font-mono text-meta uppercase tracking-label text-danger">
          Auth / Unavailable
        </div>
        <h1 className="mt-1 text-title font-semibold text-text">无法连接工作台</h1>
        <p className="mt-2 text-body text-muted">会话检查失败，请确认服务已启动后重试。</p>
        <button
          type="button"
          className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-sm border border-accent bg-accent px-3 text-label font-medium text-accent-contrast hover:bg-accent-hover"
          onClick={onRetry}
        >
          重试
        </button>
      </div>
    </div>
  );
}
