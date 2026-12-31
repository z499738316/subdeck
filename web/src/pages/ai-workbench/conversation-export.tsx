/**
 * 会话导出按钮（Phase 4 批 5，02-ui §3.3 / §4.5 / §5.6）：
 * 页头操作行与 <720 工具条共用；悬停说明与 sr-only 清洗口径常驻；
 * 无会话 / 无消息（含读取中）禁用；下载沿用既有 saveBlob 写法。
 */
import * as React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';

const EXPORT_TITLE = '导出前会把链接、密钥样式、内网地址与服务器路径替换为占位';
const EXPORT_NOTE = '正文以纯文本围栏保存，不保留原始排版';

/** 浏览器下载（复用既有 saveBlob 写法，不做预览）。 */
function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function exportErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 413 || error.status === 422) {
      return error.message || '导出没有完成，稍后再试';
    }
    if (error.status === 429) {
      return `导出过于频繁，请 ${error.retryAfterSeconds || 60} 秒后再试`;
    }
  }
  return '导出没有完成，稍后再试';
}

function disabledReasonOf(
  conversationId: number | null,
  messages: AiWorkbenchMessageView[],
  messagesLoading: boolean,
): string | null {
  if (conversationId === null) return '先打开或新建一段对话';
  if (messagesLoading || messages.length === 0) return '对话还没有消息';
  return null;
}

export interface ConversationExportButtonProps {
  conversationId: number | null;
  messages: AiWorkbenchMessageView[];
  /** 会话详情读取中（无消息原因优先于可用态）。 */
  messagesLoading?: boolean;
  className?: string;
}

export function ConversationExportButton({
  conversationId,
  messages,
  messagesLoading = false,
  className,
}: ConversationExportButtonProps): React.ReactElement {
  const noteId = React.useId();
  const [exporting, setExporting] = React.useState(false);
  const exportingRef = React.useRef(false);
  const disabledReason = disabledReasonOf(conversationId, messages, messagesLoading);
  const title = disabledReason !== null ? `${disabledReason}。${EXPORT_TITLE}` : EXPORT_TITLE;
  const onExport = async (): Promise<void> => {
    if (exportingRef.current || disabledReason !== null || conversationId === null) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const file = await aiWorkbenchApi.conversationExport(conversationId);
      saveBlob(file.blob, file.filename);
      toast.success('对话导出完成', file.filename);
    } catch (error) {
      toast.error(exportErrorMessage(error));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };
  return (
    <>
      <Button
        variant="secondary"
        loading={exporting}
        loadingLabel="导出中"
        disabled={disabledReason !== null}
        title={title}
        aria-label="导出当前对话"
        aria-describedby={noteId}
        onClick={() => void onExport()}
        data-testid="conversation-export"
        className={className}
      >
        <Download aria-hidden className="size-4" />
        导出
      </Button>
      <span id={noteId} className="sr-only" data-testid="conversation-export-note">
        {disabledReason !== null ? (
          <span data-testid="conversation-export-reason">
            {disabledReason}。{EXPORT_TITLE}。{EXPORT_NOTE}
          </span>
        ) : (
          `${EXPORT_TITLE}。${EXPORT_NOTE}`
        )}
      </span>
    </>
  );
}
