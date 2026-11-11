import { LoadingState } from '@/components/common/loading-state';

export function RouteFallback() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="rounded-md border border-border-soft bg-surface p-5">
        <LoadingState variant="line" />
        <div className="sd-skeleton mt-3 h-7 w-52 rounded-xs bg-surface-active" />
        <div className="sd-skeleton mt-2 h-3 w-full max-w-[620px] rounded-xs bg-surface-active" />
      </div>
      <LoadingState variant="card" rows={6} />
    </div>
  );
}
