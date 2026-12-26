/**
 * 连接状态行与全局播报区（批次 4，02-ui §5.3/§5.5）：状态反馈只有输入区上方一行；
 * 播报只用两个隐藏区域，常规合并、警示区走 alert 角色。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { ConnectionPhase } from '@/lib/api/event-stream';

const PHASE_TEXT: Partial<Record<ConnectionPhase, { text: string; tone: 'warn' | 'muted' }>> = {
  reconnecting: { text: '连接中断，正在重连…', tone: 'warn' },
  'retry-exhausted': { text: '连接中断', tone: 'warn' },
  resync: { text: '内容同步中…', tone: 'muted' },
  degraded: { text: '实时连接繁忙，改为定时刷新', tone: 'muted' },
};

export interface ConnectionStatusProps {
  phase: ConnectionPhase;
  resumed: boolean;
  live: boolean;
  onReconnect(): void;
}

export function ConnectionStatus({
  phase,
  resumed,
  live,
  onReconnect,
}: ConnectionStatusProps): React.ReactElement | null {
  const banner = PHASE_TEXT[phase];
  if (banner === undefined && !resumed) return null;
  return (
    <div className="mb-1 flex items-center gap-2 text-sm" data-testid="connection-status">
      {banner ? (
        <>
          <span
            className={banner.tone === 'warn' ? 'text-warn' : 'text-muted'}
            role={banner.tone === 'warn' ? 'alert' : undefined}
          >
            {banner.text}
          </span>
          {phase === 'retry-exhausted' ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={onReconnect}
              data-testid="connection-reconnect"
            >
              重新连接
            </Button>
          ) : null}
        </>
      ) : null}
      {resumed && phase === 'open' ? <span className="text-muted">连接恢复</span> : null}
      {live ? null : null}
    </div>
  );
}

/** 播报区挂载点：由页面持有两个隐藏区域（合并播报、最短间隔 1 秒）。 */
export function AnnouncementRegions({
  polite,
  urgent,
}: {
  polite: string;
  urgent: string;
}): React.ReactElement {
  return (
    <>
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="announce-polite">
        {polite}
      </div>
      <div role="alert" className="sr-only" data-testid="announce-urgent">
        {urgent}
      </div>
    </>
  );
}

/** 播报合并 hook：常规播报合并同类只留最新一条、最短间隔 1 秒（02-ui §5.3）。 */
export function useAnnouncer(): {
  polite: string;
  urgent: string;
  announce(text: string, urgent?: boolean): void;
} {
  const [polite, setPolite] = React.useState('');
  const [urgent, setUrgent] = React.useState('');
  const lastAtRef = React.useRef(0);
  const announce = React.useCallback((text: string, isUrgent = false) => {
    const now = Date.now();
    if (now - lastAtRef.current < 1_000) return;
    lastAtRef.current = now;
    if (isUrgent) setUrgent(text);
    else setPolite(text);
  }, []);
  return { polite, urgent, announce };
}
