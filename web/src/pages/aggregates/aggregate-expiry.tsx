import { Badge } from '@/components/ui/badge';
import { expiryBadgeView } from './aggregate-expiry-model';

export function ExpiryBadge({
  id,
  expiresAt,
  enabled,
  now = Date.now(),
}: {
  id: number | string;
  expiresAt?: string | null;
  enabled: boolean;
  now?: number;
}) {
  const view = expiryBadgeView(expiresAt, enabled, now);
  if (!view) return null;
  return (
    <Badge
      tone={view.tone}
      title={view.title}
      aria-live="off"
      data-testid={`card-expiry-${id}`}
      className="shrink-0 whitespace-nowrap"
    >
      {view.label}
    </Badge>
  );
}
