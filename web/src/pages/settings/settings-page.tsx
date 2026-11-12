import { useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionNav } from '@/components/common/section-nav';
import { SceneHeader } from '@/components/effects/scene-header';
import { Button } from '@/components/ui/button';
import { useSettings } from '@/hooks/use-data';
import { useEnumParam } from '@/hooks/use-url-state';
import { errorMessage } from '@/lib/errors';
import { SettingsSectionContent } from './settings-section-content';
import {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_NAV,
  sectionLabel,
  type SettingsSection,
} from './settings-sections';
import { SettingsMigrationNotice } from './settings-migration-notice';

const NAV_ITEMS = SETTINGS_SECTION_NAV.map((item) => ({
  key: item.key,
  label: `${item.index} ${item.label}`,
  description: item.description,
}));

type SettingsQuery = ReturnType<typeof useSettings>;

function SettingsCachedError({ settings }: { settings: SettingsQuery }) {
  return (
    <div
      role="alert"
      data-testid="settings-cached-error"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
    >
      <span>{errorMessage(settings.error)}：当前显示上次成功加载的数据；保存前建议重试。</span>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={settings.isFetching}
        onClick={() => void settings.refetch()}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        重试
      </Button>
    </div>
  );
}

function SettingsPaneBody({
  section,
  settings,
}: {
  section: SettingsSection;
  settings: SettingsQuery;
}) {
  if (settings.isPending) return <LoadingState variant="form" label="正在读取设置" />;
  if (settings.isError && !settings.data) {
    return (
      <ErrorState
        title="设置读取失败"
        message={errorMessage(settings.error)}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  return settings.data ? <SettingsSectionContent section={section} data={settings.data} /> : null;
}

export default function SettingsPage() {
  const [section, setSection] = useEnumParam('section', SETTINGS_SECTIONS, 'service');
  const settings = useSettings();
  const cachedError = settings.isError && Boolean(settings.data);
  const paneRef = useRef<HTMLElement | null>(null);

  // 桌面双栏：切换分区只回顶右栏，窗口位置与左侧菜单保持不动（02-ui §3.4）。
  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [section]);

  return (
    <div
      data-testid="page-settings"
      className="flex flex-col gap-3 min-[1024px]:min-h-0 min-[1024px]:flex-1 min-[1024px]:overflow-hidden"
    >
      <div className="shrink-0">
        <SceneHeader
          variant="compact"
          index="06"
          eyebrow="控制台"
          title="设置"
          description="服务与集成、通知、AI 计费与预算、外观与安全。"
        />
      </div>
      <div className="shrink-0 empty:hidden">
        <SettingsMigrationNotice />
      </div>
      {cachedError ? <SettingsCachedError settings={settings} /> : null}
      <div
        data-testid="settings-workspace"
        className="grid min-h-0 flex-1 grid-cols-1 gap-4 min-[1024px]:grid-cols-[208px_minmax(0,1fr)]"
      >
        <SectionNav
          ariaLabel="设置分区"
          items={NAV_ITEMS}
          value={section}
          onChange={(key) => setSection(key as SettingsSection)}
          layout="1024"
          testId="settings-nav"
          className="sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-sticky)] bg-bg/95 py-2 backdrop-blur min-[1024px]:static min-[1024px]:h-full min-[1024px]:overflow-y-auto min-[1024px]:overscroll-contain min-[1024px]:bg-transparent min-[1024px]:py-0"
        />
        <section
          ref={paneRef}
          aria-label={sectionLabel(section)}
          data-testid="settings-pane"
          className="min-w-0 [scrollbar-gutter:stable] min-[1024px]:min-h-0 min-[1024px]:overflow-y-auto min-[1024px]:overscroll-contain min-[1024px]:pb-4 min-[1024px]:pl-0.5 min-[1024px]:pr-2"
        >
          <SettingsPaneBody section={section} settings={settings} />
        </section>
      </div>
    </div>
  );
}
