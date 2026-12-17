import * as React from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { formatJsonContent, supportsJsonFormat, validateContent } from '../editor-stats';
import { opmlClearBlockMessage } from '../editor-save-errors';
import { downloadText, filenameForResource, opmlFilenameForResource } from '../editor-utils';
import { opmlToXml, parseOpmlContent, parseOpmlImport, validateOpmlDoc } from '../opml-content';

const OPML_MIME = 'application/xml';

function validateOpml(content: string, setMessage: (value: string) => void): void {
  const parsed = parseOpmlContent(content);
  const issues = parsed.ok ? validateOpmlDoc(parsed.doc) : [parsed.error];
  if (issues.length) {
    setMessage(issues[0]);
    toast.warn('OPML 校验未通过', issues[0]);
    return;
  }
  setMessage('OPML 结构有效');
  toast.success('OPML 校验通过');
}

function validateRegular(
  resource: ResourceView,
  content: string,
  setMessage: (value: string) => void,
): void {
  const result = validateContent(resource, content);
  setMessage(result.ok ? result.message || '内容格式有效' : result.message || '校验失败');
  if (result.ok) toast.success(result.message || '内容格式有效');
  else toast.error('校验失败', result.message || '内容格式不正确');
}

function formatAction(
  resource: ResourceView,
  content: string,
  setContent: (value: string) => void,
) {
  if (!supportsJsonFormat(resource)) return;
  const result = formatJsonContent(content);
  if (result.ok && result.value) {
    setContent(result.value);
    toast.success('已格式化 JSON');
  } else {
    toast.error('无法格式化', result.message || 'JSON 解析失败');
  }
}

function downloadOpml(resource: ResourceView, content: string): void {
  const parsed = parseOpmlContent(content);
  if (!parsed.ok) {
    toast.error('无法下载', 'OPML 内容无法解析，先修正或恢复版本');
    return;
  }
  const xml = opmlToXml(parsed.doc, { fallbackTitle: resource.name });
  const ok = downloadText(opmlFilenameForResource(resource), xml, OPML_MIME);
  if (ok) toast.success('开始下载');
  else toast.error('浏览器不支持下载');
}

function downloadRegular(resource: ResourceView, content: string): void {
  const ok = downloadText(filenameForResource(resource), content);
  if (ok) toast.success('已开始下载');
  else toast.error('浏览器不支持下载');
}

type ImportResult = { content: string; removed: number } | { errors: string[] };

function importOpml(next: string): ImportResult {
  const result = parseOpmlImport(next);
  if (!result.ok) return { errors: result.errors };
  return { content: result.content, removed: result.removed };
}

function importSuccessToast(removed: number): void {
  const dedupe = removed > 0 ? `；跳过 ${removed} 条重复 Feed，保留首次出现` : '';
  toast.success('导入完成', `内容尚未保存${dedupe}`);
}

interface HandlerDeps {
  resource: ResourceView;
  content: string;
  setContent: (value: string) => void;
  setValidationMessage: (value: string | null) => void;
  setImportErrors: (value: string[]) => void;
}

function buildContentHandlers({
  resource,
  content,
  setContent,
  setValidationMessage,
  setImportErrors,
}: HandlerDeps) {
  const validate = () => {
    const setMessage = (value: string) => setValidationMessage(value);
    if (resource.kind === 'opml') validateOpml(content, setMessage);
    else validateRegular(resource, content, setMessage);
  };
  const format = () => formatAction(resource, content, setContent);
  const reportImportError = (message: string) => {
    setImportErrors([message.trim() || '文件读取失败，请重试']);
  };
  const clearImportErrors = () => setImportErrors([]);
  const importContent = (next: string) => {
    if (resource.kind !== 'opml') {
      setContent(next);
      toast.success('已导入到编辑器', '内容尚未保存');
      return;
    }
    const result = importOpml(next);
    if ('errors' in result) {
      setImportErrors(result.errors);
      return;
    }
    // 与保存同口径：已有非空清单不能被空文件/空 XML 清空（空清单归一为空内容）。
    const clearBlock = opmlClearBlockMessage(resource.kind, resource.content, result.content);
    if (clearBlock) {
      setImportErrors([clearBlock]);
      return;
    }
    setImportErrors([]);
    setContent(result.content);
    importSuccessToast(result.removed);
  };
  const download = () => {
    if (resource.kind === 'opml') downloadOpml(resource, content);
    else downloadRegular(resource, content);
  };
  return { validate, format, importContent, reportImportError, clearImportErrors, download };
}

/** 内容工具：校验、JSON 格式化、导入与下载。 */
export function useEditorContentActions({
  resource,
  content,
  setContent,
}: {
  resource: ResourceView;
  content: string;
  setContent: (value: string) => void;
}) {
  const [validationMessage, setValidationMessage] = React.useState<string | null>(null);
  const [importErrors, setImportErrors] = React.useState<string[]>([]);
  React.useEffect(() => {
    setValidationMessage(null);
  }, [content]);
  React.useEffect(() => {
    setImportErrors([]);
  }, [content]);
  const handlers = buildContentHandlers({
    resource,
    content,
    setContent,
    setValidationMessage,
    setImportErrors,
  });
  return { validationMessage, importErrors, ...handlers };
}
