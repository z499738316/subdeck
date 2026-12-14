import { Switch } from '@/components/ui/switch';

export function SwitchRow({
  id,
  title,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface p-3">
      <div>
        <div className="text-label font-medium text-text">{title}</div>
        <p className="text-meta text-muted">{description}</p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={title}
        data-testid={id}
      />
    </div>
  );
}
