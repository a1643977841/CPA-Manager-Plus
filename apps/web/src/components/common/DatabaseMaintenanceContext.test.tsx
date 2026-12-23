import { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsageServiceStatus } from '@/services/api/usageService';
import { DatabaseMaintenanceProvider } from './DatabaseMaintenanceContext';
import {
  useDatabaseMaintenance,
  type DatabaseMaintenanceContextValue,
} from './useDatabaseMaintenance';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  authState: {
    managementKey: 'manager-admin-key',
    connectionStatus: 'connected' as 'connected' | 'disconnected',
  },
  availability: {
    checking: false,
    managerServiceAvailable: true,
    managerServiceBase: 'http://manager.local:18317',
  },
}));

vi.mock('@/services/api/usageService', () => ({
  usageServiceApi: { getStatus: mocks.getStatus },
}));

vi.mock('@/stores', () => ({
  useAuthStore: (selector: (state: typeof mocks.authState) => unknown) => selector(mocks.authState),
}));

vi.mock('@/hooks/usePanelFeatureAvailability', () => ({
  usePanelFeatureAvailability: () => mocks.availability,
}));

const maintenanceStatus = (required: boolean): UsageServiceStatus => ({
  databaseMaintenance: {
    required,
    performanceDegraded: required,
    deferredIndexes: required ? 10 : 0,
    offlineJobs: required ? 1 : 0,
    reasons: required ? ['deferred_indexes', 'offline_derived_cleanup'] : [],
    command: required ? 'cleanup-derived' : undefined,
  },
});

let renderer: ReactTestRenderer | null = null;
const contextObserver = vi.fn<(value: DatabaseMaintenanceContextValue) => void>();

function Probe() {
  const value = useDatabaseMaintenance();
  useEffect(() => contextObserver(value), [value]);
  return null;
}

const latestContext = () => {
  const calls = contextObserver.mock.calls;
  return calls[calls.length - 1]?.[0];
};

beforeEach(() => {
  contextObserver.mockReset();
  mocks.getStatus.mockReset();
  mocks.authState.managementKey = 'manager-admin-key';
  mocks.authState.connectionStatus = 'connected';
  vi.stubGlobal('window', {
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount());
    renderer = null;
  }
  vi.unstubAllGlobals();
});

