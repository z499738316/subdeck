import { Alert } from './ui-bits';

export function AiErrorSummary({
  errors,
  onFocus,
}: {
  errors: string[];
  onFocus: (message: string) => void;
}) {
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="flex flex-col gap-1">
        {errors.map((message) => (
          <li key={message}>
            <button
              type="button"
              className="text-left underline-offset-2 hover:underline"
              onClick={() => onFocus(message)}
            >
              {message}
            </button>
          </li>
        ))}
      </ul>
    </Alert>
  );
}
