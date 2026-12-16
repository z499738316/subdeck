import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import type { CodeEditorProps } from './code-editor';
import { LazyErrorPanel, LazyLoadBoundary, useRetryableLazy } from './lazy-boundary';

/*
 * 共享编辑器懒加载包装：CodeMirror 基础包只在编辑器真实渲染时按需 import；
 * 语言包继续由 code-editor-setup 动态加载。旧设置页路径 re-export 本文件保持兼容。
 */
const loadCodeEditor = () =>
  import('./code-editor').then((module) => ({ default: module.CodeEditor }));

const SKELETON_LINES = ['w-2/5', 'w-3/4', 'w-1/2', 'w-4/5', 'w-1/3'];
const DEFAULT_HEIGHT = 320;

export type LazyCodeEditorProps = CodeEditorProps;

function editorStyle(height: number | string | undefined): CSSProperties {
  const value = height ?? DEFAULT_HEIGHT;
  return { height: typeof value === 'number' ? `${value}px` : value };
}

export function CodeEditorLoading({
  height,
  className,
}: {
  height?: number | string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'sd-code-editor overflow-hidden rounded-sm border border-border-control bg-code-bg',
        className,
      )}
      style={editorStyle(height)}
      data-testid="code-editor-loading"
    >
      <div
        role="status"
        aria-busy="true"
        aria-label="正在加载编辑器"
        className="flex h-full flex-col gap-2 overflow-hidden px-3 py-2.5"
      >
        <span className="sr-only">正在加载编辑器</span>
        {SKELETON_LINES.map((width) => (
          <span
            key={width}
            aria-hidden
            className={cn('sd-skeleton block h-3 rounded-xs bg-surface-active', width)}
          />
        ))}
      </div>
    </div>
  );
}

function CodeEditorError({
  height,
  className,
  onRetry,
}: {
  height?: number | string;
  className?: string;
  onRetry: () => void;
}) {
  return (
    <div
      className={cn(
        'sd-code-editor overflow-hidden rounded-sm border border-border-control bg-code-bg',
        className,
      )}
      style={editorStyle(height)}
      data-testid="code-editor-error"
    >
      <LazyErrorPanel
        title="编辑器加载失败"
        message="编辑器暂时无法加载，其他内容不受影响。"
        onRetry={onRetry}
        testId="code-editor-load-error"
      />
    </div>
  );
}

export function LazyCodeEditor(props: LazyCodeEditorProps) {
  const { height = DEFAULT_HEIGHT, className, ...rest } = props;
  const { Component, attempt, retry } = useRetryableLazy(loadCodeEditor);
  return (
    <LazyLoadBoundary
      key={attempt}
      loading={<CodeEditorLoading height={height} className={className} />}
      errorFallback={<CodeEditorError height={height} className={className} onRetry={retry} />}
    >
      <Component height={height} className={className} {...rest} />
    </LazyLoadBoundary>
  );
}
