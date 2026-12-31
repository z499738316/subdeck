/**
 * 采用草稿提案内容区（Phase 4 批 6，02-ui §3.4）：
 * 计数行 +「原正文（经脱敏）」折叠纯文本 + 提示行；草稿正文与哈希不展示。
 */
import * as React from 'react';
import { ProposalFoldText } from './proposal-fold-text';
import { adoptCountsText, type AdoptDraftView } from './proposal-adopt-model';

export function ProposalAdoptContent({ view }: { view: AdoptDraftView }): React.ReactElement {
  return (
    <div className="space-y-1.5 break-words">
      <p className="text-meta text-text-soft" data-testid="proposal-adopt-counts">
        {adoptCountsText(view)}
      </p>
      <div className="space-y-0.5">
        <p className="text-meta text-muted">原正文（经脱敏）</p>
        <div className="font-mono text-code">
          {view.beforeMarkdown === '' ? (
            <span className="text-meta text-muted">（空）</span>
          ) : (
            <ProposalFoldText text={view.beforeMarkdown} />
          )}
        </div>
      </div>
      <p className="text-meta text-muted" data-testid="proposal-adopt-note">
        草稿内容请在产出详情的「取证草稿」查看
      </p>
    </div>
  );
}
