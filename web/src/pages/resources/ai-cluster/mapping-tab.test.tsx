import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { AiModelRowValues } from '../ai-model/schema';
import { MappingTab } from './mapping-tab';
import {
  addMappingRow,
  moveMappingRow,
  removeMappingRow,
  setMappingOriginal,
} from './mapping-table';
import type { ClusterEditor } from './use-cluster-editor';

function row(
  model: string,
  mappings: string[],
  partial: Partial<AiModelRowValues> = {},
): AiModelRowValues {
  return {
    model,
    mappings,
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    ...partial,
  } as AiModelRowValues;
}

/** 用真实扁平表纯函数驱动的最小编辑器：验证组件接线与交互，不依赖 RHF。 */
function Harness({
  initial,
  onTab,
}: {
  initial: AiModelRowValues[];
  onTab?: (tab: string) => void;
}) {
  const [models, setModels] = useState(initial);
  const [query, setQuery] = useState('');
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const commit = (next: AiModelRowValues[]) => {
    modelsRef.current = next;
    setModels(next);
  };
  const editor = {
    values: { models, modelType: 'chat' },
    rows: [],
    resourceType: 'chat',
    saving: false,
    mappingQuery: query,
    setMappingQuery: setQuery,
    clearMappingQuery: () => setQuery(''),
    setTab: (tab: string) => onTab?.(tab),
    setMappingValue: (modelIndex: number, mappingIndex: number, value: string) =>
      commit(setMappingOriginal(modelsRef.current, modelIndex, mappingIndex, value)),
    addMapping: (modelIndex: number) => commit(addMappingRow(modelsRef.current, modelIndex)),
    removeMapping: (modelIndex: number, mappingIndex: number) =>
      commit(removeMappingRow(modelsRef.current, modelIndex, mappingIndex)),
    moveMapping: (modelIndex: number, mappingIndex: number, target: number) =>
      commit(
        moveMappingRow(modelsRef.current, modelIndex, mappingIndex, target) ?? modelsRef.current,
      ),
    form: {
      getValues: () => modelsRef.current,
      setValue: () => {},
      formState: { errors: {} },
    },
  } as unknown as ClusterEditor;
  return <MappingTab editor={editor} />;
}

describe('MappingTab · 表格结构', () => {
  it('恰两列、caption sr-only、行坐标与替换选项消歧', () => {
    render(
      <Harness
        initial={[
          row('glm-5', ['glm-5', 'glm-5-latest']),
          row('bge-m3', ['bge-m3'], { type: 'embedding' }),
          row('glm-5', ['glm-5-dup'], { type: 'embedding', enabled: false }),
        ]}
      />,
    );
    const table = screen.getByTestId('mapping-table');
    expect(screen.getByRole('table')).toBe(table);
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      '原始模型',
      '替换模型',
    ]);
    const caption = table.querySelector('caption')!;
    expect(caption).toHaveClass('sr-only');
    expect(caption.textContent).toContain('模型映射');
    expect(screen.getByTestId('mapping-tab')).toHaveTextContent('4 个映射 · 3 个模型');

    expect(screen.getByTestId('mapping-row-3')).toHaveAttribute('data-model-index', '2');
    expect(screen.getByTestId('mapping-row-3')).toHaveAttribute('data-mapping-index', '0');
    expect(screen.getByTestId('mapping-original-0')).toHaveValue('glm-5');
    expect(screen.getByTestId('mapping-original-0')).toHaveAttribute(
      'aria-label',
      '第 1 行原始模型',
    );

    const select = screen.getByTestId('mapping-replacement-0') as HTMLSelectElement;
    expect(select.value).toBe('0');
    expect(select).toHaveAttribute('aria-label', '第 1 行替换模型');
    const options = [...select.options].map((option) => option.textContent);
    expect(options).toContain('glm-5 · 对话 · 模型 1');
    expect(options).toContain('glm-5 · 向量 · 模型 3（已停用）');
    expect(options).toContain('bge-m3 · 向量');
  });

  it('390 结构：thead 视觉隐藏、行/单元格堆叠、删除 40×40', () => {
    render(<Harness initial={[row('glm-5', ['glm-5', 'alias'])]} />);
    const table = screen.getByTestId('mapping-table');
    expect(table.className).toContain('table-fixed');
    expect(table.className).toContain('w-full');
    expect(table.querySelector('thead')!.className).toContain('max-md:sr-only');
    expect(table.querySelector('tbody')!.className).toContain('max-md:block');
    const tr = screen.getByTestId('mapping-row-0');
    expect(tr.className).toContain('max-md:block');
    for (const cell of [...tr.children]) {
      expect((cell as HTMLElement).className).toContain('max-md:block');
    }
    expect(screen.getByTestId('mapping-remove-0').className).toContain('size-10');
  });
});

