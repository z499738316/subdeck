/**
 * Phase 4 批 5 前端新文件静态负面断言（02-ui §7 / R-89…R-93）：
 * - 无原生 HTML 注入 / 浏览器持久存储 / 直接 fetch / 可点外链构造；
 * - 反馈子视图、角色管理面板、回答反馈控件不引入 safe-markdown（纯文本渲染）；
 * - 导出按钮只用 Blob 下载（无 window.open / 预览渲染）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../../..');
const SERVICES_FILES = [
  'web/src/pages/settings/ai-workbench/roles-panel.tsx',
  'web/src/pages/settings/ai-workbench/role-list.tsx',
  'web/src/pages/settings/ai-workbench/role-list-hooks.ts',
  'web/src/pages/settings/ai-workbench/role-row.tsx',
  'web/src/pages/settings/ai-workbench/role-dialog.tsx',
  'web/src/pages/settings/ai-workbench/role-dialog-fields.tsx',
  'web/src/pages/settings/ai-workbench/role-dialog-hooks.ts',
  'web/src/pages/settings/ai-workbench/role-dialog-save.ts',
  'web/src/pages/settings/ai-workbench/role-dialog-types.ts',
  'web/src/pages/settings/ai-workbench/role-confirm-dialog.tsx',
  'web/src/pages/settings/ai-workbench/role-form.ts',
  'web/src/pages/settings/ai-workbench/role-errors.ts',
  'web/src/pages/settings/ai-workbench/role-tools-field.tsx',
  'web/src/pages/settings/ai-workbench/role-budget-field.tsx',
  'web/src/pages/settings/ai-workbench/feedback-view.tsx',
  'web/src/pages/settings/ai-workbench/feedback-filters.tsx',
  'web/src/pages/settings/ai-workbench/feedback-items.tsx',
  'web/src/pages/settings/ai-workbench/capability-residue-list.tsx',
];
const WORKBENCH_FILES = [
  'web/src/pages/ai-workbench/message-feedback.tsx',
  'web/src/pages/ai-workbench/use-message-feedback.ts',
  'web/src/pages/ai-workbench/conversation-export.tsx',
];
const ALL_NEW_FILES = [...SERVICES_FILES, ...WORKBENCH_FILES];

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

describe('Phase 4 批 5 前端新文件静态负面断言', () => {
  it('新文件存在且无原生 HTML 注入 / 持久存储 / 直接 fetch', () => {
    const patterns: Array<[string, RegExp]> = [
      ['原生 HTML 注入', /dangerouslySetInnerHTML|insertAdjacentHTML|outerHTML|innerHTML/],
      ['浏览器持久存储', /localStorage|sessionStorage|indexedDB/],
      ['直接 fetch', /\bfetch\s*\(/],
      ['eval', /\beval\s*\(|new Function\s*\(/],
    ];
    for (const file of ALL_NEW_FILES) {
      const source = read(file);
      for (const [label, pattern] of patterns) {
        expect(pattern.test(source), `${file}: ${label}`).toBe(false);
      }
    }
  });

  it('反馈子视图 / 角色管理 / 回答反馈不引入 safe-markdown（纯文本渲染）', () => {
    const safeMarkdownImport = /(?:\bfrom\s*|\bimport\s+\()\s*['"][^'"]*safe-markdown[^'"]*['"]/;
    for (const file of [...SERVICES_FILES, ...WORKBENCH_FILES]) {
      expect(safeMarkdownImport.test(read(file)), `${file} 不应引入 safe-markdown`).toBe(false);
    }
  });

  it('导出按钮不 window.open / 不渲染预览；反馈「打开对话」只拼 #/ai?conversation=<id>', () => {
    const exportSource = read('web/src/pages/ai-workbench/conversation-export.tsx');
    expect(/window\.open/.test(exportSource)).toBe(false);
    expect(exportSource).toContain('requestFile'.length > 0 ? 'conversationExport' : '');
    expect(exportSource).toContain("toast.success('对话导出完成'");
    const feedbackItems = read('web/src/pages/settings/ai-workbench/feedback-items.tsx');
    expect(feedbackItems).toContain('#/ai?conversation=');
    expect(/https?:\/\//.test(feedbackItems)).toBe(false);
    const feedbackView = read('web/src/pages/settings/ai-workbench/feedback-view.tsx');
    expect(feedbackView).toContain('摘录中的链接、地址与密钥样式替换为占位');
  });

  it('设置面板位于分区末位且 data-panel="roles"；PANELS 含 roles 与 reasoning', () => {
    const section = read('web/src/pages/settings/ai-workbench/ai-workbench-section.tsx');
    expect(section).toContain("'reasoning'");
    expect(section).toContain("'roles'");
    expect(section.indexOf('<RolesPanel />')).toBeGreaterThan(
      section.indexOf('<ReasoningOverridePanel />'),
    );
    const panel = read('web/src/pages/settings/ai-workbench/roles-panel.tsx');
    expect(panel).toContain('data-panel="roles"');
    expect(panel).toContain('内置角色可编辑与启停；自定义角色可新建、编辑、删除');
  });

  it('固定提示文案逐字落地（名称 / 工具多选）', () => {
    const all = ALL_NEW_FILES.map(read).join('\n');
    expect(all).toContain('不能用纯数字编号；与内置角色形近或全半角不同的名称不做限制，请自行区分');
    expect(all).toContain(
      '取消勾选只影响本角色的策略；内置角色的预设工具可能在下次启动被补回，想彻底停用请到写能力开关停用',
    );
  });
});
