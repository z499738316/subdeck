/**
 * 前端硬化静态断言（批次 4，T22-02 / M-R9 / T22-05 / T17-05）：
 * 原生 HTML 注入与动态执行全仓 0 命中（web/src 非测试文件）；清洗类插件 0 引用；
 * 工作台新目录无浏览器持久存储；SafeMarkdown 只有一个调用点。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

const WEB_SRC = import.meta.dirname;
/** 分布式常量守卫：递归收集 web/src 下非测试源文件。 */
function walk(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, into);
      continue;
    }
    if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.includes('.test.')
    ) {
      into.push(full);
    }
  }
  return into;
}

const files = walk(WEB_SRC);
const rel = (file: string): string => posix.relative(WEB_SRC, file);

describe('仓库级原生 HTML 注入锁定（T22-02 / M-R9）', () => {
  const injectionPattern =
    /dangerouslySetInnerHTML|insertAdjacentHTML|outerHTML|innerHTML|document\.write|eval\(|new Function\(/;
  it('web/src 非测试文件 0 命中', () => {
    const hits = files.filter((file) => injectionPattern.test(readFileSync(file, 'utf8')));
    expect(hits.map(rel)).toEqual([]);
  });
  it('清洗类插件 0 引用（M-R2：无 raw/sanitize 路线）', () => {
    const sanitizePattern =
      /rehype-raw|rehype-sanitize|dompurify|sanitize-html|hast-util-to-html|renderToStaticMarkup|renderToString/;
    const hits = files.filter((file) => sanitizePattern.test(readFileSync(file, 'utf8')));
    expect(hits.map(rel)).toEqual([]);
  });
});

/** 渲染器导入匹配（m2）：覆盖静态 import / export from、动态 import（空白 / 注释）、子路径与扩展名；不误伤 safe-markdown-helpers 与注释文字。 */
const SAFE_MARKDOWN_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?|\bimport\s+)['"]([^'"]*?)\/?safe-markdown(?:\.(?:tsx?|jsx?))?(?:\/[^'"]*)?['"]/;

describe('渲染器调用点唯一（T17-05）', () => {
  it('m2 自证：旧正则漏动态 import；新正则命中静态 / 导出 / 动态 / 注释 / 扩展名，不误伤相似名', () => {
    // 旧正则（修复前）：只认静态 from — 动态样本红灯（先红后绿记录见 03）。
    const legacy = /from ['"].*safe-markdown(\/[^'"]*)?['"]/;
    const hits = [
      "import { ModelText } from '@/components/common/safe-markdown/blocks';",
      "export { a } from './safe-markdown';",
      "const m = await import('@/components/common/safe-markdown/blocks');",
      "const m = await import( './safe-markdown/link' );",
      "const m = await import(/* webpackChunkName: x */ '@/components/common/safe-markdown');",
      "import x from '../safe-markdown.tsx';",
      "import '../safe-markdown';",
    ];
    const misses = [
      "import x from './safe-markdown-helpers';",
      "import { foo } from './other';",
      '// safe-markdown usage comment',
      "const s = 'safe-markdown';",
    ];
    for (const sample of hits) expect(SAFE_MARKDOWN_IMPORT.test(sample), sample).toBe(true);
    for (const sample of misses) expect(SAFE_MARKDOWN_IMPORT.test(sample), sample).toBe(false);
    expect(legacy.test(hits[2])).toBe(false);
    expect(legacy.test(hits[3])).toBe(false);
    expect(legacy.test(hits[4])).toBe(false);
  });

  it('SafeMarkdown 只在助手正文组件引用（含子路径收紧；渲染器自身除外）', () => {
    const callers = files.filter(
      (file) =>
        rel(file) !== posix.join('components', 'common', 'safe-markdown.tsx') &&
        SAFE_MARKDOWN_IMPORT.test(readFileSync(file, 'utf8')),
    );
    expect(callers.map(rel)).toEqual(['pages/ai-workbench/timeline-messages.tsx']);
  });
  it('渲染组件不出现在浏览器持久存储调用里（T22-05）', () => {
    const targets = files.filter((file) => {
      const text = rel(file);
      return (
        text.startsWith('pages/ai-workbench/') ||
        text.startsWith('pages/settings/ai-workbench/') ||
        text === posix.join('components/common', 'safe-markdown.tsx') ||
        text === posix.join('lib/api', 'event-stream.ts')
      );
    });
    const storagePattern = /localStorage|sessionStorage|indexedDB|persistQueryClient/;
    const hits = targets.filter((file) => storagePattern.test(readFileSync(file, 'utf8')));
    expect(hits.map(rel)).toEqual([]);
  });
});

describe('事件流客户端边界（T19-05）', () => {
  it('同源凭据、拒绝重定向、401 走受控入口、不用原生事件源', () => {
    const text = readFileSync(join(WEB_SRC, 'lib/api/event-stream.ts'), 'utf8');
    expect(text).toContain("credentials: 'same-origin'");
    expect(text).toContain("redirect: 'error'");
    expect(text).toContain('triggerUnauthorizedHandler');
    expect(text.includes('new EventSource(')).toBe(false);
  });
});
