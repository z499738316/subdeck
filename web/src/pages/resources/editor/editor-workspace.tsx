import * as React from 'react';
import { CodeEditor } from '@/components/common/code-editor';
import { EditorInspector } from './editor-inspector';
import { OpmlEditor } from './opml-editor';
import { OpmlPreviewDialog } from './opml-preview-dialog';
import type { ResourceDetail } from '@/lib/api-types';
import type { ContentStats } from './editor-stats';
import { isOpmlResource, languageForResource } from './editor-utils';
import {
  emptyOpml,
  parseOpmlContent,
  serializeOpml,
  validateOpmlDoc,
  type OpmlDoc,
} from './opml-content';

export function EditorWorkspace({
  resource,
  content,
  setContent,
  stats,
  hasStoredToken,
  onOpenSettings,
  onOpenVersions,
  onSave,
}: {
  resource: ResourceDetail;
  content: string;
  setContent: (value: string) => void;
  stats: ContentStats;
  hasStoredToken: boolean;
  onOpenSettings: () => void;
  onOpenVersions: () => void;
  onSave: () => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 min-[1200px]:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col">
        {isOpmlResource(resource) ? (
          <OpmlWorkspace resource={resource} content={content} setContent={setContent} />
        ) : (
          <div data-testid="editor-codemirror" className="min-w-0">
            <CodeEditor
              language={languageForResource(resource)}
              value={content}
              onChange={setContent}
              onSave={onSave}
              height="clamp(320px, 64dvh, 720px)"
              ariaLabel={`${resource.name} 内容`}
            />
          </div>
        )}
      </div>
      <div className="hidden min-[1200px]:block">
        <EditorInspector
          resource={resource}
          stats={stats}
          hasStoredToken={hasStoredToken}
          onOpenSettings={onOpenSettings}
          onOpenVersions={onOpenVersions}
        />
      </div>
    </div>
  );
}

function OpmlWorkspace({
  resource,
  content,
  setContent,
}: {
  resource: ResourceDetail;
  content: string;
  setContent: (value: string) => void;
}) {
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const parsed = React.useMemo(() => parseOpmlContent(content), [content]);
  const doc: OpmlDoc = parsed.ok ? parsed.doc : emptyOpml(resource.name);
  const issues = parsed.ok ? validateOpmlDoc(parsed.doc) : [parsed.error];
  const change = (next: OpmlDoc) => setContent(serializeOpml(next));
  return (
    <div
      data-testid="editor-opml"
      className="min-w-0 rounded-md border border-border-soft bg-surface p-3 shadow-panel"
    >
      <OpmlEditor
        doc={doc}
        issues={issues}
        onChange={change}
        onPreview={() => setPreviewOpen(true)}
      />
      <OpmlPreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} doc={doc} />
    </div>
  );
}
