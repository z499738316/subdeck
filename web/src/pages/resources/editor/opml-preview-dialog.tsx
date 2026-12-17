import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { CopyButton } from '@/components/common/copy-button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { opmlToXml, type OpmlDoc } from './opml-content';
import { downloadText, opmlFilenameForResource } from './editor-utils';

export function OpmlPreviewDialog({
  open,
  onOpenChange,
  doc,
  resource,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: OpmlDoc;
  resource?: { slug?: string; name?: string } | null;
}) {
  const xml = opmlToXml(doc, { fallbackTitle: resource?.name });
  const filename = opmlFilenameForResource(resource);
  const download = () => {
    const ok = downloadText(filename, xml, 'application/xml');
    if (ok) toast.success('开始下载');
    else toast.error('浏览器不支持下载');
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-opml-preview">
        <DialogHeader>
          <DialogTitle>OPML 预览</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <LazyCodeEditor language="xml" value={xml} readOnly height={420} ariaLabel="OPML 预览" />
        </DialogBody>
        <DialogFooter>
          <CopyButton value={xml} label="复制 XML" variant="secondary" />
          <Button
            variant="secondary"
            onClick={download}
            title={filename}
            data-testid="action-download-opml-preview"
          >
            <Download aria-hidden className="size-3.5" />
            下载 .opml
          </Button>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
