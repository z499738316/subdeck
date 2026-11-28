import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { resolveTheme, useTheme, type ThemeMode } from '@/lib/theme';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

const MODES = [
  { value: 'auto', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
] as const;

const MODE_LABELS: Record<ThemeMode, string> = {
  auto: '跟随系统',
  light: '浅色',
  dark: '深色',
};

function ThemePreview({ mode }: { mode: ThemeMode }) {
  if (mode === 'auto') {
    return (
      <span
        aria-hidden
        className="flex h-24 w-full overflow-hidden rounded-sm border border-border-soft"
      >
        <span className="flex w-1/2 flex-col gap-1 bg-surface p-1.5">
          <span className="h-2 w-3/4 rounded-xs bg-surface-raised" />
          <span className="h-2 w-full rounded-xs bg-surface-sunken" />
          <span className="h-2 w-2/3 rounded-xs bg-surface-sunken" />
        </span>
        <span className="flex w-1/2 flex-col gap-1 bg-sidebar-bg p-1.5">
          <span className="h-2 w-3/4 rounded-xs bg-sidebar-active" />
          <span className="h-2 w-full rounded-xs bg-sidebar-hover" />
          <span className="h-2 w-2/3 rounded-xs bg-sidebar-hover" />
        </span>
      </span>
    );
  }
  const isDark = mode === 'dark';
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-24 w-full flex-col gap-1 rounded-sm border border-border-soft p-1.5',
        isDark ? 'bg-sidebar-bg' : 'bg-surface',
      )}
    >
      <span
        className={cn('h-2 w-3/4 rounded-xs', isDark ? 'bg-sidebar-hover' : 'bg-surface-raised')}
      />
      <span
        className={cn('h-2 w-full rounded-xs', isDark ? 'bg-sidebar-border' : 'bg-surface-sunken')}
      />
      <span
        className={cn('h-2 w-2/3 rounded-xs', isDark ? 'bg-sidebar-border' : 'bg-surface-sunken')}
      />
      <span
        className={cn('mt-auto h-2 w-1/3 rounded-xs', isDark ? 'bg-sidebar-accent' : 'bg-accent')}
      />
    </span>
  );
}

export function ThemePanel() {
  const { mode, resolved, setMode } = useTheme();

  function handleSelect(next: ThemeMode): void {
    setMode(next);
    if (next === 'auto') {
      const system = resolveTheme('auto');
      toast.success(`已跟随系统（当前${system === 'light' ? '浅色' : '深色'}）`);
      return;
    }
    toast.success(`已切换为${MODE_LABELS[next]}主题`);
  }

  return (
    <SectionPanel title="主题" meta="切换即时生效" data-testid="panel-theme">
      <div role="group" aria-label="主题" className="grid grid-cols-3 gap-3">
        {MODES.map((item) => {
          const Icon = item.icon;
          const active = mode === item.value;
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={active}
              onClick={() => handleSelect(item.value)}
              data-testid={`action-theme-${item.value}`}
              className={cn(
                'sd-pressable relative flex flex-col overflow-hidden rounded-md border p-1.5 text-label',
                active
                  ? 'border-accent bg-accent-soft font-semibold text-accent'
                  : 'border-border-soft bg-surface text-muted hover:border-border-control hover:bg-surface-hover hover:text-text',
              )}
            >
              <ThemePreview mode={item.value} />
              <span className="flex items-center justify-center gap-1.5 py-2">
                <Icon aria-hidden className="size-4" />
                {item.label}
              </span>
              {active ? (
                <Check aria-hidden className="absolute right-2 top-2 size-4 text-accent" />
              ) : null}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-meta text-muted" data-testid="theme-current">
        当前：{MODE_LABELS[mode]}
        {mode === 'auto' ? `（实际${resolved === 'light' ? '浅色' : '深色'}）` : ''}
      </p>
      <p className="mt-1 text-meta text-muted">跟随系统只决定浅色/深色，不会有第三个主题。</p>
    </SectionPanel>
  );
}
