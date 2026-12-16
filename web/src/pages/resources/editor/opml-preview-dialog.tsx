import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
import { downloadText } from './editor-utils';

export function OpmlPreviewDialog({
  open,
  onOpenChange,
  doc,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: OpmlDoc;
}) {
  const xml = opmlToXml(doc);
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
            onClick={() => downloadText('subscriptions.opml', xml, 'application/xml')}
          >
            <Download aria-hidden className="size-3.5" />
            下载
          </Button>
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
