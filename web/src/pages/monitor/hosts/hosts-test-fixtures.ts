import type {
  HostItem,
  HostLastSample,
  HostLastUpgrade,
  HostsResponse,
  HostsSummary,
  HostStatus,
  HostVirt,
} from '../monitor-types';

export function makeSample(overrides: Partial<HostLastSample> = {}): HostLastSample {
  return {
    cpuPct: 58,
    cpuCores: 4,
    memTotalBytes: 16 * 1024 ** 3,
    memUsedBytes: 8.2 * 1024 ** 3,
    diskTotalBytes: 500 * 1024 ** 3,
    diskUsedBytes: 120 * 1024 ** 3,
    netRxTotalBytes: 28 * 1024 ** 3,
    netTxTotalBytes: 14.8 * 1024 ** 3,
    load1: 0.42,
    load5: 0.38,
    load15: 0.35,
    uptimeSeconds: 12 * 86400 + 3 * 3600,
    os: 'Debian GNU/Linux',
    osVersion: '13',
    arch: 'x86_64',
    ip: '192.0.2.21',
    virt: 'kvm',
    latencyMs: 12,
    packetLossPct: 0,
    ...overrides,
  };
}

export function makeLastUpgrade(overrides: Partial<HostLastUpgrade> = {}): HostLastUpgrade {
  return {
    result: 'success',
    from: '2.8.9',
    to: '2.9.0',
    at: '2026-12-03T15:02:00+08:00',
    error: '',
    ...overrides,
  };
}

export function makeHost(overrides: Partial<HostItem> = {}): HostItem {
  const status: HostStatus = overrides.status ?? 'online';
  const last = overrides.last === undefined ? makeSample() : overrides.last;
  return {
    id: 1,
    name: 'debian-lab',
    group: 'lab',
    status,
    tokenHint: 'hk_••••1a2b',
    expiresAt: '2027-06-01',
    tags: ['主力', '200 Mbps', 'lab'],
    lastSeenAt: '2026-12-03T10:22:00+08:00',
    lastRotatedAt: null,
    agentVersion: '0.1.0',
    autoUpdate: false,
    alertEnabled: false,
    alertCpuPct: 90,
    alertMemoryPct: 90,
    alertDiskPct: 90,
    alertLoadPerCore: 2,
    alertDurationMinutes: 5,
    lastUpgrade: null,
    rateUp: 2.1 * 1024 ** 2,
    rateDown: 1.4 * 1024 ** 2,
    last,
    series: {
      down: Array.from({ length: 60 }, (_, index) => (index % 2 === 0 ? 1.4 * 1024 ** 2 : null)),
      up: Array.from({ length: 60 }, (_, index) => (index % 2 === 0 ? 2.1 * 1024 ** 2 : null)),
    },
    ...overrides,
  };
}

export function makeSummary(overrides: Partial<HostsSummary> = {}): HostsSummary {
  return {
    total: 3,
    online: 2,
    offline: 1,
    pending: 0,
    avgCpu: 42,
    avgMemory: 43,
    netUp: 3.0 * 1024 ** 2,
    netDown: 18.1 * 1024 ** 2,
    ...overrides,
  };
}

export function makeHostsResponse(
  hosts: HostItem[],
  summary = makeSummary(),
  agentLatestVersion = '0.1.0',
): HostsResponse {
  return {
    data: hosts,
    pagination: {
      page: 1,
      pageSize: 200,
      total: hosts.length,
      totalPages: 1,
      hasMore: false,
    },
    meta: { summary, agentLatestVersion },
  };
}

export const HOST_VIRT_VALUES: HostVirt[] = ['kvm', 'lxc', 'docker', 'physical', 'unknown'];
