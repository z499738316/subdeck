import { useState } from 'react';
import { Copy, Eye, EyeOff, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { AiCardShell, AiPreviewPanel } from './ai-card-shell';
import { contentSize, type AiProposal } from './ai-model';

export interface AiProposalCardProps {
  proposal: AiProposal;
}

/** 页面之间不能互相 import 编辑器草稿通道，因此这里只提供页内预览与复制。 */
export function AiProposalCard({ proposal }: AiProposalCardProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [copying, setCopying] = useState(false);

  async function handleCopy() {
    setCopying(true);
    const result = await copyText(proposal.content ?? '');
    setCopying(false);
    if (result.ok) toast.success('内容已复制');
    else toast.error('复制失败', result.reason);
  }

  return (
    <AiCardShell
      title="配置内容"
      icon={<Sparkles className="size-3.5" />}
      meta={<span>{contentSize(proposal.content)}</span>}
      testId="card-ai-proposal"
    >
      {proposal.summary ? (
        <p className="whitespace-pre-wrap break-words text-body text-text-soft">
          {proposal.summary}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={previewOpen}
          onClick={() => setPreviewOpen((current) => !current)}
        >
          {previewOpen ? (
            <EyeOff aria-hidden className="size-3.5" />
          ) : (
            <Eye aria-hidden className="size-3.5" />
          )}
          {previewOpen ? '收起预览' : '预览内容'}
        </Button>
        <Button variant="secondary" size="sm" loading={copying} onClick={() => void handleCopy()}>
          <Copy aria-hidden className="size-3.5" />
          复制内容
        </Button>
      </div>
      <AiPreviewPanel open={previewOpen} content={proposal.content} />
    </AiCardShell>
  );
}
