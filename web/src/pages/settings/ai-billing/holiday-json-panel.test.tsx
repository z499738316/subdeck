import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { makeHolidayCalendar } from './holiday-fixtures';
import { HolidayJsonPanel } from './holiday-json-panel';
import { HolidayRemotePanel } from './holiday-remote-panel';
import { validateHolidayDraft } from './holiday-model';

const apiMocks = vi.hoisted(() => ({
  saveAiHolidays: vi.fn(),
  resetAiHolidays: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: ({
    value,
    onChange,
    readOnly,
  }: {
    value: string;
    onChange: (value: string) => void;
    readOnly?: boolean;
  }) => (
    <textarea
      data-testid="holiday-json-editor"
      aria-label="节假日覆盖 JSON"
      readOnly={readOnly}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

describe('节假日 JSON 本地校验', () => {
  it('拒绝格式错误、超范围年份和超量日期', () => {
    expect(validateHolidayDraft('{').ok).toBe(false);
    expect(validateHolidayDraft('[]').ok).toBe(false);
    expect(validateHolidayDraft('{"years":{"1999":{}}}').ok).toBe(false);
    const tooMany = {
      years: {
        '2026': {
          holidays: Array.from(
            { length: 401 },
            (_, index) => `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
          ),
        },
      },
    };
    expect(validateHolidayDraft(JSON.stringify(tooMany)).ok).toBe(false);
    expect(validateHolidayDraft('{"years":{"2026":{"holidays":["2026-01-01"]}}}').ok).toBe(true);
    expect(validateHolidayDraft(''.padEnd(65 * 1024, ' ')).ok).toBe(false);
  });
});

describe('节假日 JSON 面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('本地校验失败时展示错误且不保存，已输入内容保留', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    renderWithProviders(
      <HolidayJsonPanel calendar={makeHolidayCalendar()} onChanged={onChanged} />,
    );
    const editor = screen.getByTestId('holiday-json-editor');
    fireEvent.change(editor, { target: { value: '{"years":{"1999":{}}}' } });
    await user.click(screen.getByTestId('action-save-holidays'));

    expect(await screen.findByText(/年份「1999」超出 2000–2100 范围/)).toBeInTheDocument();
    expect(apiMocks.saveAiHolidays).not.toHaveBeenCalled();
    expect(screen.getByTestId('holiday-json-editor')).toHaveValue('{"years":{"1999":{}}}');
  });

  it('合法 JSON 保存后回调新日历并保留服务端错误内容', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    apiMocks.saveAiHolidays.mockRejectedValueOnce(
      new ApiError({
        message: 'invalid holidays',
        status: 400,
        fieldErrors: [{ path: 'json', message: 'years.2026.holidays[0] 日期非法' }],
      }),
    );
    renderWithProviders(
      <HolidayJsonPanel calendar={makeHolidayCalendar()} onChanged={onChanged} />,
    );
    const editor = screen.getByTestId('holiday-json-editor');
    const text = '{"years":{"2026":{"holidays":["2026-01-01"]}}}';
    fireEvent.change(editor, { target: { value: text } });
    await user.click(screen.getByTestId('action-save-holidays'));

    expect(await screen.findByText('years.2026.holidays[0] 日期非法')).toBeInTheDocument();
    expect(editor).toHaveValue(text);

    const saved = makeHolidayCalendar({
      overrides: { version: 'custom', source: '测试', years: [2026], yearsText: '2026' },
      json: '{"years":{"2026":{"holidays":["2026-01-01"]}}}',
    });
    apiMocks.saveAiHolidays.mockResolvedValueOnce({ data: JSON.parse(JSON.stringify(saved)) });
    await user.click(screen.getByTestId('action-save-holidays'));
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ json: saved.json })),
    );
    expect(toastMocks.success).toHaveBeenCalled();
  });
});

describe('远程节假日拉取开关', () => {
  it('「远程拉取」开关与 label 程序化关联', () => {
    const calendar = makeHolidayCalendar();
    renderWithProviders(<HolidayRemotePanel remote={calendar.remote} onChanged={vi.fn()} />);
    const toggle = screen.getByLabelText('远程拉取');
    expect(toggle).toHaveAttribute('id', 'holiday-remote-enabled');
    expect(toggle).toHaveAttribute('role', 'switch');
  });
});
