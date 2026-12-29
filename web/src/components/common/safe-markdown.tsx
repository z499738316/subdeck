/**
 * SafeMarkdown：助手正文安全渲染（批次 4，威胁 T17-01..T17-05，硬约束 M-R1–M-R10）。
 *
 * 选型登记（01 N2 / 裁决 3）：**自研最小子集**，不引入第三方 Markdown 库。理由：
 * 1. M-R1 只产元素不产串：解析为纯函数直接产出 React 元素，全链无 HTML 字符串；
 * 2. M-R2 不解析原始 HTML：无 raw/sanitize 类插件路线，零清洗面；
 * 3. M-R3 标记可见保留：解析器不识别 HTML 写法，天然以可见文本保留（第三方库
 *    默认丢弃 raw 节点，需额外适配）；
 * 4. M-R4 协议白名单：URL 用 WHATWG URL 构造器解析协议，仅放行 http/https，
 *    相对与协议相对地址一并降级（取舍 1），非正则黑名单；
 * 5. M-R5 属性只出自代码：链接仅 href/target/rel/title；
 * 6. M-R6 节点白名单：标题（映射加粗段落，不占标题层级）、列表、强调、行内代码、
 *    代码块、表格、链接；图片语法以可见文本保留；无数学/MDX/脚注/高亮插件；
 * 7. M-R7 资源有界：输入 20k 字符、表格 12 列、嵌套 4 层，超限整段降级纯文本；
 *    行内解析为索引推进，无灾难性回溯；
 * 8. M-R8 零依赖：无供应链面，无传递依赖与安装脚本；
 * 9. M-R9 机器锁定：web/src/hardening.test.ts 静态断言全仓原生 HTML 注入 0 命中、
 *    渲染器对清洗类插件 0 引用；
 * 10. M-R10 自研同红线：逐行状态机 + 行内索引分词，非单一巨型正则。
 *
 * 唯一调用点：助手正文与输出中块（timeline-messages）；其余内容一律文本节点（T17-05）。
 * 实现拆分在同目录 safe-markdown/ 下：link（协议白名单）、inline（行内分词）、
 * blocks（块级状态机）、table（表格块）；本文件只保留对外出口，导出签名不变。
 */
import * as React from 'react';
import { cn } from '@/lib/utils';
import { renderMarkdownBlocks } from './safe-markdown/blocks';

export { safeHref } from './safe-markdown/link';
export { renderMarkdownBlocks, renderMarkdownResult } from './safe-markdown/blocks';
export type { MarkdownRenderResult } from './safe-markdown/blocks';
export { MAX_INPUT_CHARS, MAX_LINE_CHARS } from './safe-markdown/blocks';

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/** 唯一安全渲染出口：只产 React 元素，无 HTML 字符串、无原生注入（M-R1/M-R2）。 */
export function SafeMarkdown({ content, className }: SafeMarkdownProps): React.ReactElement {
  const blocks = React.useMemo(() => renderMarkdownBlocks(content), [content]);
  return <div className={cn('space-y-2 text-body text-text', className)}>{blocks}</div>;
}