describe('DatabaseMaintenanceProvider', () => {
  it.each(['pending', 'running', 'paused', 'verifying'] as const)('polls every ten seconds while %s and returns to the idle interval', async (status) => {
    const backfill = { status, totalEvents: 100, hotCopiedEvents: 10, copiedEvents: 20, skippedDuplicates: 0, percent: 20, hotCutoffTimestampMs: 1, updatedAtMs: 1, canRemoveSourceMount: false };
    mocks.getStatus.mockResolvedValueOnce({ historicalBackfill: backfill }).mockResolvedValueOnce({ historicalBackfill: { ...backfill, status: 'completed' } }).mockResolvedValueOnce({ historicalBackfill: { ...backfill, status: 'failed' } });
    await act(async () => { renderer = create(<DatabaseMaintenanceProvider><Probe /></DatabaseMaintenanceProvider>); await Promise.resolve(); await Promise.resolve(); });
    expect(mocks.getStatus).toHaveBeenCalledTimes(1);
    expect(window.setInterval).toHaveBeenLastCalledWith(expect.any(Function), 10_000);
    await act(async () => { await latestContext()?.refresh(); });
    expect(window.setInterval).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
    await act(async () => { await latestContext()?.refresh(); });
    expect(window.setInterval).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
    expect(window.clearInterval).toHaveBeenCalled();
  });

  it('shares a slow in-flight poll across ticks and publishes its terminal response', async () => {
    const backfill = {
      status: 'running', totalEvents: 100, hotCopiedEvents: 10, copiedEvents: 20,
      skippedDuplicates: 0, percent: 20, hotCutoffTimestampMs: 1,
      updatedAtMs: 1, canRemoveSourceMount: false,
    } as const;
    let resolvePoll!: (status: UsageServiceStatus) => void;
    mocks.getStatus.mockResolvedValueOnce({ historicalBackfill: backfill });
    mocks.getStatus.mockImplementationOnce(() => new Promise<UsageServiceStatus>((resolve) => {
      resolvePoll = resolve;
    }));
    const tree = <DatabaseMaintenanceProvider><Probe /></DatabaseMaintenanceProvider>;
    await act(async () => { renderer = create(tree); });

    const intervals = vi.mocked(window.setInterval).mock.calls;
    const tick = intervals[intervals.length - 1][0] as () => void;
    await act(async () => { tick(); });
    await act(async () => { tick(); tick(); });
    expect(mocks.getStatus).toHaveBeenCalledTimes(2);
    expect(latestContext()?.status?.historicalBackfill?.status).toBe('running');

    await act(async () => { resolvePoll({ historicalBackfill: { ...backfill, status: 'failed' } }); });
    expect(latestContext()?.status?.historicalBackfill?.status).toBe('failed');
    expect(window.setInterval).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
  });

  it('keeps archive actions blocked after a conflict until a new status request succeeds', async () => {
    let resolveOldPoll!: (status: UsageServiceStatus) => void;
    const outdatedPoll = new Promise<UsageServiceStatus>((resolve) => { resolveOldPoll = resolve; });
    mocks.getStatus
      .mockResolvedValueOnce({})
      .mockReturnValueOnce(outdatedPoll)
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({});
    await act(async () => { renderer = create(<DatabaseMaintenanceProvider><Probe /></DatabaseMaintenanceProvider>); });
    await act(async () => { void latestContext()?.refresh(); });
    await act(async () => { await latestContext()?.refresh({ archiveConflict: true }); });
    expect(latestContext()?.archiveBlockedByConflict).toBe(true);
    expect(latestContext()?.error).toBe('temporary failure');
    await act(async () => { resolveOldPoll({}); });
    expect(latestContext()?.archiveBlockedByConflict).toBe(true);
    await act(async () => { await latestContext()?.refresh(); });
    expect(latestContext()?.archiveBlockedByConflict).toBe(false);
  });

  it('never exposes the previous credential snapshot on the next scope render', async () => {
    const observed = vi.fn<(status: UsageServiceStatus | null) => void>();
    function RenderProbe() {
      observed(useDatabaseMaintenance().status);
      return null;
    }
    mocks.getStatus.mockResolvedValueOnce(maintenanceStatus(true))
      .mockResolvedValueOnce(maintenanceStatus(false));
    const tree = () => <DatabaseMaintenanceProvider><RenderProbe /></DatabaseMaintenanceProvider>;
    await act(async () => { renderer = create(tree()); });
    expect(observed).toHaveBeenLastCalledWith(maintenanceStatus(true));
    observed.mockClear();
    mocks.authState.managementKey = 'new-credential';
    await act(async () => { renderer?.update(tree()); });
    expect(observed.mock.calls[0]).toEqual([null]);
    expect(observed).toHaveBeenLastCalledWith(maintenanceStatus(false));
    expect(mocks.getStatus).toHaveBeenLastCalledWith('http://manager.local:18317', 'new-credential', 'database-maintenance');
  });

  it('loads degraded metadata and recovers automatically after cleanup is observed', async () => {
    mocks.getStatus
      .mockResolvedValueOnce(maintenanceStatus(true))
      .mockResolvedValueOnce(maintenanceStatus(false));

    await act(async () => {
      renderer = create(
        <DatabaseMaintenanceProvider>
          <Probe />
        </DatabaseMaintenanceProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.getStatus).toHaveBeenCalledWith(
      'http://manager.local:18317',
      'manager-admin-key',
      'database-maintenance'
    );
    expect(latestContext()?.status?.databaseMaintenance).toMatchObject({
      required: true,
      deferredIndexes: 10,
      offlineJobs: 1,
    });

    await act(async () => {
      await latestContext()?.refresh();
    });

    expect(latestContext()?.status?.databaseMaintenance).toEqual({
      required: false,
      performanceDegraded: false,
      deferredIndexes: 0,
      offlineJobs: 0,
      reasons: [],
    });
  });

  it('retains the last warning when a later bounded status request fails transiently', async () => {
    mocks.getStatus
      .mockResolvedValueOnce(maintenanceStatus(true))
      .mockRejectedValueOnce(new Error('temporary status failure'));

    await act(async () => {
      renderer = create(
        <DatabaseMaintenanceProvider>
          <Probe />
        </DatabaseMaintenanceProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await latestContext()?.refresh();
    });

    expect(latestContext()?.status?.databaseMaintenance?.required).toBe(true);
    expect(latestContext()?.error).toBe('temporary status failure');
  });

  it('clears the previous server state immediately when the connection identity changes', async () => {
    let resolvePendingStatus: ((status: UsageServiceStatus) => void) | undefined;
    mocks.getStatus
      .mockResolvedValueOnce(maintenanceStatus(true))
      .mockImplementationOnce(
        () =>
          new Promise<UsageServiceStatus>((resolve) => {
            resolvePendingStatus = resolve;
          })
      );

    await act(async () => {
      renderer = create(
        <DatabaseMaintenanceProvider>
          <Probe />
        </DatabaseMaintenanceProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(latestContext()?.status?.databaseMaintenance?.required).toBe(true);

    await act(async () => {
      void latestContext()?.refresh();
      await Promise.resolve();
    });
    expect(latestContext()?.status?.databaseMaintenance?.required).toBe(true);

    mocks.authState.connectionStatus = 'disconnected';
    await act(async () => {
      renderer?.update(
        <DatabaseMaintenanceProvider>
          <Probe />
        </DatabaseMaintenanceProvider>
      );
      await Promise.resolve();
    });

    expect(latestContext()?.status).toBeNull();
    expect(latestContext()?.error).toBe('');

    await act(async () => {
      resolvePendingStatus?.(maintenanceStatus(true));
      await Promise.resolve();
    });
    expect(latestContext()?.status).toBeNull();
    expect(mocks.getStatus).toHaveBeenCalledTimes(2);
  });
});
