import { lazy, Suspense } from 'react';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';

function CodeEditorFallback() {
  return (
    <ErrorState
      compact
      noRetry
      title="JSON 编辑器加载失败"
      message="编辑器组件暂时无法加载，设置页其他内容不受影响；刷新页面后重试。"
    />
  );
}

const CodeEditor = lazy(async () => {
  try {
    const module = await import('@/components/common/code-editor');
    return { default: module.CodeEditor };
  } catch {
    return { default: CodeEditorFallback };
  }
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
