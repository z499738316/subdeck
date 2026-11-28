import { useEffect, useRef, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { closeShellTab, useShellStore, type ShellTab } from './shell-store';

export function tabSlug(key: string): string {
  const slug = key === '/' ? 'root' : key.replace(/^\//, '').replaceAll('/', '-');
  return slug || 'root';
}

function tabTestId(key: string): string {
  return `tab-${tabSlug(key)}`;
}

function useTabRefs(activeKey: string | null) {
  const refs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    const active = activeKey ? refs.current.get(activeKey) : null;
    active?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeKey]);
  return refs;
}

function moveFocus(
  event: KeyboardEvent<HTMLElement>,
  tabs: ShellTab[],
  index: number,
  refs: Map<string, HTMLElement>,
) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const last = tabs.length - 1;
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? last
        : event.key === 'ArrowRight'
          ? (index + 1) % tabs.length
          : (index - 1 + tabs.length) % tabs.length;
  refs.get(tabs[next].key)?.focus();
}

/**
 * 关闭图标：AXI 要求 tablist 只能含 tab；这里用非聚焦 span 作鼠标关闭入口，
 * 键盘关闭用 Delete（焦点在 tab 上时）。不嵌套可聚焦控件，避免 nested-interactive。
 */
function TabClose({ tab, onClose }: { tab: ShellTab; onClose: () => void }) {
  return (
    <span
      aria-hidden
      title={`关闭标签 ${tab.title}`}
      data-testid={`action-close-tab-${tabSlug(tab.key)}`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className="grid size-6 shrink-0 place-items-center rounded-full text-dim hover:bg-surface-hover hover:text-text"
    >
      <X className="size-3.5" />
    </span>
  );
}

function TabItem({
  tab,
  index,
  active,
  tabs,
  refs,
  onClose,
}: {
  tab: ShellTab;
  index: number;
  active: boolean;
  tabs: ShellTab[];
  refs: ReturnType<typeof useTabRefs>;
  onClose: () => void;
}) {
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Delete') {
      event.preventDefault();
      onClose();
      return;
    }
    moveFocus(event, tabs, index, refs.current);
  };
  return (
    <Link
      role="tab"
      to={tab.url}
      aria-selected={active}
      aria-controls="main-content"
      title={tab.title}
      data-testid={tabTestId(tab.key)}
      ref={(node) => {
        if (node) refs.current.set(tab.key, node);
        else refs.current.delete(tab.key);
      }}
      onKeyDown={keyDown}
      className={cn(
        'flex h-[var(--layout-tabs-pill)] max-w-[200px] shrink-0 items-center gap-2 rounded-full border px-3 text-label transition-colors',
        active
          ? 'border-accent-border bg-accent-soft font-medium text-text'
          : 'border-transparent text-muted hover:bg-surface-hover hover:text-text',
      )}
    >
      <span className="min-w-0 truncate">{tab.title}</span>
      <TabClose tab={tab} onClose={onClose} />
    </Link>
  );
}

/**
 * 会话标签条 v3（02-ui §15.5.2）：容器通栏透明、无底边；pills 与内容面板同左缘。
 * tablist / tab / tabpanel、键盘、最多 8 个、关闭后回相邻或首页的行为不变。
 */
export function TabsBar() {
  const { tabs, activeKey } = useShellStore();
  const navigate = useNavigate();
  const refs = useTabRefs(activeKey);
  if (!tabs.length) return null;
  const close = (key: string) => {
    const wasActive = key === activeKey;
    const fallback = closeShellTab(key);
    if (wasActive) navigate(fallback);
  };
  return (
    <div
      data-testid="shell-tabbar"
      className="sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-tabs)] h-[var(--layout-tabbar)] shrink-0"
    >
      <div
        role="tablist"
        aria-label="页面标签"
        className="sd-scroll-x mx-auto flex h-full w-full max-w-[var(--layout-content-max)] items-center gap-1.5 overflow-x-auto overflow-y-hidden px-4"
      >
        {tabs.map((tab, index) => (
          <TabItem
            key={tab.key}
            tab={tab}
            index={index}
            active={tab.key === activeKey}
            tabs={tabs}
            refs={refs}
            onClose={() => close(tab.key)}
          />
        ))}
      </div>
    </div>
  );
}
