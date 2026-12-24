import type { ReactNode } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface ResourceEditorNavItem {
  id: string;
  label: string;
  badge?: ReactNode;
}

function scrollIntoViewOnFocus(event: { currentTarget: HTMLElement }): void {
  event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * 1b 统一分区导航（02-ui §3.1.4）：只有一个分区时不渲染（不出现单标签假 Tab）。
 * 390 横向滚动不换行；与 AI 三 Tab/其他类型共用同一组件。
 */
export function ResourceEditorNav({
  items,
  value,
  onChange,
  ariaLabel,
}: {
  items: ResourceEditorNavItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
}) {
  if (items.length <= 1) return null;
  return (
    <Tabs value={value} onValueChange={onChange}>
      <TabsList aria-label={ariaLabel} className="max-lg:h-11">
        {items.map((item) => (
          <TabsTrigger
            key={item.id}
            value={item.id}
            // panel id 由 ResourceEditorShell 的 SectionPanels 渲染（editor-section-<id>）；
            // 显式指定 aria-controls，避免 Radix 自动生成指向不存在元素的值。
            aria-controls={`editor-section-${item.id}`}
            data-testid={`tab-${item.id}`}
            onFocus={scrollIntoViewOnFocus}
          >
            {item.label}
            {item.badge}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
