import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd(), 'web/src/pages/ai-workbench');
const WIDGETS = join(process.cwd(), 'web/src/pages/monitor/widgets');

const NEW_FILES = [
  join(ROOT, 'plan-model.ts'),
  join(ROOT, 'use-run-plan.ts'),
  join(ROOT, 'plan-card.tsx'),
  join(ROOT, 'plan-step.tsx'),
  join(ROOT, 'plan-footer.tsx'),
  join(ROOT, 'plan-dialogs.tsx'),
  join(ROOT, 'plan-approve-dialog.tsx'),
  join(ROOT, 'proposal-tvbox-model.ts'),
  join(ROOT, 'proposal-tvbox-content.tsx'),
  join(ROOT, 'proposal-adopt-model.ts'),
  join(ROOT, 'proposal-adopt-content.tsx'),
  join(ROOT, 'output-adopt.test.tsx'),
  join(WIDGETS, 'use-monitor-widgets.ts'),
  join(WIDGETS, 'monitor-widgets.tsx'),
  join(WIDGETS, 'monitor-widget-card.tsx'),
];

describe('Phase 4 批 6 前端静态负面断言：注入与存储', () => {
  it('无原生 HTML 注入 / fetch( / 持久存储 / safe-markdown / window.open / document.cookie', () => {
    for (const file of NEW_FILES) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=/);
      expect(source, file).not.toMatch(/\bfetch\s*\(/);
      expect(source, file).not.toMatch(/localStorage|sessionStorage|indexedDB/);
      expect(source, file).not.toMatch(/safe-markdown|SafeMarkdown/);
      expect(source, file).not.toContain('window.open');
      expect(source, file).not.toContain('document.cookie');
    }
  });
});

describe('Phase 4 批 6 前端静态负面断言：查询红线与文案', () => {
  it('计划懒查询与确认红线：非进行中才启用、404 缓存、独立 180s 超时、retry:false、confirm 仅字面 true', () => {
    const source = readFileSync(join(ROOT, 'use-run-plan.ts'), 'utf8');
    expect(source).toContain("run.status !== 'running'");
    expect(source).toContain('staleTime: Infinity');
    expect(source).toContain('refetchOnMount: false');
    expect(source).toContain('retry: false');
    expect(source).toContain('runPlanApprove(runId, { confirm: true })');
    expect(source).toContain('error.status === 404');
    const api = readFileSync(join(process.cwd(), 'web/src/lib/api/ai-workbench.ts'), 'utf8');
    expect(api).toContain('PLAN_APPROVE_TIMEOUT_MS = 180_000');
    expect(api).toContain('runPlanApprove');
    expect(api).toContain('runPlanGet');
  });

  it('计划弹窗正文按裁决 4 使用「执行完成的步骤不会自动撤销」，不含「已执行」写法；文案不带「已」', () => {
    const model = readFileSync(join(ROOT, 'plan-model.ts'), 'utf8');
    expect(model).toContain('执行完成的步骤不会自动撤销');
    expect(model).not.toContain('已执行的步骤不会自动撤销');
    const workbench = readFileSync(join(ROOT, 'workbench-model.ts'), 'utf8');
    expect(workbench).toContain('计划停在某个步骤，请先处理该步骤或取消剩余步骤');
    const dialog = readFileSync(join(ROOT, 'plan-approve-dialog.tsx'), 'utf8');
    expect(dialog).toContain('将执行的步骤');
    expect(dialog).toContain('需二次确认');
    expect(dialog).toContain('确认执行');
    expect(dialog).not.toContain('已执行');
  });

  it('看板区与采用入口静态约束：无轮询 / 无写入口 / 草稿正文不经前端进卡片', () => {
    for (const file of [
      join(WIDGETS, 'use-monitor-widgets.ts'),
      join(WIDGETS, 'monitor-widgets.tsx'),
      join(WIDGETS, 'monitor-widget-card.tsx'),
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/refetchInterval\s*:/);
      expect(source).not.toMatch(/method:\s*['"](POST|PUT|PATCH|DELETE)['"]/);
    }
    const adopt = readFileSync(join(ROOT, 'proposal-adopt-content.tsx'), 'utf8');
    expect(adopt).not.toContain('after.');
    expect(adopt).toContain('原正文（经脱敏）');
    expect(adopt).toContain('草稿内容请在产出详情的「取证草稿」查看');
    const tvbox = readFileSync(join(ROOT, 'proposal-tvbox-content.tsx'), 'utf8');
    expect(tvbox).not.toContain('href=');
    expect(tvbox).not.toMatch(/<a\b/);
    expect(tvbox).toContain('接口地址');
    expect(tvbox).toContain('扩展预览');
    const output = readFileSync(join(ROOT, 'output-content-section.tsx'), 'utf8');
    expect(output).toContain('草稿超过 20000 字，无法直接采用；可导出后手动整理');
    expect(output).toContain('采用产出「');
    expect(output).toContain('的取证草稿为正文');
    expect(output).toContain('DRAFT_ADOPT_LIMIT = 20_000');
  });
});
