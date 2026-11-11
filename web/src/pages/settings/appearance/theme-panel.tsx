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
      <div
        role="group"
        aria-label="主题"
        className="grid grid-cols-3 gap-1 rounded-sm border border-border p-1"
      >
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
                'sd-pressable relative flex min-h-16 flex-col items-center justify-center gap-1 rounded-xs border px-2 py-2 text-meta',
                active
                  ? 'border-accent bg-accent-soft font-semibold text-accent'
                  : 'border-transparent text-muted hover:border-border-control hover:bg-surface-hover hover:text-text',
              )}
            >
              <Icon aria-hidden className="size-4" />
              {item.label}
              {active ? <Check aria-hidden className="absolute right-1.5 top-1.5 size-3" /> : null}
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
