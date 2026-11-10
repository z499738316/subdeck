import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { readHolidayCalendar, type HolidayCalendar } from './holiday-model';
import { HolidayJsonPanel } from './holiday-json-panel';
import { HolidayRemotePanel } from './holiday-remote-panel';
import { HolidayYearTable } from './holiday-year-table';

export function AiBillingSection() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.aiHolidays,
    queryFn: async () => readHolidayCalendar(await api.aiHolidays()),
    staleTime: 30_000,
  });

  const apply = (next: HolidayCalendar) => {
    queryClient.setQueryData(queryKeys.aiHolidays, next);
  };

  if (query.isPending) {
    return (
      <div data-testid="section-ai-billing">
        <SectionPanel title="中国法定节假日" meta="表达式计费数据">
          <LoadingState variant="line" label="正在读取节假日数据" />
        </SectionPanel>
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div data-testid="section-ai-billing">
        <SectionPanel title="中国法定节假日" meta="表达式计费数据">
          <ErrorState
            title="节假日数据读取失败"
            message={query.error instanceof Error ? query.error.message : undefined}
            onRetry={() => void query.refetch()}
          />
        </SectionPanel>
      </div>
    );
  }

  const calendar = query.data;
  return (
    <div data-testid="section-ai-billing" className="flex flex-col gap-4">
      <HolidayRemotePanel remote={calendar.remote} onChanged={() => query.refetch()} />
      <HolidayYearTable calendar={calendar} />
      <HolidayJsonPanel calendar={calendar} onChanged={apply} />
    </div>
  );
}
