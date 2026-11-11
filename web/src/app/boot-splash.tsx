export function BootSplash({ label = '正在启动订阅控制台' }: { label?: string }) {
  return (
    <div
      className="sd-grid-bg flex min-h-dvh flex-col items-center justify-center bg-bg px-6"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className="grid size-8 grid-cols-3 items-end gap-[3px] rounded-sm border border-accent-border bg-accent-soft p-1.5"
        >
          <span className="h-2 w-full bg-accent" />
          <span className="h-4 w-full bg-accent" />
          <span className="h-3 w-full bg-accent" />
        </span>
        <div>
          <div className="text-label font-semibold text-text">订阅控制台</div>
          <div className="font-mono text-[9px] tracking-label text-muted">Sub-Deck</div>
        </div>
      </div>
      <div className="mt-5 h-px w-40 overflow-hidden bg-border-soft">
        <div className="sd-skeleton h-px w-1/2" />
      </div>
      <p className="mt-3 text-meta text-muted">{label}</p>
    </div>
  );
}
