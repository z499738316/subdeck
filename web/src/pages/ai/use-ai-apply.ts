import { useNavigate } from 'react-router-dom';
import { saveMemoryDraft } from '@/lib/editor-draft';
import { toast } from '@/lib/toast';

/** 提案回填只写内存草稿并跳到编辑器，不调用任何写入接口。 */
export function useAiApply() {
  const navigate = useNavigate();
  return (resourceId?: number, content?: string) => {
    if (!resourceId || typeof content !== 'string' || !content.trim()) {
      toast.error('提案缺少资源 ID 或内容，无法回填');
      return;
    }
    saveMemoryDraft(resourceId, content, { autoApply: true });
    navigate(`/r/${resourceId}`);
    toast.success('已填入编辑器草稿，确认后保存');
  };
}
