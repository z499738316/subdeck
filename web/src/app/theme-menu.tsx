import { Monitor, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTheme, type ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'auto', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
];

export function ThemeMenu({ compact }: { compact?: boolean }) {
  const { mode, resolved, setMode } = useTheme();
  const Current = resolved === 'light' ? Sun : Moon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size={compact ? 'icon' : 'sm'}
          aria-label={`切换主题，当前${resolved === 'light' ? '浅色' : '深色'}（${mode === 'auto' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}）`}
          title="切换主题"
        >
          <Current aria-hidden className="size-4" />
          {compact ? null : <span className="max-lg:hidden">主题</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px]">
        <DropdownMenuLabel>外观主题</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={mode} onValueChange={(value) => setMode(value as ThemeMode)}>
          {THEME_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                <Icon
                  aria-hidden
                  className={cn('size-3.5', option.value === mode ? 'text-accent' : 'text-muted')}
                />
                {option.label}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-2 py-1 text-meta text-dim">
          当前显示：{resolved === 'light' ? '浅色' : '深色'}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