describe('MappingTab · 行内编辑与移动', () => {
  it('行内编辑原始模型即时写表单；重复行内错误 + 建议名', () => {
    render(<Harness initial={[row('up-a', ['dup']), row('up-b', ['dup'])]} />);
    const second = screen.getByTestId('mapping-original-1');
    expect(second).toHaveAttribute('aria-invalid', 'true');
    expect(second).toHaveAttribute('aria-describedby', 'mapping-error-1');
    expect(screen.getByTestId('mapping-error-1')).toHaveTextContent('与模型 1 的原始模型重复');
    expect(screen.getByTestId('mapping-error-1')).toHaveClass('flex');
    expect(screen.getByTestId('mapping-suggest-1')).toHaveTextContent('使用 up-b');

    fireEvent.click(screen.getByTestId('mapping-suggest-1'));
    expect(screen.getByTestId('mapping-original-1')).toHaveValue('up-b');
    expect(screen.queryByTestId('mapping-error-1')).toBeNull();

    fireEvent.change(screen.getByTestId('mapping-original-0'), {
      target: { value: 'up-a-new' },
    });
    expect(screen.getByTestId('mapping-original-0')).toHaveValue('up-a-new');
  });

  it('替换变化移动映射到最后保护；源行最后 1 个禁用选择与删除', () => {
    render(<Harness initial={[row('a-model', ['a', 'b']), row('b-model', ['c'])]} />);
    const select = screen.getByTestId('mapping-replacement-1') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: '1' } });

    const moved = screen.getByDisplayValue('b').closest('tr')!;
    expect(moved).toHaveAttribute('data-model-index', '1');
    const sourceRow = screen.getByDisplayValue('a').closest('tr')!;
    const sourceSelect = within(sourceRow).getByRole('combobox') as HTMLSelectElement;
    expect(sourceSelect.disabled).toBe(true);
    expect(sourceSelect).toHaveAttribute('title', '该模型至少保留 1 个对外名。');
    const remove = within(sourceRow).getByRole('button', { name: '删除原始模型 a' });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('title', '该模型至少保留 1 个对外名。');
    expect(within(sourceRow).getByText('该模型至少保留 1 个对外名。')).toHaveClass('sr-only');
  });

  it('目标已有同名原始模型时拒绝移动并保持原样', () => {
    render(<Harness initial={[row('a-model', ['a', 'dup']), row('b-model', ['dup'])]} />);
    const select = screen.getByTestId('mapping-replacement-1') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '1' } });
    expect(screen.getByTestId('mapping-move-error-1')).toHaveTextContent(
      '替换模型已有同名原始模型「dup」，未移动。',
    );
    expect(screen.getByTestId('mapping-row-1')).toHaveAttribute('data-model-index', '0');
    expect((screen.getByTestId('mapping-replacement-1') as HTMLSelectElement).value).toBe('0');
  });
});

