import { Info } from 'lucide-react';
import { Link } from 'react-router-dom';

/** 通知未订阅提示：info 底、不阻塞；只在 notifyMissing 时渲染（02-ui §6.3）。 */
export function ServiceNotifyNotice() {
  return (
    <div
      data-testid="service-notify-notice"
      role="status"
      className="mb-4 flex flex-wrap items-center gap-2.5 rounded-[10px] border border-info/30 bg-info-soft px-3.5 py-2.5 text-[13px] text-text-soft"
    >
      <Info aria-hidden className="size-4 shrink-0 text-info" />
      <span className="min-w-0">有监控开启通知，但没有任何渠道订阅「服务离线」「服务恢复」。</span>
      <Link
        to="/settings?section=notify"
        className="ml-auto shrink-0 font-semibold text-accent underline-offset-4 hover:underline"
      >
        去通知设置
      </Link>
    </div>
  );
}
