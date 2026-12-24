import type { SettingsResponse } from '@/lib/contracts/generated';
import { BackupPanel } from './backup-panel';
import { BackupAutoPanel } from '../backup/backup-panel';
import { EnginePanel } from './engine-panel';
import { FilingPanel } from './filing-panel';
import { PublicBasePanel } from './public-base-panel';
import { RetentionPanel } from './retention-panel';
import { SpeedtestTargetPanel } from './speedtest-target-panel';
import { ValidationPanel } from './validation-panel';

export function ServiceSection({ data }: { data: SettingsResponse }) {
  return (
    <div className="flex flex-col gap-3" data-testid="section-service">
      <PublicBasePanel data={data} />
      <EnginePanel />
      <SpeedtestTargetPanel settings={data.data.settings} />
      <div className="grid gap-3 xl:grid-cols-2">
        <RetentionPanel settings={data.data.settings} />
        <FilingPanel settings={data.data.settings} />
      </div>
      <BackupPanel />
      <BackupAutoPanel />
      <ValidationPanel />
    </div>
  );
}
