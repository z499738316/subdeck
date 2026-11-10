import { lazy, Suspense } from 'react';
import { LoadingState } from '@/components/common/loading-state';

const CodeEditor = lazy(async () => {
  const module = await import('@/components/common/code-editor');
  return { default: module.CodeEditor };
});

export interface LazyCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  height?: number | string;
  ariaLabel?: string;
}

export function LazyCodeEditor(props: LazyCodeEditorProps) {
  return (
    <Suspense fallback={<LoadingState variant="line" label="正在加载 JSON 编辑器" />}>
      <CodeEditor language="json" {...props} />
    </Suspense>
  );
}
