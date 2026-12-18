import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { SectionPanel } from '@/components/common/section-panel';
import { formatBytes } from '@/lib/format';

export function PluginSourcePanel({
  name,
  source,
  sourceBytes,
}: {
  name: string;
  source: string;
  sourceBytes: number;
}) {
  return (
    <SectionPanel
      title="源码"
      meta={<span className="break-words">index.mjs · {formatBytes(sourceBytes)} · 只读</span>}
      data-testid="panel-plugin-source"
    >
      <div
        data-testid="plugin-source-editor"
        className="rounded-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus"
      >
        <LazyCodeEditor
          readOnly
          language="text"
          value={source}
          height="clamp(220px, 36dvh, 320px)"
          ariaLabel={`插件「${name}」源码（只读）`}
        />
      </div>
    </SectionPanel>
  );
}
