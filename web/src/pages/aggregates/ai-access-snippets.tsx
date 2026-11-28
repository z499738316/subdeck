/*
 * AI 聚合接入弹窗的客户端片段（02-ui §5.2）：Claude Code / OpenAI SDK / curl。
 * 只使用占位符 $SUBDECK_KEY 与 your-model，不出现真实密钥；复制结果 aria-live。
 */
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';

type ClientTab = 'claude' | 'openai' | 'curl';

const CLIENT_TABS: { value: ClientTab; label: string }[] = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'openai', label: 'OpenAI SDK' },
  { value: 'curl', label: 'curl' },
];

function snippetValue(base: string, tab: ClientTab): string {
  if (tab === 'claude') return `ANTHROPIC_BASE_URL=${base}\nANTHROPIC_API_KEY=$SUBDECK_KEY`;
  if (tab === 'openai') {
    return `from openai import OpenAI\n\nclient = OpenAI(\n    base_url="${base}/v1",\n    api_key="$SUBDECK_KEY",\n)\n\nclient.chat.completions.create(\n    model="your-model",\n    messages=[{"role": "user", "content": "hi"}],\n)`;
  }
  return `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer $SUBDECK_KEY" \\\n  -H "content-type: application/json" \\\n  -d '{"model":"your-model","messages":[{"role":"user","content":"hi"}]}'`;
}

function useSnippetCopy(value: string) {
  const [copied, setCopied] = useState(false);
  const runCopy = async () => {
    const result = await copyText(value);
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
    toast.success('已复制');
  };
  return { copied, runCopy };
}

function SnippetCopyButton({ value, label }: { value: string; label: string }) {
  const copy = useSnippetCopy(value);
  return (
    <span className="inline-flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`复制 ${label}`}
        title={`复制 ${label}`}
        onClick={() => void copy.runCopy()}
      >
        {copy.copied ? (
          <Check aria-hidden className="size-4 text-success" />
        ) : (
          <Copy aria-hidden className="size-4" />
        )}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {copy.copied ? `${label}已复制` : ''}
      </span>
    </span>
  );
}

export function AiAccessSnippets({ base }: { base: string }) {
  const [tab, setTab] = useState<ClientTab>('claude');
  const value = snippetValue(base, tab);
  const label = CLIENT_TABS.find((item) => item.value === tab)?.label || '客户端';
  return (
    <div className="flex flex-col gap-2">
      <div
        role="tablist"
        aria-label="客户端类型"
        className="sd-scroll-x flex gap-1 overflow-x-auto"
      >
        {CLIENT_TABS.map((item) => (
          <Button
            key={item.value}
            role="tab"
            aria-selected={tab === item.value}
            variant={tab === item.value ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setTab(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <div
        role="tabpanel"
        className="flex flex-col rounded-sm border border-border-soft bg-surface-sunken"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border-soft px-3 py-1.5">
          <span className="text-meta text-muted">{label}</span>
          <SnippetCopyButton value={value} label={label} />
        </div>
        <pre
          data-testid="ai-access-snippet"
          className="overflow-x-auto px-3 py-2 font-mono text-[12.5px] leading-5 text-text-soft"
        >
          {value}
        </pre>
      </div>
    </div>
  );
}
