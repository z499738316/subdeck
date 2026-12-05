import { useCallback, useState, type ReactNode } from 'react';
import type { HostItem } from '../monitor-types';
import { HostHistoryDialog } from './host-history-dialog';

/**
 * 主机历史入口状态：按 id 跟随列表最新名称/分组；对话框元素由 hook 返回，
 * 避免把多行状态与 JSX 塞进 HostsTab。
 */
export function useHostHistory(hosts: HostItem[]): {
  openHistory: (host: HostItem) => void;
  element: ReactNode;
} {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<HostItem | null>(null);
  const openHistory = useCallback((host: HostItem) => {
    setTarget(host);
    setOpen(true);
  }, []);
  const latest = target ? (hosts.find((host) => host.id === target.id) ?? target) : null;
  const element = <HostHistoryDialog open={open} host={latest} onOpenChange={setOpen} />;
  return { openHistory, element };
}
