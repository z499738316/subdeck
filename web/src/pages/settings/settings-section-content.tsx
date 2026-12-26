import type { SettingsResponse } from '@/lib/contracts/generated';
import { AccessTokensSection } from './access-tokens/access-tokens-section';
import { AboutSection } from './about/about-section';
import { AiBillingSection } from './ai-billing/ai-billing-section';
import { AiBudgetSection } from './ai-budget/ai-budget-section';
import { AiWorkbenchSection } from './ai-workbench/ai-workbench-section';
import { AppearanceSection } from './appearance/appearance-section';
import { NotifySection } from './notify/notify-section';
import { ServiceSection } from './service/service-section';
import type { SettingsSection } from './settings-sections';

export function SettingsSectionContent({
  section,
  data,
}: {
  section: SettingsSection;
  data: SettingsResponse;
}) {
  if (section === 'notify') {
    return (
      <NotifySection
        dedupeMinutes={
          typeof data.data.settings.notificationDedupeMinutes === 'number'
            ? data.data.settings.notificationDedupeMinutes
            : 10
        }
        aggregateExpiryReminderDays={
          typeof data.data.settings.aggregateExpiryReminderDays === 'number'
            ? data.data.settings.aggregateExpiryReminderDays
            : 7
        }
        resourceChangeCooldownHours={
          typeof data.data.settings.resourceChangeCooldownHours === 'number'
            ? data.data.settings.resourceChangeCooldownHours
            : 6
        }
      />
    );
  }
  if (section === 'ai-billing') return <AiBillingSection />;
  if (section === 'ai-workbench') {
    return <AiWorkbenchSection />;
  }
  if (section === 'ai-budget') {
    return <AiBudgetSection defaultEnabled={data.data.settings.aiBudgetEnforcement !== false} />;
  }
  if (section === 'access-tokens') return <AccessTokensSection />;
  if (section === 'appearance') return <AppearanceSection />;
  if (section === 'about') return <AboutSection />;
  return <ServiceSection data={data} />;
}