describe('MappingTab · 添加', () => {
  it('默认建议名；添加后清搜索并聚焦新行；表单回到下一个可用名', () => {
    render(<Harness initial={[row('glm-5', ['glm-5'])]} />);
    const addOriginal = screen.getByTestId('mapping-add-original');
    expect(addOriginal).toHaveValue('glm-5-2');
    expect(screen.getByTestId('mapping-add-replacement')).toHaveValue('0');
    expect(screen.getByTestId('mapping-add-submit')).toBeEnabled();

    fireEvent.change(screen.getByTestId('mapping-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('mapping-filter-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mapping-add-submit'));

    expect(screen.getByTestId('mapping-search')).toHaveValue('');
    expect(screen.getAllByTestId(/^mapping-row-/)).toHaveLength(2);
    expect(screen.getByTestId('mapping-original-1')).toHaveValue('glm-5-2');
    expect(screen.getByTestId('mapping-add-original')).toHaveValue('glm-5-3');
  });

  it('空/重复/超长/控制字符行内错误；建议名可一键使用', () => {
    render(<Harness initial={[row('glm-5', ['glm-5'])]} />);
    const input = screen.getByTestId('mapping-add-original');
    const submit = screen.getByTestId('mapping-add-submit');

    fireEvent.change(input, { target: { value: 'glm-5' } });
    expect(screen.getByTestId('mapping-add-error')).toHaveTextContent('与第 1 行重复');
    expect(submit).toBeDisabled();
    expect(screen.getByTestId('mapping-add-suggest')).toHaveTextContent('使用 glm-5-2');
    fireEvent.click(screen.getByTestId('mapping-add-suggest'));
    expect(input).toHaveValue('glm-5-2');
    expect(screen.queryByTestId('mapping-add-error')).toBeNull();
    expect(submit).toBeEnabled();

    fireEvent.change(input, { target: { value: '  ' } });
    expect(screen.getByTestId('mapping-add-error')).toHaveTextContent('原始模型不能为空');
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: 'x'.repeat(201) } });
    expect(screen.getByTestId('mapping-add-error')).toHaveTextContent('原始模型不能超过 200 字');
    expect(screen.queryByTestId('mapping-add-suggest')).toBeNull();

    fireEvent.change(input, { target: { value: 'bad\u0001name' } });
    expect(screen.getByTestId('mapping-add-error')).toHaveTextContent(
      '原始模型不能包含换行或控制字符',
    );
    expect(submit).toBeDisabled();
  });
});

describe('MappingTab · 搜索', () => {
  it('搜索覆盖原始与替换模型名，显示计数并支持清除', () => {
    render(
      <Harness
        initial={[row('glm-5', ['alias']), row('bge-m3', ['bge-m3'], { type: 'embedding' })]}
      />,
    );
    const search = screen.getByTestId('mapping-search');
    fireEvent.change(search, { target: { value: 'glm-5' } });
    expect(screen.getByTestId('mapping-count')).toHaveTextContent('显示 1 / 2 个映射');
    expect(screen.getByTestId('mapping-row-0')).toBeInTheDocument();
    expect(screen.queryByTestId('mapping-row-1')).toBeNull();

    fireEvent.change(search, { target: { value: 'bge' } });
    expect(screen.getByTestId('mapping-count')).toHaveTextContent('显示 1 / 2 个映射');
    expect(screen.queryByTestId('mapping-row-0')).toBeNull();
    expect(screen.getByTestId('mapping-row-1')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByTestId('mapping-filter-empty')).toHaveTextContent('没有匹配的映射');
    expect(screen.queryByTestId('mapping-table')).toBeNull();
    fireEvent.click(within(screen.getByTestId('mapping-filter-empty')).getByRole('button'));
    expect(search).toHaveValue('');
    expect(screen.getByTestId('mapping-table')).toBeInTheDocument();
  });
});

describe('MappingTab · 空态', () => {
  it('无模型：还没有模型 + 去添加模型；不渲染表格/添加表单', () => {
    const onTab = vi.fn();
    render(<Harness initial={[]} onTab={onTab} />);
    expect(screen.getByTestId('mapping-no-models')).toHaveTextContent('还没有模型');
    expect(screen.queryByTestId('mapping-table')).toBeNull();
    expect(screen.queryByTestId('mapping-add-original')).toBeNull();
    fireEvent.click(within(screen.getByTestId('mapping-no-models')).getByRole('button'));
    expect(onTab).toHaveBeenCalledWith('models');
  });

  it('有模型但无映射：异常提示 + 去模型；添加表单可用', () => {
    const onTab = vi.fn();
    render(<Harness initial={[row('glm-5', [])]} onTab={onTab} />);
    expect(screen.getByTestId('mapping-empty')).toHaveTextContent(
      '模型没有对外名，客户端无法调用。',
    );
    expect(screen.queryByTestId('mapping-table')).toBeNull();
    expect(screen.getByTestId('mapping-add-original')).toHaveValue('glm-5');
    fireEvent.click(within(screen.getByTestId('mapping-empty')).getByRole('button'));
    expect(onTab).toHaveBeenCalledWith('models');
  });
});
