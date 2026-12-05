import * as React from 'react';
import {
  Braces,
  Download,
  FileCode2,
  History,
  ListChecks,
  RefreshCw,
  Settings,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import type { ResourceView } from '@/lib/contracts/generated';
import { readTextFile } from './editor-utils';

export interface EditorToolbarProps {
  resource: ResourceView;
  content: string;
  canFormat: boolean;
  onValidate: () => void;
  onFormat: () => void;
  onImport: (content: string) => void;
  onDownload: () => void;
  onOpenVersions: () => void;
  onOpenSettings: () => void;
  onOpenRuleFormat?: () => void;
  onOpenTvboxChecks?: () => void;
  onOpenBookSourceChecks?: () => void;
  /** 有来源地址时在左组第 1 个显示「同步」；无来源地址由调用方不传。 */
  onSync?: () => void;
  syncing?: boolean;
}

export function EditorToolbar(props: EditorToolbarProps) {
  return (
    <Toolbar data-testid="editor-toolbar" className="mb-2 border-b border-border-soft pb-2">
      <ContentActions {...props} />
      <ToolbarSpacer />
      <NavActions {...props} />
    </Toolbar>
  );
}

function validateFormatActions({
  canFormat,
  onValidate,
  onFormat,
}: {
  canFormat: boolean;
  onValidate: () => void;
  onFormat: () => void;
}) {
  return (
    <>
      <Button variant="secondary" size="sm" onClick={onValidate} data-testid="action-validate">
        <ListChecks aria-hidden className="size-3.5" />
        校验
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={onFormat}
        disabled={!canFormat}
        title={canFormat ? '格式化 JSON' : '当前类型不支持本地格式化'}
        data-testid="action-format"
      >
        <Braces aria-hidden className="size-3.5" />
        格式化
      </Button>
    </>
  );
}

function SyncAction({ onSync, syncing }: { onSync?: () => void; syncing?: boolean }) {
  if (!onSync) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      loading={syncing}
      disabled={syncing}
      onClick={onSync}
      title="从来源同步"
      data-testid="action-editor-sync"
    >
      <RefreshCw aria-hidden className="size-3.5" />
      同步
    </Button>
  );
}

function ImportAction({ onImport }: { onImport: (content: string) => void }) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [importing, setImporting] = React.useState(false);
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      onImport(await readTextFile(file));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        loading={importing}
        onClick={() => fileRef.current?.click()}
        data-testid="action-import"
      >
        <Upload aria-hidden className="size-3.5" />
        导入
      </Button>
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        accept=".json,.yaml,.yml,.txt,.list,.xml,.opml,text/plain,application/json"
        onChange={(event) => void importFile(event.target.files?.[0])}
      />
    </>
  );
}

function ContentActions({
  resource,
  content,
  canFormat,
  onValidate,
  onFormat,
  onImport,
  onDownload,
  onSync,
  syncing,
}: EditorToolbarProps) {
  return (
    <>
      {resource.sourceUrl ? <SyncAction onSync={onSync} syncing={syncing} /> : null}
      {validateFormatActions({ canFormat, onValidate, onFormat })}
      <ImportAction onImport={onImport} />
      <Button variant="secondary" size="sm" onClick={onDownload} data-testid="action-download">
        <Download aria-hidden className="size-3.5" />
        下载
      </Button>
      <CopyButton
        value={content}
        label="复制内容"
        objectLabel="编辑内容"
        variant="secondary"
        size="sm"
        data-testid="action-copy-content"
      />
    </>
  );
}

function NavActions({
  onOpenVersions,
  onOpenSettings,
  onOpenRuleFormat,
  onOpenTvboxChecks,
  onOpenBookSourceChecks,
}: EditorToolbarProps) {
  return (
    <>
      <Button variant="ghost" size="sm" onClick={onOpenVersions} data-testid="action-open-versions">
        <History aria-hidden className="size-3.5" />
        历史
      </Button>
      {onOpenRuleFormat ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenRuleFormat}
          data-testid="action-open-rule-format"
        >
          <FileCode2 aria-hidden className="size-3.5" />
          规则格式
        </Button>
      ) : null}
      {onOpenTvboxChecks ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenTvboxChecks}
          data-testid="action-open-tvbox-checks"
        >
          <ShieldCheck aria-hidden className="size-3.5" />
          体检
        </Button>
      ) : null}
      {onOpenBookSourceChecks ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenBookSourceChecks}
          data-testid="action-open-book-source-checks"
        >
          <ShieldCheck aria-hidden className="size-3.5" />
          书源体检
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={onOpenSettings} data-testid="action-open-settings">
        <Settings aria-hidden className="size-3.5" />
        设置
      </Button>
    </>
  );
}
