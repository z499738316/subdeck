import { HardDrive, Router, Server } from 'lucide-react';

/** OS → 图标：Debian/Ubuntu/CentOS → Server，OpenWrt → Router，DSM → HardDrive，未知回退 Server。 */
function hostOsIconKind(os: string | null | undefined) {
  const value = os?.toLowerCase() ?? '';
  if (value.startsWith('openwrt')) return Router;
  if (value.startsWith('dsm') || value.includes('synology')) return HardDrive;
  return Server;
}

export function HostOsIcon({ os }: { os: string | null | undefined }) {
  const Icon = hostOsIconKind(os);
  return (
    <span
      aria-hidden
      data-testid="host-os-icon"
      className="flex size-8 shrink-0 items-center justify-center rounded-xs border border-border-soft bg-surface text-muted"
    >
      <Icon className="size-[18px]" />
    </span>
  );
}
