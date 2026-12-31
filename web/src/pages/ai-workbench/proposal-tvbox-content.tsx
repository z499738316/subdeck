/**
 * TVBox 批量提案内容区（Phase 4 批 6，02-ui §3.3）：
 * 合并 / 删除结构成立时专用渲染；全部内容为 React 文本节点（地址不可点、不走 Markdown 渲染）；
 * 块首批 8 个、每次 +20；结构不符回退通用渲染（由 ProposalContent 分派）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { TruncationNote } from '@/components/common/truncation-note';
import {
  TVBOX_BLOCK_PAGE,
  TVBOX_BLOCK_STEP,
  tvboxBlocks,
  tvboxMergeCountsText,
  tvboxRemoveCountsText,
  type TvboxBlock,
  type TvboxMergeView,
  type TvboxRemoveView,
  type TvboxView,
} from './proposal-tvbox-model';

function SiteBlockLines({
  name,
  alias,
  siteType,
  api,
  extPreview,
  extChars,
}: {
  name: string;
  alias: string;
  siteType: number | null;
  api: string;
  extPreview?: string;
  extChars?: number;
}): React.ReactElement {
  const meta = [
    alias === '' ? null : `站点标识 ${alias}`,
    siteType === null ? null : `站点类型 ${siteType}`,
  ]
    .filter((item): item is string => item !== null)
    .join(' · ');
  const ext = extPreview ?? '';
  const chars = extChars ?? 0;
  return (
    <>
      <div className="break-words text-text">{name}</div>
      {meta !== '' ? <div className="font-mono break-words">{meta}</div> : null}
      <div className="font-mono break-all">接口地址 {api}</div>
      {ext !== '' ? (
        <div className="font-mono break-all">
          扩展预览 {ext}
          {chars > 0 ? ` · 扩展 ${chars} 字` : ''}
        </div>
      ) : null}
    </>
  );
}

function BlockLines({ block }: { block: TvboxBlock }): React.ReactElement {
  if (block.type === 'site') {
    return (
      <SiteBlockLines
        name={block.site.name}
        alias={block.site.alias}
        siteType={block.site.siteType}
        api={block.site.api}
        extPreview={block.site.extPreview}
        extChars={block.site.extChars}
      />
    );
  }
  if (block.type === 'live') {
    return (
      <>
        <div className="break-words text-text">{block.live.name}</div>
        <div className="font-mono break-all">直播地址 {block.live.link}</div>
      </>
    );
  }
  if (block.type === 'skipped') {
    return (
      <div className="break-words">
        {block.item.name} · {block.item.reason}
      </div>
    );
  }
  if (block.type === 'duplicate') {
    return (
      <div className="break-words">
        {block.item.name} · 站点标识 {block.item.alias}
      </div>
    );
  }
  return (
    <SiteBlockLines
      name={block.site.name}
      alias={block.site.alias}
      siteType={block.site.siteType}
      api={block.site.api}
    />
  );
}

/** 弹窗清单用：完整渲染全部块（不折叠，由容器 max-h 40dvh 内滚）。 */
export function TvboxBlockList({
  view,
  ariaLabel,
}: {
  view: TvboxView;
  ariaLabel: string;
}): React.ReactElement {
  const blocks = tvboxBlocks(view).filter((block) =>
    view.type === 'merge'
      ? block.type === 'site' || block.type === 'live'
      : block.type === 'removed',
  );
  return (
    <ul
      aria-label={ariaLabel}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 弹窗完整清单 max-h 40dvh 内滚，键盘用户须可聚焦后用方向键滚动（02-ui §3.3）。
      tabIndex={0}
      className="max-h-[40dvh] space-y-2 overflow-y-auto rounded-sm border border-border-soft p-2"
      data-testid="proposal-tvbox-confirm-list"
    >
      {blocks.map((block, index) => (
        <li key={index} className="space-y-0.5 text-meta break-words">
          <BlockLines block={block} />
        </li>
      ))}
    </ul>
  );
}

interface Section {
  key: string;
  heading: string;
  blocks: TvboxBlock[];
}

