import type { ReactNode } from 'react';
import { AlertTriangle, FileText } from 'lucide-react';
import { truncatePreview } from './ai-model';

export interface AiCardShellProps {
  title: string;
  meta?: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  testId?: string;
}

export function AiCardShell({ title, meta, icon, children, testId }: AiCardShellProps) {
  return (
    <div
      data-testid={testId}
      className="overflow-hidden rounded-md border border-border-soft border-l-2 border-l-accent bg-surface-raised"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border-soft bg-surface-sunken px-3 py-2">
        <span aria-hidden className="text-accent">
          {icon ?? <FileText className="size-3.5" />}
        </span>
        <span className="text-label font-semibold text-text">{title}</span>
        {meta ? (
          <span className="ml-auto flex flex-wrap items-center gap-1.5 text-meta text-muted">
            {meta}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-2.5 p-3">{children}</div>
    </div>
  );
}

export function AiPreviewPanel({
  open,
  content,
  label = '内容预览',
}: {
  open: boolean;
  content?: string;
  label?: string;
}) {
  if (!open) return null;
  return (
    <pre
      data-testid="ai-preview"
      aria-label={label}
      className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-soft bg-code-bg p-2.5 font-mono text-code text-text-soft"
    >
      {truncatePreview(content)}
    </pre>
  );
}

export function AiErrorLine({ message }: { message: string }) {
  return (
    <p
      role="alert"
      data-testid="ai-card-error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-1.5 text-meta text-danger"
    >
      {message}
    </p>
  );
}

export function AiWarningLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 rounded-sm border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-meta text-warn">
      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
