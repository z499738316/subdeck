import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';

export function NotifyRecordsPanel() {
  return (
    <SectionPanel title="通知记录" meta="只读" data-testid="panel-notify-records">
      <p className="text-meta text-muted">
        发送结果已移到「统计与日志 → 通知记录」，可按事件、渠道和结果查看，不在设置页编辑。
      </p>
      <div className="mt-3">
        <Button asChild variant="secondary" size="sm">
          <Link to="/logs?tab=notify" data-testid="link-notify-records">
            查看通知记录
            <ArrowRight aria-hidden className="size-3.5" />
          </Link>
        </Button>
      </div>
    </SectionPanel>
  );
}
