export type AccessTargetType =
  'rules' | 'tvbox_json' | 'legado_book_source' | 'opml' | 'raw' | 'ai_model' | 'aggregate';

/** 接入向导契约：共享组件，服务页实现；资源/聚合卡只读引用。 */
export interface AccessWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetType: AccessTargetType;
  targetId: number | string;
  targetName: string;
  publicPath?: string;
}
