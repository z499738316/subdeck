import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { HostItem } from '../monitor-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { Switch } from '@/components/ui/switch';
import { HostAutoUpdateConfirmDialog } from './host-auto-update-dialog';
import { hostIsHttps } from './hosts-command';
import {
  hostAutoUpdateEnabled,
  hostLastUpgradeResult,
  hostLastUpgradeText,
  hostLastUpgradeTitle,
  hostSupportsAutoUpdate,
} from './hosts-model';

const PANEL_RISK =
  '开启后采集器会在该主机后台下载并替换自身二进制（以 root 权限运行）；失败保留旧版本。';

function hostAutoUpdateHint(host: HostItem): string | null {
  if (!hostAutoUpdateEnabled(host)) {
    return '关闭后下一次上报起不再下发升级指令；正在进行的升级可能完成。';
  }
  const result = hostLastUpgradeResult(host);
  if (result === 'none') return '下次上报后自动检查更新';
  if (result === 'failed') {
    return '失败保留旧版本；同一目标版本 24 小时内最多尝试一次，之后随上报再试。';
  }
  return null;
}

interface AutoUpdateSwitch {
  confirmOpen: boolean;
  setConfirmOpen: (open: boolean) => void;
  pending: boolean;
  error: string | null;
  switchRef: RefObject<HTMLButtonElement | null>;
  apply: (next: boolean) => Promise<void>;
  handleCheckedChange: (next: boolean) => void;
}

/** 开关状态与 PUT 编排：off→on 只开确认框；on→off 立即提交；失败不乐观翻转。 */
function useAutoUpdateSwitch(
  host: HostItem,
  onAutoUpdateChange: (host: HostItem) => void,
): AutoUpdateSwitch {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const hostIdRef = useRef(host.id);

  useEffect(() => {
    if (hostIdRef.current === host.id) return;
    hostIdRef.current = host.id;
    setPending(false);
    setError(null);
    setConfirmOpen(false);
  }, [host.id]);

  const apply = async (next: boolean) => {
    const targetId = host.id;
    setPending(true);
    setError(null);
    try {
      const { data: updated } = await api.updateHost(targetId, { autoUpdate: next });
      if (hostIdRef.current === targetId) {
        setConfirmOpen(false);
        setPending(false);
      }
      toast.success(next ? '自动升级 开' : '自动升级 关');
      onAutoUpdateChange(updated);
    } catch (err: unknown) {
      if (hostIdRef.current === targetId) {
        setError(errorMessage(err));
        setPending(false);
      }
      toast.error('自动升级切换失败');
    }
  };

  const handleCheckedChange = (next: boolean) => {
    if (pending) return;
    setError(null);
    if (next) setConfirmOpen(true);
    else void apply(false);
  };

  return { confirmOpen, setConfirmOpen, pending, error, switchRef, apply, handleCheckedChange };
}

function AutoUpdateHead({
  host,
  pending,
  switchRef,
  titleId,
  stateId,
  lastId,
  describedBy,
  onCheckedChange,
}: {
  host: HostItem;
  pending: boolean;
  switchRef: RefObject<HTMLButtonElement | null>;
  titleId: string;
  stateId: string;
  lastId: string;
  describedBy: string;
  onCheckedChange: (next: boolean) => void;
}) {
  const enabled = hostAutoUpdateEnabled(host);
  return (
    <div className="host-auto-update-head">
      <div className="host-auto-update-text">
        <h3 id={titleId} className="sr-only">
          自动升级
        </h3>
        <p
          id={stateId}
          data-testid="host-auto-update-state"
          data-state={enabled ? 'on' : 'off'}
          className="host-auto-update-state"
        >
          自动升级 {enabled ? '开' : '关'}
        </p>
        <p
          id={lastId}
          data-testid="host-auto-update-last"
          data-result={hostLastUpgradeResult(host)}
          title={hostLastUpgradeTitle(host)}
          className="host-auto-update-last"
        >
          {hostLastUpgradeText(host)}
        </p>
      </div>
      <Switch
        ref={switchRef}
        data-testid="host-auto-update-switch"
        checked={enabled}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function AutoUpdateNotes({
  hint,
  supported,
  https,
  riskId,
}: {
  hint: string | null;
  supported: boolean;
  https: boolean;
  riskId: string;
}) {
  return (
    <>
      {hint ? (
        <p data-testid="host-auto-update-hint" className="host-auto-update-note">
          {hint}
        </p>
      ) : null}
      {supported ? null : (
        <p data-testid="host-auto-update-support-hint" className="host-auto-update-note">
          当前采集器不支持自动升级，需先手动执行一次安装命令升级到 2.9.0 或更高
        </p>
      )}
      {https ? null : (
        <p data-testid="host-auto-update-https-hint" className="host-auto-update-note">
          当前管理页不是 HTTPS；自动升级要求主机以 HTTPS 访问 Subdeck，请确认公开地址为 HTTPS。
        </p>
      )}
      <p id={riskId} data-testid="host-auto-update-risk" className="host-auto-update-note">
        {PANEL_RISK}
      </p>
    </>
  );
}

function HostAutoUpdatePanel({ host, toggle }: { host: HostItem; toggle: AutoUpdateSwitch }) {
  const enabled = hostAutoUpdateEnabled(host);
  const supported = hostSupportsAutoUpdate(host);
  const https = hostIsHttps();
  const titleId = useId();
  const stateId = useId();
  const lastId = useId();
  const riskId = useId();
  return (
    <section
      data-testid="host-auto-update-section"
      data-state={enabled ? 'on' : 'off'}
      data-supported={supported ? 'true' : 'false'}
      aria-labelledby={titleId}
      aria-busy={toggle.pending || undefined}
      className="host-auto-update"
    >
      <AutoUpdateHead
        host={host}
        pending={toggle.pending}
        switchRef={toggle.switchRef}
        titleId={titleId}
        stateId={stateId}
        lastId={lastId}
        describedBy={`${stateId} ${lastId} ${riskId}`}
        onCheckedChange={toggle.handleCheckedChange}
      />
      {toggle.pending ? (
        <p
          data-testid="host-auto-update-pending"
          role="status"
          className="host-auto-update-pending"
        >
          更新中…
        </p>
      ) : null}
      {toggle.error ? (
        <p data-testid="host-auto-update-error" role="alert" className="host-auto-update-error">
          切换失败：{toggle.error}
        </p>
      ) : null}
      <AutoUpdateNotes
        hint={hostAutoUpdateHint(host)}
        supported={supported}
        https={https}
        riskId={riskId}
      />
    </section>
  );
}

/** 接入信息「自动升级」面板：off→on 先确认，on→off 立即提交；失败不乐观翻转。 */
export function HostAutoUpdateSection({
  host,
  onAutoUpdateChange = () => undefined,
}: {
  host: HostItem;
  onAutoUpdateChange?: (host: HostItem) => void;
}) {
  const toggle = useAutoUpdateSwitch(host, onAutoUpdateChange);
  return (
    <>
      <HostAutoUpdatePanel host={host} toggle={toggle} />
      <HostAutoUpdateConfirmDialog
        open={toggle.confirmOpen}
        hostName={host.name}
        loading={toggle.pending}
        error={toggle.error}
        returnFocusRef={toggle.switchRef}
        onOpenChange={(open) => {
          if (!open) toggle.setConfirmOpen(false);
        }}
        onConfirm={() => void toggle.apply(true)}
      />
    </>
  );
}
