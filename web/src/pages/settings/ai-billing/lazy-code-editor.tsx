/*
 * 设置页旧路径兼容：共享懒加载编辑器已提升到 components/common/lazy-code-editor.tsx。
 * 保留本文件让既有 import 与测试 mock 路径不变；调用方显式传 language。
 */
export { LazyCodeEditor, type LazyCodeEditorProps } from '@/components/common/lazy-code-editor';
