import { Info } from 'lucide-react';
import { Link } from 'react-router-dom';

/** MCP 页轻提示：只做说明，不新增关闭/存储状态。 */
export function McpNotifyHint({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted"
      data-testid="mcp-notify-hint"
    >
      <Info aria-hidden className="size-3.5 shrink-0 text-dim" />
      <span>MCP 每 5 分钟自动巡检；失败与工具变更告警需在通知设置中勾选</span>
      <span>「MCP 巡检失败」「MCP 工具变更」。</span>
      <Link
        to="/settings?section=notify"
        aria-label="去设置：前往通知设置勾选 MCP 告警事件"
        className="inline-flex min-h-10 items-center text-accent hover:underline"
      >
        去设置
      </Link>
    </p>
  );
}
