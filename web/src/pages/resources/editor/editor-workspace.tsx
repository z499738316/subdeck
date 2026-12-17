import * as React from 'react';
import { useMediaQuery } from '@/hooks/use-ui';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { EditorInspector } from './editor-inspector';
import { OpmlEditor } from './opml-editor';
import { OpmlPreviewDialog } from './opml-preview-dialog';
import type { ResourceView } from '@/lib/contracts/generated';
import type { ContentStats } from './editor-stats';
import { isOpmlResource, languageForResource } from './editor-utils';
import {
  emptyOpml,
  parseOpmlContent,
  serializeOpmlEditor,
  validateOpmlDoc,
  type OpmlDoc,
} from './opml-content';

interface EditorWorkspaceProps {
  resource: ResourceView;
  content: string;
  setContent: (value: string) => void;
  stats: ContentStats;
  contentError?: string;
  importErrors?: string[];
  onDismissImportError?: () => void;
  onOpenVersions: () => void;
  onSave: () => void;
}

export function EditorWorkspace({
  resource,
  content,
  setContent,
  stats,
  contentError,
  importErrors,
  onDismissImportError,
  onOpenVersions,
  onSave,
}: EditorWorkspaceProps) {
  const wide = useMediaQuery('(min-width: 1200px)');
  return (
    <div className="grid grid-cols-1 gap-3 min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col">
        {isOpmlResource(resource) ? (
          <OpmlWorkspace
            resource={resource}
            content={content}
            contentError={contentError}
            importErrors={importErrors}
            onDismissImportError={onDismissImportError}
            setContent={setContent}
          />
        ) : (
          <div data-testid="editor-codemirror" className="min-w-0">
            <LazyCodeEditor
              language={languageForResource(resource)}
              value={content}
              onChange={setContent}
              onSave={onSave}
              height="clamp(480px, 64dvh, 720px)"
              ariaLabel={`${resource.name} 内容`}
            />
          </div>
        )}
      </div>
      {wide ? (
        <div>
          <EditorInspector resource={resource} stats={stats} onOpenVersions={onOpenVersions} />
        </div>
      ) : (
        <details data-testid="editor-inspector-collapsed">
          <summary className="cursor-pointer text-label font-medium text-text-soft">
            检查器 · {stats.lines} 行 · {stats.entries} 条目
          </summary>
          <div className="mt-3">
            <EditorInspector resource={resource} stats={stats} onOpenVersions={onOpenVersions} />
          </div>
        </details>
      )}
    </div>
  );
}

function OpmlWorkspace({
  resource,
  content,
  contentError,
  importErrors,
  onDismissImportError,
  setContent,
}: {
  resource: ResourceView;
  content: string;
  contentError?: string;
  importErrors?: string[];
  onDismissImportError?: () => void;
  setContent: (value: string) => void;
}) {
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const parsed = React.useMemo(() => parseOpmlContent(content), [content]);
  const doc: OpmlDoc = parsed.ok ? parsed.doc : emptyOpml(resource.name);
  const issues = parsed.ok ? validateOpmlDoc(parsed.doc) : [parsed.error];
  const change = (next: OpmlDoc) => setContent(serializeOpmlEditor(next));
  return (
    <div
      data-testid="editor-opml"
      className="min-w-0 rounded-md border border-border-soft bg-surface p-3 shadow-panel"
    >
      <OpmlEditor
        doc={doc}
        issues={issues}
        contentError={contentError}
        importErrors={importErrors}
        onDismissImportError={onDismissImportError}
        onChange={change}
        onPreview={() => setPreviewOpen(true)}
      />
      <OpmlPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        doc={doc}
        resource={resource}
      />
    </div>
  );
}
