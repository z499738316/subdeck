import * as React from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { ResourceEditorMessages } from './resource-editor-messages';
import { ResourceEditorNav, type ResourceEditorNavItem } from './resource-editor-nav';

/**
 * 1b 统一编辑器 shell（02-ui §3.1）：页头 + 消息 + 分区标签 + 分区内容 + 页脚保存条。
 * - 页面与 Sheet 共用同一结构，只换页头/页脚形态（variant）。
 * - 单分区不渲染导航；分区首次访问才挂载，访问过隐藏不卸载（代码编辑器/体检/滚动不丢）。
 * - 业务字段/保存 API 不在壳内，壳只接收 slot。
 */
export interface ResourceEditorSection {
  id: string;
  label: string;
  badge?: ReactNode;
  /** 首次访问分区时调用；之后保持挂载。 */
  render: () => ReactNode;
}

export interface ResourceEditorShellProps {
  variant?: 'page' | 'sheet';
  testId: string;
  header: ReactNode;
  messages?: ReactNode;
  navLabel: string;
  sections: ResourceEditorSection[];
  activeSection: string;
  onSectionChange: (id: string) => void;
  /** Sheet 页脚保存条（页面不传：保存入口只在页头）。 */
  footer?: ReactNode;
  className?: string;
}

function navItems(sections: ResourceEditorSection[]): ResourceEditorNavItem[] {
  return sections.map(({ id, label, badge }) => ({ id, label, badge }));
}

function SectionPanels({
  sections,
  active,
}: {
  sections: ResourceEditorSection[];
  active: string;
}) {
  const [visited, setVisited] = React.useState<Set<string>>(() => new Set([active]));
  React.useEffect(() => {
    setVisited((prev) => (prev.has(active) ? prev : new Set(prev).add(active)));
  }, [active]);
  return (
    <div className="mt-3 flex min-w-0 flex-col">
      {sections.map((section) =>
        visited.has(section.id) ? (
          <div
            key={section.id}
            id={`editor-section-${section.id}`}
            role="tabpanel"
            aria-label={section.label}
            hidden={section.id !== active}
            data-section={section.id}
            className="min-w-0"
          >
            {section.render()}
          </div>
        ) : null,
      )}
    </div>
  );
}

export function ResourceEditorShell({
  variant = 'page',
  testId,
  header,
  messages,
  navLabel,
  sections,
  activeSection,
  onSectionChange,
  footer,
  className,
}: ResourceEditorShellProps) {
  return (
    <section
      data-testid={testId}
      data-editor-variant={variant}
      className={cn('flex min-w-0 flex-col', className)}
    >
      {header}
      {messages ? <ResourceEditorMessages>{messages}</ResourceEditorMessages> : null}
      <ResourceEditorNav
        items={navItems(sections)}
        value={activeSection}
        onChange={onSectionChange}
        ariaLabel={navLabel}
      />
      <SectionPanels sections={sections} active={activeSection} />
      {footer}
    </section>
  );
}
