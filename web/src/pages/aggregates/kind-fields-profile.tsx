import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { Button } from '@/components/ui/button';
import { Link } from 'react-router-dom';
import { Alert, InlineNote } from './ui-bits';

export function ProfileFields({
  form,
  existing,
}: {
  form: AggregateFormState;
  existing?: Aggregate | null;
}) {
  void form;
  return (
    <div className="flex flex-col gap-3">
      <Alert tone="info" title="整包配置">
        保存后进入整包编辑器，配置订阅、规则集、策略组、设置与终局。生成完整的 mihomo / Nikki
        配置，内置 PROXY / AUTO / DIRECT / REJECT 策略组与 MATCH,PROXY 终局。
      </Alert>
      <InlineNote>
        整包配置天然包含订阅 token，必须启用访问密钥；密钥在服务端强制生成，管理端不回显。
      </InlineNote>
      {existing?.kind === 'profile' ? (
        <div>
          <Button asChild variant="secondary">
            <Link to={`/profile/${existing.id}`}>打开整包编辑器</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
