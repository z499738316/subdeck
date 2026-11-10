import { Monitor, Moon, Sun } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { useTheme } from '@/lib/theme';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

const MODES = [
  { value: 'auto', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
] as const;

export function ThemePanel() {
  const { mode, resolved, setMode } = useTheme();
  return (
    <SectionPanel title="主题" meta="切换即时生效" data-testid="panel-theme">
      <div role="group" aria-label="主题" className="flex rounded-sm border border-border p-1">
        {MODES.map((item) => {
          const Icon = item.icon;
          const active = mode === item.value;
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setMode(item.value);
                toast.success(`已切换为${item.label}主题`);
              }}
              data-testid={`action-theme-${item.value}`}
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-xs px-2 py-1.5 text-meta transition-colors',
                active
                  ? 'bg-accent-soft font-semibold text-accent'
                  : 'text-muted hover:bg-surface-hover hover:text-text',
              )}
            >
              <Icon aria-hidden className="size-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-meta text-muted" data-testid="theme-current">
        当前：{MODES.find((item) => item.value === mode)?.label ?? '跟随系统'}
        {mode === 'auto' ? `（实际${resolved === 'dark' ? '深色' : '浅色'}）` : ''}
      </p>
      <p className="mt-1 text-meta text-muted">
        「跟随系统」会随操作系统明暗模式自动切换；选择会保存在本机浏览器。
      </p>
    </SectionPanel>
  );
}
