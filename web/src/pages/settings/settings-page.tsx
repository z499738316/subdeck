import { useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionNav } from '@/components/common/section-nav';
import { PageHero } from '@/components/common/page-hero';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import { useMe, useSettings } from '@/hooks/use-data';
import { useEnumParam } from '@/hooks/use-url-state';
import { errorMessage } from '@/lib/errors';
import { SettingsSectionContent } from './settings-section-content';
import {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_NAV,
  sectionLabel,
  type SettingsSection,
} from './settings-sections';

const NAV_ITEMS = SETTINGS_SECTION_NAV.map((item) => ({
  key: item.key,
  label: item.label,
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

function SettingsWorkspace({
  section,
  settings,
  onChange,
  paneRef,
}: {
  section: SettingsSection;
  settings: SettingsQuery;
  onChange: (key: SettingsSection) => void;
  paneRef: React.RefObject<HTMLElement | null>;
}) {
  return (
    <div
      data-testid="settings-workspace"
      className="grid min-h-0 flex-1 grid-cols-1 gap-4 min-[1200px]:grid-cols-[240px_minmax(0,1fr)] min-[1200px]:gap-8"
    >
      <SectionNav
        ariaLabel="设置分区"
        items={NAV_ITEMS}
        value={section}
        onChange={(key) => onChange(key as SettingsSection)}
        layout="xl"
        testId="settings-nav"
        className="min-[1200px]:static min-[1200px]:h-full min-[1200px]:overflow-y-auto min-[1200px]:overscroll-contain min-[1200px]:bg-transparent min-[1200px]:py-0"
      />
      <section
        key={section}
        ref={paneRef}
        aria-label={sectionLabel(section)}
        data-testid="settings-pane"
        className="min-w-0 [overflow-anchor:none] [scrollbar-gutter:stable] min-[1200px]:min-h-0 min-[1200px]:overflow-y-auto min-[1200px]:overscroll-contain min-[1200px]:pb-4 min-[1200px]:pl-0.5 min-[1200px]:pr-2"
      >
        <div className="mx-auto w-full max-w-[1120px]">
          <SettingsPaneBody section={section} settings={settings} />
        </div>
      </section>
    </div>
  );
}

export default function SettingsPage() {
  const [section] = useEnumParam('section', SETTINGS_SECTIONS, 'service');
  const [searchParams, setSearchParams] = useSearchParams();
  const settings = useSettings();
  const me = useMe();
  const version =
    typeof me.data?.data.version === 'string' && me.data.data.version ? me.data.data.version : '—';
  const cachedError = settings.isError && Boolean(settings.data);
  const paneRef = useRef<HTMLElement | null>(null);
  const changeSection = (key: SettingsSection) => {
    // 切区同步回顶右栏；异步内容加载不再用 scroll anchoring 改回旧位置。
    if (paneRef.current) paneRef.current.scrollTop = 0;
    const next = new URLSearchParams(searchParams);
    if (key === 'service') next.delete('section');
    else next.set('section', key);
    next.delete('plugin');
    setSearchParams(next);
  };

  // 非插件分区忽略并 replace 清理 plugin，避免直接访问时残留。
  useEffect(() => {
    if (section === 'plugins' || !searchParams.has('plugin')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('plugin');
    setSearchParams(next, { replace: true });
  }, [section, searchParams, setSearchParams]);

  // 桌面双栏：切换分区只回顶右栏，窗口位置与左侧菜单保持不动（02-ui §3.4）。
  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [section]);

  return (
    <div
      data-testid="page-settings"
      className="flex flex-col gap-3 min-[1200px]:flex-1 min-[1200px]:min-h-0 min-[1200px]:overflow-hidden"
    >
      <div className="shrink-0">
        <PageHero
          title="设置"
          meta={
            <StatusChip tone="neutral" testId="settings-version">
              v{version}
            </StatusChip>
          }
        />
      </div>
      {cachedError ? <SettingsCachedError settings={settings} /> : null}
      <SettingsWorkspace
        section={section}
        settings={settings}
        onChange={changeSection}
        paneRef={paneRef}
      />
    </div>
  );
}
