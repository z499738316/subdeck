import * as React from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { formatJsonContent, supportsJsonFormat, validateContent } from '../editor-stats';
import { downloadText, filenameForResource } from '../editor-utils';
import { parseOpmlContent, validateOpmlDoc } from '../opml-content';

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
  React.useEffect(() => {
    setValidationMessage(null);
  }, [content]);

  const validate = () => {
    if (resource.kind === 'opml') {
      const parsed = parseOpmlContent(content);
      const issues = parsed.ok ? validateOpmlDoc(parsed.doc) : [parsed.error];
      if (issues.length) {
        setValidationMessage(issues[0]);
        toast.warn('OPML 校验未通过', issues[0]);
      } else {
        setValidationMessage('OPML 结构有效');
        toast.success('OPML 校验通过');
      }
      return;
    }
    const result = validateContent(resource, content);
    setValidationMessage(
      result.ok ? result.message || '内容格式有效' : result.message || '校验失败',
    );
    if (result.ok) toast.success(result.message || '内容格式有效');
    else toast.error('校验失败', result.message || '内容格式不正确');
  };

  const format = () => {
    if (!supportsJsonFormat(resource)) return;
    const result = formatJsonContent(content);
    if (result.ok && result.value) {
      setContent(result.value);
      toast.success('已格式化 JSON');
    } else {
      toast.error('无法格式化', result.message || 'JSON 解析失败');
    }
  };

  const importContent = (next: string) => {
    setContent(next);
    toast.success('已导入到编辑器', '内容尚未保存');
  };

  const download = () => {
    const ok = downloadText(filenameForResource(resource), content);
    if (ok) toast.success('已开始下载');
    else toast.error('浏览器不支持下载');
  };

  return { validationMessage, validate, format, importContent, download };
}