function mergeSections(view: TvboxMergeView): Section[] {
  const sections: Section[] = [];
  if (view.addedSites.length > 0) {
    sections.push({
      key: 'sites',
      heading: `新增站点 ${view.addedSites.length}`,
      blocks: view.addedSites.map((site) => ({ type: 'site', site })),
    });
  }
  if (view.addedLives.length > 0) {
    sections.push({
      key: 'lives',
      heading: `新增直播源 ${view.addedLives.length}`,
      blocks: view.addedLives.map((live) => ({ type: 'live', live })),
    });
  }
  const skippedSites = view.skippedSites ?? 0;
  const skippedLives = view.skippedLives ?? 0;
  if (view.skippedItems.length > 0 || skippedSites > 0 || skippedLives > 0) {
    sections.push({
      key: 'skipped',
      heading: `跳过重复站点 ${skippedSites} · 跳过重复直播源 ${skippedLives}`,
      blocks: view.skippedItems.map((item) => ({ type: 'skipped', item })),
    });
  }
  return sections;
}

function removeSections(view: TvboxRemoveView): Section[] {
  const sections: Section[] = [];
  if (view.duplicateNames.length > 0) {
    sections.push({
      key: 'duplicates',
      heading: `重名站点（${view.duplicateNames.length} 行）`,
      blocks: view.duplicateNames.map((item) => ({ type: 'duplicate', item })),
    });
  }
  if (view.removedSites.length > 0) {
    sections.push({
      key: 'removed',
      heading: `将删除 ${view.removedSites.length} 个站点`,
      blocks: view.removedSites.map((site) => ({ type: 'removed', site })),
    });
  }
  return sections;
}

function SectionsBody({ sections }: { sections: Section[] }): React.ReactElement {
  const [visible, setVisible] = React.useState(TVBOX_BLOCK_PAGE);
  const listId = React.useId();
  const total = sections.reduce((sum, section) => sum + section.blocks.length, 0);
  let offset = 0;
  const rows: Array<{ key: string; node: React.ReactElement }> = [];
  for (const section of sections) {
    const start = offset;
    offset += section.blocks.length;
    rows.push({
      key: `h-${section.key}`,
      node: (
        <h4 key={`h-${section.key}`} className="text-meta text-muted">
          {section.heading}
        </h4>
      ),
    });
    section.blocks.forEach((block, index) => {
      if (start + index >= visible) return;
      rows.push({
        key: `${section.key}-${start + index}`,
        node: (
          <div
            key={`${section.key}-${start + index}`}
            data-testid="proposal-tvbox-item"
            className="space-y-0.5 text-meta break-words"
          >
            <BlockLines block={block} />
          </div>
        ),
      });
    });
  }
  const remaining = Math.max(0, total - visible);
  return (
    <div className="space-y-1.5">
      <div id={listId} className="space-y-1.5">
        {rows.map((row) => row.node)}
      </div>
      {remaining > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={false}
          aria-controls={listId}
          data-testid="proposal-tvbox-more"
          onClick={() => setVisible((value) => value + TVBOX_BLOCK_STEP)}
        >
          显示其余 {remaining} 行
        </Button>
      ) : null}
    </div>
  );
}

export function ProposalTvboxContent({ view }: { view: TvboxView }): React.ReactElement {
  if (view.type === 'merge') {
    return (
      <div className="space-y-1.5 break-words">
        <p className="text-meta text-text-soft" data-testid="proposal-tvbox-counts">
          {tvboxMergeCountsText(view)}
        </p>
        <SectionsBody sections={mergeSections(view)} />
      </div>
    );
  }
  return (
    <div className="space-y-1.5 break-words">
      <p className="text-meta text-text-soft" data-testid="proposal-tvbox-counts">
        {tvboxRemoveCountsText(view)}
      </p>
      {view.nameOnly ? (
        <div>
          <TruncationNote testId="proposal-tvbox-warn">
            只按名称匹配，重名站点会同时删除
          </TruncationNote>
        </div>
      ) : null}
      <SectionsBody sections={removeSections(view)} />
    </div>
  );
}
