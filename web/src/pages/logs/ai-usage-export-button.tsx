import * as React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { AiUsageExportQuery } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

function downloadFile(file: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(file.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function showExportError(err: unknown): void {
  if (err instanceof ApiError && err.status === 429) {
    toast.error(`导出过于频繁，请 ${err.retryAfterSeconds || 60} 秒后再试`);
  } else {
    toast.error(errorMessage(err));
  }
}

/** 三张报表共用的导出按钮：空报表禁用、失败 toast、截断 warn、不弹成功提示。 */
export function AiUsageExportButton({
  section,
  query,
  canExport,
  sectionLabel,
}: {
  section: 'budget' | 'channels' | 'keys';
  query: AiUsageExportQuery;
  canExport: boolean;
  sectionLabel: string;
}) {
  const [exporting, setExporting] = React.useState(false);
  const hintId = React.useId();

  const onExport = async () => {
    setExporting(true);
    try {
      const file = await api.aiUsageExport(query);
      downloadFile(file);
      if (file.meta?.truncated) {
        toast.warn('导出达到 20,000 行上限，文件只含前 20,000 行');
      }
    } catch (err) {
      showExportError(err);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        loading={exporting}
        loadingLabel="导出中"
        disabled={!canExport}
        title={canExport ? '按当前筛选导出全部行' : '当前筛选没有可导出的数据'}
        aria-label={`导出${sectionLabel} CSV`}
        aria-describedby={canExport ? undefined : hintId}
        onClick={() => void onExport()}
        data-export-section={section}
      >
        <Download aria-hidden className="size-4" />
        导出 CSV
      </Button>
      {!canExport ? (
        <span id={hintId} className="sr-only">
          当前筛选没有可导出的数据
        </span>
      ) : null}
    </>
  );
}
