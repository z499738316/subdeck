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

export default function SettingsPage() {
  const [section, setSection] = useEnumParam('section', SETTINGS_SECTIONS, 'service');
  const settings = useSettings();
  const data = settings.data;
  const cachedError = settings.isError && Boolean(data);

  return (
    <div data-testid="page-settings" className="flex flex-col gap-3">
      <SceneHeader
        variant="compact"
        index="06"
        eyebrow="控制台"
        title="设置"
        description="服务与集成、通知、AI 计费与预算、外观与安全。"
      />
      <SettingsMigrationNotice />
      {cachedError ? (
        <div
          role="alert"
          data-testid="settings-cached-error"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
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
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[208px_minmax(0,1fr)]">
        <SectionNav
          ariaLabel="设置分区"
          items={NAV_ITEMS}
          value={section}
          onChange={(key) => setSection(key as SettingsSection)}
          className="lg:sticky lg:top-[var(--layout-appbar)] lg:self-start"
        />
        <section aria-label={sectionLabel(section)} className="min-w-0">
          {settings.isPending ? (
            <LoadingState variant="form" label="正在读取设置" />
          ) : settings.isError && !data ? (
            <ErrorState
              title="设置读取失败"
              message={errorMessage(settings.error)}
              onRetry={() => void settings.refetch()}
            />
          ) : data ? (
            <SettingsSectionContent section={section} data={data} />
          ) : null}
        </section>
      </div>
    </div>
  );
}
