import { useRef, type KeyboardEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { IconPod } from './icon-pod';
import { iconPodKindFor } from './icon-pod-model';

export interface TypePickerItem {
  key: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** 可选资源/聚合类型码，用于图标座色调。 */
  kind?: string;
}

function itemKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  total: number,
  refs: Map<string, HTMLButtonElement>,
  keys: string[],
) {
  const columns = 2;
  const offsets: Record<string, number> = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowDown: columns,
    ArrowUp: -columns,
  };
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    refs.get(keys[event.key === 'Home' ? 0 : total - 1])?.focus();
    return;
  }
  const offset = offsets[event.key];
  if (offset === undefined) return;
  event.preventDefault();
  const next = Math.min(total - 1, Math.max(0, index + offset));
  refs.get(keys[next])?.focus();
}

function TypeOptions({
  items,
  onSelect,
}: {
  items: TypePickerItem[];
  onSelect: (key: string) => void;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const keys = items.map((item) => item.key);
  return (
    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
      {items.map((item, index) => {
        const Icon = item.icon;
        return (
          <button
            key={item.key}
            type="button"
            ref={(node) => {
              if (node) refs.current.set(item.key, node);
              else refs.current.delete(item.key);
            }}
            data-testid={`type-option-${item.key}`}
            onClick={() => onSelect(item.key)}
            onKeyDown={(event) => itemKeyDown(event, index, items.length, refs.current, keys)}
            className="flex min-h-24 items-start gap-4 rounded-md border border-border-soft bg-surface p-4 text-left shadow-card transition-colors hover:border-border-control hover:bg-surface-hover max-lg:min-h-[72px] max-lg:gap-3 max-lg:p-3"
          >
            <IconPod
              kind={iconPodKindFor(item.kind ?? item.key)}
              size={40}
              icon={Icon}
              className="mt-0.5 size-10 max-lg:size-9"
            />
            <span className="min-w-0">
              <span className="block text-body-lg font-semibold text-text">{item.label}</span>
              <span className="mt-1 block text-label text-muted">{item.description}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 资源（8 类）/聚合（6 类）类型选择器：纯导航层，选后立即进入该类型创建。 */
export function TypePicker({
  open,
  onOpenChange,
  title,
  description,
  items,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  items: TypePickerItem[];
  onSelect: (key: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-type-picker" aria-describedby="type-picker-desc">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription id="type-picker-desc">{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <TypeOptions items={items} onSelect={onSelect} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
