import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ServiceAssertionFields } from './service-assertion-fields';
import { EMPTY_ASSERTIONS, type AssertionFormValues } from './service-assertion-model';

function Harness({
  initial = EMPTY_ASSERTIONS,
  method = 'GET',
  errors = {},
}: {
  initial?: AssertionFormValues;
  method?: 'GET' | 'HEAD';
  errors?: Record<string, string>;
}) {
  const [values, setValues] = useState(initial);
  return (
    <ServiceAssertionFields values={values} errors={errors} method={method} update={setValues} />
  );
}

describe('响应断言表单', () => {
  it('无断言时折叠显示未配置，展开后显示全部字段', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByText('未配置')).toBeInTheDocument();
    expect(screen.queryByTestId('field-assertion-max-ms')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('action-toggle-assertions'));
    expect(screen.getByTestId('field-assertion-max-ms')).toBeInTheDocument();
    expect(screen.getByTestId('field-assertion-body-contains')).toBeInTheDocument();
    expect(screen.getByTestId('field-assertion-json-path')).toBeInTheDocument();
  });

  it('HEAD 隐藏正文断言并提示', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...EMPTY_ASSERTIONS, headerName: 'x-a' }} method="HEAD" />);
    expect(screen.getByText('1 项')).toBeInTheDocument();
    expect(screen.queryByTestId('field-assertion-body-contains')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'HEAD 不读取响应体，只能校验响应头与响应时间。',
    );
    await user.click(screen.getByTestId('action-toggle-assertions'));
    expect(screen.queryByTestId('field-assertion-json-path')).not.toBeInTheDocument();
  });

  it('字段错误与区级错误可见', () => {
    render(
      <Harness
        initial={{ ...EMPTY_ASSERTIONS, maxResponseMs: '99' }}
        errors={{ maxResponseMs: '需为 100–60000 的整数', form: '断言配置过长，请精简。' }}
      />,
    );
    expect(screen.getByText('需为 100–60000 的整数')).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('alert')
        .some((node) => node.textContent?.includes('断言配置过长，请精简。')),
    ).toBe(true);
  });
});
