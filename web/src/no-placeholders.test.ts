import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * 静态守卫：R1 要求全量页面交付，不允许遗留占位页/空壳页面。
 * 只匹配显式占位标记，避免误伤合法的 `return null` 条件守卫。
 */
const sourceRoot = path.resolve(import.meta.dirname);
const scanRoots = [path.join(sourceRoot, 'pages'), path.join(sourceRoot, 'components')];

const PLACEHOLDER_PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: 'UnderConstruction 组件', pattern: /\bUnderConstruction\b/ },
  { name: 'under-construction 标记', pattern: /under-construction/i },
  { name: 'PlaceholderPage 组件', pattern: /\bPlaceholderPage\b/ },
  { name: 'TODO: implement 占位', pattern: /\bTODO:\s*implement\b/i },
  { name: '占位页文案', pattern: /占位页|coming soon|敬请期待/i },
];

function listSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

const files = scanRoots.flatMap(listSourceFiles);

describe('页面与组件无占位实现', () => {
  it('扫描到页面/组件源码', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('不存在占位组件或占位标记', () => {
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const { name, pattern } of PLACEHOLDER_PATTERNS) {
        if (pattern.test(text)) hits.push(`${path.relative(sourceRoot, file)} → ${name}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
